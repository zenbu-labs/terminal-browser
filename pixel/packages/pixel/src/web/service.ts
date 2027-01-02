import { Socket } from "node:net";
import { app, clipboard } from "electron";
import "../react/node-binding";
import { requireBinding } from "../react/binding";
import type { SurfaceSink, SurfaceFrame } from "../react/surface";
import { memorySiteZoom, zoomHosts } from "./zoom";
import type { SiteZoom } from "./zoom";
import { PageHost } from "./host";
import { clearFavicons } from "./favicon";
import { flushSessions, installEmbedderApi, uninstallEmbedderApi } from "./session";
import { APP_METHODS, APP_NOTICES, ENGINE_METHODS } from "../extensions/link";
import type { AppCalls, EngineCalls, EngineOptions } from "../extensions/link";
import { ReplicaRecords } from "../extensions/records";
import type { StoredExtension } from "../extensions/records";
import { connect, methods, type Command, type Create, type Event, type Layer } from "./protocol";

const binding = requireBinding();
const name = process.env.PIXEL_FRAME_CHANNEL!;
delete process.env.PIXEL_FRAME_CHANNEL;
const views = new Map<number, { host: PageHost; config: Create; stop(): void }>();
const frames = new Map<number, () => void>();
let sequence = 0;
const siteZooms = new Map<string, SiteZoom>();

function siteZoomFor(partition: string): SiteZoom {
  let zoom = siteZooms.get(partition);
  if (!zoom) {
    zoom = memorySiteZoom();
    siteZooms.set(partition, zoom);
  }
  return zoom;
}

function create(view: number, config: Create) {
  const send = (event: Event) => link.send(view, event);
  const layer = (layer: Layer) => {
    let whole = false;
    const clear = () => send({ type: "clear", layer });
    return {
      clear, close: clear,
      present(frame: SurfaceFrame) {
        let serial = 0;
        let pixels = frame;
        if (!("bgra" in frame)) {
          const handle = "shm" in frame ? frame.shm.fd : frame.ioSurface.readUIntLE(0, 6);
          if (!binding.sendFrame(name, handle)) {
            frame.released?.();
            whole = true;
            host.invalidate();
            return;
          }
          serial = ++sequence;
          if (frame.released) frames.set(serial, frame.released);
          pixels = "shm" in frame ? { ...frame, released: undefined, shm: { ...frame.shm, fd: -1 } } : { ...frame, released: undefined, ioSurface: Buffer.alloc(0) };
        }
        if (whole) pixels.damage = undefined;
        whole = false;
        queueMicrotask(() => send({ type: "frame", frame: { layer, pixels, serial, size: host.frameSize() } }));
      },
    } satisfies SurfaceSink;
  };
  const partition = config.options.browserWindowOptions.webPreferences?.partition ?? "";
  const host = new PageHost(config.layout, { ...config.options, siteZoom: siteZoomFor(partition) });
  host.onState = state => send({ type: "state", state });
  host.onClosed = () => send({ type: "closed" });
  const embedder = { hosts: () => [host], theme: () => config.theme, quit: () => host.onQuit?.() };
  installEmbedderApi(embedder);
  if (config.navigationPrefix) {
    host.webContents.on("will-navigate", (event, url) => {
      if (url.startsWith(config.navigationPrefix!)) return;
      event.preventDefault();
      send({ type: "external", url });
    });
  }
  host.onCursorChange = () => send({ type: "cursor", cursor: host.cursorShape, popup: host.popup?.cursorShape, devtools: host.devtools?.cursorShape });
  host.onDevtoolsChange = () => send({ type: "tools", open: !!host.devtools });
  host.onPopupChange = () => send({ type: "popup", state: host.popup?.state });
  host.onDevtoolsAction = action => send({ type: "callback", name: "onDevtoolsAction", args: [action] });
  host.onContextMenu = params => send({ type: "callback", name: "onContextMenu", args: [{ ...params, frame: undefined }] });
  host.onDownload = progress => send({ type: "callback", name: "onDownload", args: [progress] });
  host.onMessage = (channel, data) => send({ type: "callback", name: "onMessage", args: [channel, data] });
  host.onQuit = () => send({ type: "callback", name: "onQuit", args: [] });
  host.onDialog = request => link.request(view, { type: "callback", name: "onDialog", args: [request] });
  host.onPermission = {
    check: () => "prompt",
    request: request => link.request(view, { type: "callback", name: "permission", args: [request] }),
  };
  host.onOpenWindow = config.openWindow === "ask" ? details => {
    void link.request(view, { type: "callback", name: "onOpenWindow", args: [details] }).then(decision => {
      if (decision === "navigate" && views.has(view)) host.navigate(details.url);
    });
    return "deny";
  } : config.openWindow ?? null;
  views.set(view, { host, config, stop() { uninstallEmbedderApi(embedder); host.stop(); } });
  return layer;
}

let extensions: EngineCalls | null = null;

function startExtensions(records: StoredExtension[], options: EngineOptions) {
  const app = Object.fromEntries([
    ...APP_METHODS.map((method) => [method, (...args: unknown[]) => link.request(0, { type: "extensions", method, args })]),
    ...APP_NOTICES.map((method) => [method, (...args: unknown[]) => link.send(0, { type: "extensions", method, args })]),
  ]) as unknown as AppCalls;
  const { startEngine } = require("../extensions/engine") as typeof import("../extensions/engine");
  extensions = startEngine(app, new ReplicaRecords(records, (id, change) => app.updateRecord(id, change)), options);
}

const layers = new Map<number, ReturnType<typeof create>>();
function handle(view: number, command: Command): unknown {
  switch (command.type) {
    case "zoomHosts":
      return zoomHosts(command.ids.flatMap(id => views.get(id)?.host ?? []), command.ratio);
    case "clipboard": return clipboard.readText();
    case "clearFavicons": return clearFavicons();
    case "startExtensions": return startExtensions(command.records, command.options);
    case "extensions":
      if (extensions && ENGINE_METHODS.includes(command.method)) return Reflect.apply(extensions[command.method], extensions, command.args);
      return;
    case "create": layers.set(view, create(view, command.config)); return;
    case "theme": {
      const page = views.get(view);
      if (page) {
        page.config.theme = command.theme;
        page.host.sendToPage("pixel:theme", command.theme);
      }
      return;
    }
    case "stop":
      views.get(view)?.stop();
      layers.delete(view);
      views.delete(view);
      return;
    case "release":
      frames.get(command.serial)?.();
      frames.delete(command.serial);
      return;
  }
  const host = views.get(view)?.host;
  if (!host) return;
  switch (command.type) {
    case "show": {
      const layer = layers.get(view)!;
      return host.show({ page: layer("page"), popup: layer("popup") });
    }
    case "tools": return host.openDevtools(layers.get(view)!("devtools"), ...command.args);
    case "call":
      if (methods.includes(command.method)) return Reflect.apply(host[command.method], host, command.args);
      return;
    case "child": {
      const child = host[command.target];
      if (!child) return;
      const target = ["pointer", "wheel", "key", "pasteEvent", "selectionText"].includes(command.method) ? child.input : child;
      if (target === child && !["resize", "setDock", "showPanel", "close"].includes(command.method)) return;
      return Reflect.apply(Reflect.get(target, command.method), target, command.args);
    }
  }
}

const link = connect<Command, Event>(new Socket({ fd: 3, readable: true, writable: true }), handle, () => {
  for (const { stop } of views.values()) stop();
  for (const release of frames.values()) release();
  flushSessions();
  app.exit();
});
