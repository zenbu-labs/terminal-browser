import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRef } from "react";
import type { ReactNode } from "react";

import { app, screen } from "electron";

import { debug } from "./debug";
import { RELAUNCH_FD_ENV } from "./relaunch";
import type { RelaunchRequest } from "./relaunch";
import { createRoot as createEngineRoot } from "./react";
import type { EngineKeyEvent, PixelRoot, RootOptions as EngineRootOptions } from "./react";
import { RootContext, ViewRegistry } from "./registry";
import type { ViewEntry } from "./registry";
import { WebView } from "./webview";
import type { WebViewHandle, WebViewProps } from "./webview";
import { CellZoomFollower, displayScalePinned, hostDisplayScale } from "./scale";
import { followDisplayScale } from "./display-follow";
import type { DisplayFollower } from "./display-follow";
import { detect } from "./terminal";
import { streamFromEnv, terminalFromEnv } from "./terminal/stream";
import { initOffscreenMode } from "./web/offscreen";
import {
  broadcastTheme,
  flushSessions,
  installEmbedderApi,
  uninstallEmbedderApi,
} from "./web/session";
import type { EmbedderHost } from "./web/session";

export interface RootOptions
  extends Omit<
    EngineRootOptions,
    | "keyEventTypes"
    | "onKey"
    | "onEngineExit"
    | "onLayout"
    | "layoutIds"
    | "host"
    | "onHostClosed"
  > {
  name?: string;
  onKey?: (event: EngineKeyEvent) => boolean | void;
  onQuit?: (view: WebViewHandle | null) => void;
  onExit?: (code: number) => void;
  onDisplayScale?: (scale: number) => void;
}

export type LoadOptions = Omit<WebViewProps, "src" | "style" | "hidden" | "autoFocus">;

export interface Root extends Omit<PixelRoot, "render" | "flushSync" | "stop"> {
  readonly displayScale: number;
  readonly hosted: boolean;
  render(element: ReactNode): void;
  loadURL(url: string, options?: LoadOptions): WebViewHandle;
  loadFile(file: string, options?: LoadOptions): WebViewHandle;
  stop(code?: number): void;
  relaunch: ((request: RelaunchRequest) => void) | null;
}

function ownTty(): string | undefined {
  try {
    const out = execFileSync("tty", { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" }).trim();
    return out.startsWith("/dev/") ? out : undefined;
  } catch {
    return undefined;
  }
}

const liveRoots = new Set<{ stop(code: number): void }>();
let signalsInstalled = false;

function installSignals() {
  if (signalsInstalled) return;
  signalsInstalled = true;
  const stopAll = (code: number) => () => {
    for (const root of [...liveRoots]) root.stop(code);
  };
  process.on("SIGTERM", stopAll(143));
  process.on("SIGHUP", stopAll(129));
}

export function createRoot(options: RootOptions = {}): Root {
  if (!app.isReady()) {
    throw new Error(
      "createRoot() needs electron to be ready. Run your entry with `pixel .`, which waits for app.whenReady() before loading it.",
    );
  }
  const env = options.sessionEnv ?? process.env;
  const stream = options.stream ?? streamFromEnv(env);
  const terminal = stream ? null : detect(env);
  const tty = stream ? undefined : (options.tty ?? env.PIXEL_TTY ?? ownTty());

  const embed = stream ? null : (env.PIXEL_EMBED ?? null);
  const name = options.name ?? app.getName();
  const cellZoom = new CellZoomFollower();
  let registry: ViewRegistry | null = null;
  let embedder: EmbedderHost | null = null;
  let stopping = false;
  let displays: DisplayFollower | null = null;
  const relaunchFd = process.env[RELAUNCH_FD_ENV] ? Number(process.env[RELAUNCH_FD_ENV]) : null;

  const shutdown = (code: number) => {
    if (stopping) return;
    stopping = true;
    debug("shutdown", { code, hosted: embed != null });
    liveRoots.delete(root);
    displays?.stop();
    if (embedder) uninstallEmbedderApi(embedder);
    if (registry) {
      for (const host of [...registry.hosts()]) {
        try {
          host.stop();
        } catch {}
      }
    }
    flushSessions();
    try {
      engineRoot.stop();
    } catch {}
    finish(code);
  };

  const finish = (code: number) => {
    if (options.onExit) options.onExit(code);
    else app.exit(code);
  };

  const engineRoot = createEngineRoot({
    ...options,
    tty: embed ? undefined : tty,
    stream: stream ?? undefined,
    sessionEnv: options.sessionEnv ?? (stream ? terminalFromEnv(env) : undefined),
    host: embed && tty ? { socket: embed, pane: randomBytes(8).toString("hex"), name, tty } : undefined,
    wrapper: options.wrapper ?? (embed ? undefined : terminal?.wrapper),
    keyEventTypes: true,

    devtools: options.devtools ?? process.env.NODE_ENV !== "production",
    onKey: (event) => {
      if (options.onKey?.(event) === true) return;
      registry?.handleKey(event);
    },
    onPaste: (text) => {
      options.onPaste?.(text);
      registry?.handlePaste(text);
    },
    onPasteImage: (image) => {
      options.onPasteImage?.(image);
      registry?.handlePasteImage(image);
    },
    onFocus: (focused) => {
      options.onFocus?.(focused);
      registry?.handleTerminalFocus(focused);
    },
    onVisible: (visible) => options.onVisible?.(visible),
    onResize: (size) => {
      // A display change also resizes the terminal; pick up the new scale before reading the cell size.
      displays?.check("resize");
      if (registry) {
        const ratio = cellZoom.ratio(engineRoot.info, registry.displayScale);
        debug("resize", { scale: registry.displayScale, basePx: engineRoot.info.basePx, ratio });
        if (ratio != null) {
          for (const host of registry.hosts()) {
            host.scaleZoom(ratio);
            host.popup?.scaleZoom(ratio);
          }
        }
        for (const listener of registry.resizeListeners) listener();
      }
      options.onResize?.(size);
    },
    onColors: (colors) => {
      debug("colors", { background: colors.background });
      if (registry) {
        registry.colors.set(colors);
        const background = registry.background();
        for (const host of registry.hosts()) void host.setBackground(background);
        if (embedder) broadcastTheme(embedder, registry.theme());
      }
      options.onColors?.(colors);
    },
    onLayout: (snapshot) => registry?.layout.set(snapshot),
    layoutIds: () => registry?.watchedRects() ?? [],
    onHostClosed: () => shutdown(0),
    onEngineExit: (error) => {
      if (error) process.stderr.write(`pixel engine: ${error}\n`);
      shutdown(error ? 1 : 0);
    },
  });
  initOffscreenMode(engineRoot.sharedTextures);

  const quit = (entry: ViewEntry | null) => {
    if (options.onQuit) options.onQuit((entry?.handle as WebViewHandle | null) ?? null);
    else shutdown(0);
  };

  registry = new ViewRegistry(
    engineRoot,
    hostDisplayScale(terminal, env),
    !engineRoot.info.kittyKeyboard,
    { quit: (entry: ViewEntry | null) => quit(entry) },
  );
  const views = registry;

  debug("display scale", { scale: views.displayScale });
  cellZoom.ratio(engineRoot.info, views.displayScale);
  if (!displayScalePinned(terminal, env)) {
    displays = followDisplayScale(views.scale, (scale) => options.onDisplayScale?.(scale));
  }

  embedder = {
    hosts: () => views.hosts(),
    theme: () => views.theme(),
    quit: (host) => quit([...views.views].find((view) => view.host === host) ?? null),
  };
  installEmbedderApi(embedder);

  if (tty && !embed) {
    process.on("SIGWINCH", () => {
      if (!stopping) engineRoot.nudgeResize();
    });
  }
  installSignals();

  const pageRef = createRef<WebViewHandle>();
  const loadURL = (url: string, options: LoadOptions = {}): WebViewHandle => {
    if (pageRef.current) {
      pageRef.current.loadURL(url);
      return pageRef.current;
    }
    engineRoot.flushSync(() => {
      root.render(<WebView ref={pageRef} src={url} style={{ width: "100%", height: "100%" }} {...options} />);
    });
    if (!pageRef.current) throw new Error("the page did not mount");
    return pageRef.current;
  };

  const root: Root = {
    ...engineRoot,
    get displayScale() {
      return views.displayScale;
    },
    get hosted() {
      return embed != null;
    },
    get info() {
      return engineRoot.info;
    },
    render(element: ReactNode) {
      debug("render", { width: engineRoot.info.width, height: engineRoot.info.height });
      engineRoot.render(
        <RootContext.Provider value={views}>
          {element}
        </RootContext.Provider>,
      );
    },
    loadURL,
    loadFile: (file, options) => loadURL(pathToFileURL(path.resolve(file)).href, options),
    stop(code = 0) {
      shutdown(code);
    },
    relaunch: relaunchFd != null
      ? (request) => {
          fs.writeSync(relaunchFd, JSON.stringify(request));
          shutdown(0);
        }
      : null,
  };

  try {
    const hz = screen.getPrimaryDisplay().displayFrequency;
    if (hz > 0) engineRoot.setRender({ maxFps: hz });
  } catch {}
  liveRoots.add(root);
  return root;
}
