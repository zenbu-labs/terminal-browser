import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Duplex } from "node:stream";
import { browserSupport } from "../browser";
import { requireBinding } from "../react/binding";
import type { SurfaceSink } from "../react/surface";
import { appSettings } from "../app-settings";
import type { OpenWindowPolicy } from "./policy";
import type { Page } from "./page";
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
  openWindow?: OpenWindowPolicy;
  extensions?: ExtensionController;
  onExternalNavigation?(url: string): void;
  onError?(error: Error): void;
}

interface View {
  layers: Partial<Record<Layer, SurfaceSink>>;
  event(event: Event): unknown;
  error(error: Error): void;
}

let shared: ReturnType<typeof launch> | undefined;
let nextView = 0;

function launch() {
  const sandbox = process.env.PIXEL_BROWSER_SANDBOX !== "0";
  const support = browserSupport({ sandbox });
  if (!support.available) throw new Error(support.message);
  const args: string[] = [];
  if (!sandbox) args.push("--no-sandbox", "--enable-sandbox");
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    args.push("--ozone-platform=headless", "--screen-info={8192x8192}");
  const binding = requireBinding();
  const name = "org.pixel." + randomUUID();
  const [port, sender] = binding.openFrameChannel(name);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(support.executable, [path.resolve(__dirname, "../bootstrap.js"), ...args], {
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
  const views = new Map<number, View>();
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

  let extensions: ExtensionController | null = null;
  function startExtensions(controller: ExtensionController) {
    if (extensions === controller) return;
    // fixme: placeholder copy
    if (extensions) throw new Error("Pages in one app have to share their createExtensions() object.");
    extensions = controller;
    void link.request(0, { type: "startExtensions", records: controller.records.list(), options: controller.engineOptions }).catch((error) => {
      controller.error("", String(error));
    });
    controller.connect(Object.fromEntries(
      ENGINE_METHODS.map((method) => [method, (...args: unknown[]) => link.request(0, { type: "extensions", method, args })]),
    ) as unknown as EngineCalls);
  }

  const link = connect<Event, Command>(stream, (id, event) => {
    if (event.type === "extensions") {
      if (!extensions || ![...APP_METHODS, ...APP_NOTICES].includes(event.method)) return;
      return Reflect.apply(extensions[event.method], extensions, event.args);
    }
    if (event.type === "frame") present(id, event.frame);
    return views.get(id)?.event(event);
  }, error => {
    process.removeListener("exit", kill);
    binding.closeFrameChannel(port);
    clearTimeout(idle);
    if (shared?.views === views) shared = undefined;
    for (const view of views.values()) view.error(error);
    views.clear();
    extensions?.connect(null);
  });
  let idle: NodeJS.Timeout | undefined;
  function retire() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (views.size) return;
      if (shared?.views === views) shared = undefined;
      stream.end();
    }, 10000).unref();
  }
  retire();
  return { views, link, retire, startExtensions };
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
  const { views, link, retire, startExtensions } = browser();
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
    send({ type: "stop" });
    views.delete(id);
    detach();
    if (!views.size) retire();
    host.onClosed?.();
  }
  function fail(error: Error) {
    dispose();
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
    requestClose: () => link.request(id, { type: "call", method: "requestClose", args: [] }),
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
