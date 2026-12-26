import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Duplex } from "node:stream";
import { browserSandbox, checkMachineWebViewSupport } from "../browser";
import { downloadEngine } from "../engine-download";
import { requireBinding } from "../react/binding";
import type { SurfaceSink } from "../react/surface";
import { appSettings } from "../app-settings";
import type { OpenWindowPolicy } from "./policy";
import type { EngineStatus, Page } from "./page";
import { initialWebViewState } from "./types";
import { nextZoom, zoomHosts } from "./zoom";
import { browserHost } from "./provider";
import { connect, methods, type Command, type Event, type Frame, type Layer, type PageArgs } from "./protocol";
import type { TerminalTheme } from "./session";
import type { ExtensionController } from "../extensions/create";
import { APP_METHODS, APP_NOTICES, ENGINE_METHODS } from "../extensions/link";
import type { EngineCalls } from "../extensions/link";

export interface Options {
  theme: TerminalTheme | null;
  navigationPrefix?: string;
  extensions?: ExtensionController;
  openWindow?: OpenWindowPolicy;
  onExternalNavigation?(url: string): void;
  onError?(error: Error): void;
}

interface View {
  layers: Partial<Record<Layer, SurfaceSink>>;
  event(event: Event): unknown;
  engine(status: EngineStatus): void;
  error(error: Error): void;
}

type ExtensionEvent = Extract<Event, { type: "extensions" }>;
type Link = ReturnType<typeof connect<Event, Command>>;
interface Waiting {
  id: number;
  run(link: Link): void;
  cancel(error: Error): void;
}

const INPUT = new Set<string>(["pointer", "wheel", "key", "paste", "pasteEvent"]);

let shared: ReturnType<typeof launch> | undefined;
let nextView = 0;

async function downloadedEngine() {
  await downloadEngine();
  const support = checkMachineWebViewSupport();
  if (!support.available) throw new Error(support.message);
  return support.executable;
}

function launch() {
  const views = new Map<number, View>();
  let waiting: Waiting[] = [];
  let live: Link | undefined;
  let failure: Error | undefined;
  let status: EngineStatus = "ready";
  let idle: NodeJS.Timeout | undefined;
  let stop = () => {};
  let extensions: ExtensionController | null = null;
  let engineChanges = 0;
  let applyingEngineChange = false;
  let stopSharingRecords = () => {};

  const link = {
    send(id: number, command: Command) {
      if (live) return live.send(id, command);
      if (failure || (command.type === "call" && INPUT.has(command.method))) return;
      waiting.push({ id, run: link => link.send(id, command), cancel() {} });
    },
    request<T>(id: number, command: Command) {
      if (live) return live.request<T>(id, command);
      return new Promise<T>((resolve, reject) => {
        if (failure) return reject(failure);
        waiting.push({ id, run: link => link.request<T>(id, command).then(resolve, reject), cancel: reject });
      });
    },
  };
  function startExtensions(controller: ExtensionController) {
    if (extensions === controller) return;
    // fixme: placeholder copy
    if (extensions) throw new Error("Pages in one app have to share their createExtensions() object.");
    extensions = controller;
    void link.request(0, { type: "startExtensions", records: controller.records.list(), options: controller.engineOptions }).catch((error) => {
      controller.error("", String(error));
    });
    const call = (method: keyof EngineCalls, ...args: unknown[]) => link.request(0, { type: "extensions", method, args });
    const shareRecords = () => call("records", controller.records.list(), engineChanges);
    stopSharingRecords = controller.records.onWrite(() => {
      if (!applyingEngineChange) void shareRecords().catch(() => {});
    });
    controller.connect({
      ...Object.fromEntries(ENGINE_METHODS.map((method) => [method, (...args: unknown[]) => call(method, ...args)])),
      records: shareRecords,
    } as unknown as EngineCalls);
  }
  function extensionEvent({ method, args }: ExtensionEvent) {
    if (!extensions || ![...APP_METHODS, ...APP_NOTICES].includes(method)) return;
    if (method !== "updateRecord") return Reflect.apply(extensions[method], extensions, args);
    engineChanges++;
    applyingEngineChange = true;
    try {
      return Reflect.apply(extensions[method], extensions, args);
    } finally {
      applyingEngineChange = false;
    }
  }
  function close(id: number) {
    if (live) return live.send(id, { type: "stop" });
    const error = new Error("The page was closed");
    const mine = waiting.filter(entry => entry.id === id);
    waiting = waiting.filter(entry => entry.id !== id);
    for (const entry of mine) entry.cancel(error);
  }
  function fail(error: Error) {
    failure = error;
    live = undefined;
    clearTimeout(idle);
    if (shared === host) shared = undefined;
    for (const entry of waiting.splice(0)) entry.cancel(error);
    for (const view of views.values()) view.error(error);
    views.clear();
    stopSharingRecords();
    extensions?.connect(null);
  }
  function open(executable: string) {
    if (failure) return;
    if (!views.size && !waiting.length && shared === host) {
      shared = undefined;
      return;
    }
    const connection = start(executable, views, extensionEvent, fail);
    live = connection.link;
    stop = connection.stop;
    status = "ready";
    for (const view of views.values()) view.engine(status);
    for (const entry of waiting.splice(0)) entry.run(live);
    if (!views.size) retire();
  }
  function retire() {
    clearTimeout(idle);
    if (failure) return;
    idle = setTimeout(() => {
      if (views.size || waiting.length) return;
      failure ??= new Error("Browser connection closed");
      if (shared === host) shared = undefined;
      stop();
    }, 10000).unref();
  }
  const host = { views, link, retire, close, startExtensions, get status() { return status; } };

  const support = checkMachineWebViewSupport();
  if (support.available) {
    try {
      open(support.executable);
    } catch (error) {
      queueMicrotask(() => fail(error as Error));
    }
  } else if (support.reason === "missing" && process.env.PIXEL_DEV === "1" && !process.env.PIXEL_ELECTRON_APP) {
    status = "downloading";
    downloadedEngine().then(open).catch(fail);
  } else {
    queueMicrotask(() => fail(new Error(support.message)));
  }
  return host;
}

function start(executable: string, views: Map<number, View>, extensionEvent: (event: ExtensionEvent) => unknown, closed: (error: Error) => void) {
  const sandbox = browserSandbox();
  const args: string[] = [];
  if (!sandbox) args.push("--no-sandbox", "--enable-sandbox");
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    args.push("--ozone-platform=headless", "--screen-info={8192x8192}");
  const binding = requireBinding();
  const name = "org.pixel." + randomUUID();
  const [port, sender] = binding.openFrameChannel(name);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, [path.resolve(__dirname, "../bootstrap.js"), ...args], {
    stdio: ["ignore", "ignore", "inherit", "pipe", sender || "ignore"],
    env: { ...env, PIXEL_FRAME_CHANNEL: name, PIXEL_BROWSER_NAME: process.env.PIXEL_BROWSER_NAME || appSettings(process.argv[1] ?? "pixel").name },
  });
  if (sender) binding.closeFrameChannel(sender);
  const pipe = child.stdio[3];
  if (!pipe) {
    binding.closeFrameChannel(port);
    child.on("error", () => {});
    throw new Error("Could not start the browser host");
  }
  const stream = pipe as Duplex;
  const kill = () => child.kill();
  process.once("exit", kill);
  child.on("error", error => stream.destroy(error));
  child.on("exit", () => stream.destroy());

  function present(id: number, { serial, pixels, layer }: Frame) {
    const surface = views.get(id)?.layers[layer];
    if ("bgra" in pixels) return surface?.present(pixels);
    const handle = binding.receiveFrame(port);
    const released = () => link.send(id, { type: "release", serial });
    if (!handle) {
      released();
      stream.destroy(new Error("Missing browser frame"));
      return;
    }
    let retained = false;
    try {
      if (!surface) return;
      if ("shm" in pixels) {
        surface.present({ ...pixels, shm: { ...pixels.shm, fd: handle }, released });
        retained = true;
      } else {
        const ioSurface = Buffer.alloc(8);
        ioSurface.writeUIntLE(handle, 0, 6);
        surface.present({ ...pixels, ioSurface });
      }
    } finally {
      binding.releaseFrame(handle);
      if (!retained) released();
    }
  }

  const link = connect<Event, Command>(stream, (id, event) => {
    if (event.type === "extensions") return extensionEvent(event);
    if (event.type === "frame") present(id, event.frame);
    return views.get(id)?.event(event);
  }, error => {
    process.removeListener("exit", kill);
    binding.closeFrameChannel(port);
    closed(error);
  });
  return { link, stop: () => { stream.end(); } };
}

function browser() {
  return shared ??= launch();
}

export function readClipboard(): Promise<string> {
  return browserHost ? browserHost.clipboard.readText() : browser().link.request(0, { type: "clipboard" });
}

export function clearFavicons(): Promise<void> {
  return browserHost ? browserHost.clearFavicons() : browser().link.request(0, { type: "clearFavicons" });
}

const viewIds = new WeakMap<Page, number>();

export function zoomPagesByHost(hosts: Iterable<Page>, ratio: number) {
  if (ratio === 1) return;
  if (browserHost) {
    const { PageHost } = browserHost;
    return zoomHosts([...hosts].filter(host => host instanceof PageHost), ratio);
  }
  const ids = [...hosts].flatMap(host => viewIds.get(host) ?? []);
  if (ids.length) shared?.link.send(0, { type: "zoomHosts", ids, ratio });
}

export function createPage(...args: [...PageArgs, Options]): Page {
  const [layout, options, hooks] = args;
  if (browserHost) return new browserHost.PageHost(layout, options);
  const engine = browser();
  const { views, link, retire, close, startExtensions } = engine;
  if (hooks.extensions) startExtensions(hooks.extensions);
  const id = ++nextView;
  const send = (command: Command) => link.send(id, command);
  const layers: View["layers"] = {};
  let state = initialWebViewState(options.url);
  let closed = false;
  function detach() {
    layers.page?.close();
    delete layers.page;
    delete layers.popup;
    delete layers.devtools;
  }
  function dispose() {
    if (closed) return;
    closed = true;
    close(id);
    views.delete(id);
    detach();
    if (!views.size) retire();
    host.onClosed?.();
  }
  function fail(error: Error) {
    dispose();
    host.engine = error;
    host.onEngine?.(error);
    if (hooks.onError) hooks.onError(error);
    else console.error(error);
  }
  let size: Frame["size"] = null;
  let zoom = 1;
  function child(target: "popup" | "devtools") {
    const invoke = (method: string) => (...args: unknown[]) => {
      send({ type: "child", target, method, args });
    };
    return {
      cursorShape: "default" as const, close: invoke("close"), resize: invoke("resize"), setDock: invoke("setDock"), showPanel: invoke("showPanel"),
      input: { pointer: invoke("pointer"), wheel: invoke("wheel"), key: invoke("key"), pasteEvent: invoke("pasteEvent"), selectionText: () => link.request<string>(id, { type: "child", target, method: "selectionText", args: [] }) },
    };
  }
  function call<M extends typeof methods[number]>(method: M, ...args: Parameters<Page[M]>) {
    send({ type: "call", method, args });
  }
  const host: Page = {
    engine: engine.status,
    cursorShape: "default", popup: null, devtools: null, devtoolsFocused: false,
    get closed() { return closed; },
    get currentState() { return state; },
    show({ page, popup }) {
      if (closed) return;
      layers.page = page;
      layers.popup = popup;
      size = null;
      send({ type: "show" });
    },
    hide(screen) {
      detach();
      call("hide", screen);
    },
    blurContent: () => call("blurContent"),
    setTheme: theme => send({ type: "theme", theme }),
    frameSize: () => size,
    focusDevtools() { host.devtoolsFocused = true; call("focusDevtools"); },
    focusContent() { host.devtoolsFocused = false; call("focusContent"); return undefined; },
    zoom(direction) {
      call("zoom", direction);
      zoom = nextZoom(zoom, direction);
      return zoom;
    },
    scaleZoom(ratio) {
      call("scaleZoom", ratio);
      zoom *= ratio;
      return zoom;
    },
    setBackground: async color => call("setBackground", color),
    requestClose: async () => host.engine !== "ready" || link.request(id, { type: "call", method: "requestClose", args: [] }),
    selectionText: () => link.request(id, { type: "call", method: "selectionText", args: [] }),
    cdp: (method, params) => link.request(id, { type: "call", method: "cdp", args: [method, params] }),
    executeJavaScript: source => link.request(id, { type: "call", method: "executeJavaScript", args: [source] }),
    back: (...args) => call("back", ...args),
    forward: (...args) => call("forward", ...args),
    reload: (...args) => call("reload", ...args),
    navigate: (...args) => call("navigate", ...args),
    setActive: (...args) => call("setActive", ...args),
    setAudioMuted: (...args) => call("setAudioMuted", ...args),
    setVisible: (...args) => call("setVisible", ...args),
    setTerminalVisible: (...args) => call("setTerminalVisible", ...args),
    resize: (...args) => call("resize", ...args),
    place: (...args) => call("place", ...args),
    inspect: (...args) => call("inspect", ...args),
    find: (...args) => call("find", ...args),
    findNext: (...args) => call("findNext", ...args),
    stopFind: (...args) => call("stopFind", ...args),
    key: (...args) => call("key", ...args),
    wheel: (...args) => call("wheel", ...args),
    pointer: (...args) => call("pointer", ...args),
    paste: (...args) => call("paste", ...args),
    pasteEvent: (...args) => call("pasteEvent", ...args),
    invalidate: (...args) => call("invalidate", ...args),
    pinFrameRate: (...args) => call("pinFrameRate", ...args),
    closeDevtools: (...args) => call("closeDevtools", ...args),
    sendToPage: (...args) => call("sendToPage", ...args),
    restartPainting: (...args) => call("restartPainting", ...args),
    openDevtools(panel, layout, dock) {
      layers.devtools = panel;
      host.devtools = child("devtools");
      send({ type: "tools", args: [layout, dock] });
    },
    stop: dispose,
  };
  viewIds.set(host, id);
  views.set(id, {
    layers, error: fail,
    engine(status) {
      host.engine = status;
      host.onEngine?.(status);
    },
    event(event) {
      switch (event.type) {
        case "closed": return dispose();
        case "state":
          state = event.state;
          zoom = state.zoom;
          return host.onState?.(state);
        case "external": return hooks.onExternalNavigation?.(event.url);
        case "frame":
          if (event.frame.layer === "page") {
            size = event.frame.size;
            host.onFrameSubmitted?.();
          }
          return;
        case "clear": return layers[event.layer]?.clear();
        case "tools":
          if (!event.open) host.devtools = null;
          host.onDevtoolsChange?.();
          return;
        case "popup":
          host.popup = event.state ? { ...child("popup"), state: event.state } : null;
          host.onPopupChange?.();
          return;
        case "cursor":
          host.cursorShape = event.cursor;
          if (host.devtools && event.devtools) host.devtools.cursorShape = event.devtools;
          if (host.popup && event.popup) host.popup.cursorShape = event.popup;
          return host.onCursorChange?.(event.cursor);
        case "callback": {
          const callback = event.name === "permission" ? host.onPermission?.request : host[event.name];
          if (typeof callback === "function") return Reflect.apply(callback, host, event.args);
        }
      }
    },
  });
  void link.request(id, { type: "create", config: {
    layout, options, theme: hooks.theme, navigationPrefix: hooks.navigationPrefix,
    openWindow: typeof hooks.openWindow === "function" ? "ask" : hooks.openWindow,
  } }).catch(error => { if (views.has(id)) fail(error); });
  return host;
}
