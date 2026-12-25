import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRef } from "react";
import type { ReactNode } from "react";

import { browserHost } from "./web/provider";

import { debug } from "./debug";
import { takeLaunchEnv } from "./launch";
import type { RelaunchRequest } from "./relaunch";
import { RESUME_LAUNCHER_ENV, RESUME_TOKEN_ENV, createResumeReporter, parseResumeLauncher } from "./resume";
import type { ResumeLauncher, ResumeResult } from "./resume";
import { createRoot as createEngineRoot } from "./react";
import type { EngineKeyEvent, PixelRoot, RootOptions as EngineRootOptions } from "./react";
import { RootContext, ViewRegistry } from "./registry";
import type { ViewEntry } from "./registry";
import { WebView } from "./webview";
import type { WebViewHandle, WebViewProps } from "./webview";
import { PageScaler, electronDisplays, hostDisplayScale } from "./scale";
import { detect } from "./terminal";
import { terminalWindowBounds } from "./terminal-window";
import { streamFromEnv, terminalFromEnv } from "./terminal/stream";
import { initOffscreenMode } from "./web/offscreen";
import { SCREEN_SOCKET_ENV, serveScreen } from "./screen";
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
  launcher?: ResumeLauncher;
  onKey?: (event: EngineKeyEvent) => boolean | void;
  onQuit?: (view: WebViewHandle | null) => void;
  onExit?: (code: number) => void;
}

export type LoadOptions = Omit<WebViewProps, "src" | "style" | "hidden" | "autoFocus">;

export interface Root extends Omit<PixelRoot, "render" | "flushSync" | "stop"> {
  readonly displayScale: number;
  readonly hosted: boolean;
  readonly tty: string | undefined;
  render(element: ReactNode): void;
  loadURL(url: string, options?: LoadOptions): WebViewHandle;
  loadFile(file: string, options?: LoadOptions): WebViewHandle;
  stop(code?: number, options?: { terminalClosed?: boolean }): void;
  relaunch: ((request: RelaunchRequest) => void) | null;
  readonly resumeSupported: boolean;
  setResume(args: string[] | null): ResumeResult;
}

function ownTty(): string | undefined {
  try {
    const out = execFileSync("tty", { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" }).trim();
    return out.startsWith("/dev/") ? out : undefined;
  } catch {
    return undefined;
  }
}

const liveRoots = new Set<{ stop(code: number, options: { terminalClosed: boolean }): void }>();
let signalsInstalled = false;

function zoomPages(registry: ViewRegistry, ratio: number, pageZoom: number) {
  registry.pageZoom = pageZoom;
  const zoomed = new Map<Electron.Session, Set<string>>();
  if (!browserHost) {
    for (const host of registry.hosts()) host.scaleZoom(ratio);
    return;
  }
  for (const host of registry.localHosts()) {
    if (firstOnSite(zoomed, host.webContents)) host.scaleZoom(ratio);
    if (host.popup && firstOnSite(zoomed, host.popup.webContents)) host.popup.scaleZoom(ratio);
  }
}

// Chromium shares one zoom level between all pages of a site, so zooming each page would compound
function firstOnSite(zoomed: Map<Electron.Session, Set<string>>, contents: Electron.WebContents): boolean {
  const sites = zoomed.get(contents.session) ?? new Set<string>();
  zoomed.set(contents.session, sites);
  const site = URL.parse(contents.getURL())?.host ?? "";
  if (sites.has(site)) return false;
  sites.add(site);
  return true;
}

function installSignals() {
  if (signalsInstalled) return;
  signalsInstalled = true;
  const stopAll = (code: number) => () => {
    for (const root of [...liveRoots]) root.stop(code, { terminalClosed: true });
  };
  process.on("SIGTERM", stopAll(143));
  process.on("SIGHUP", stopAll(129));
}

export function createRoot(options: RootOptions = {}): Root {
  const launched = takeLaunchEnv();
  const env = options.sessionEnv ?? { ...process.env, ...launched };
  const stream = options.stream ?? streamFromEnv(env);
  const terminal = stream ? null : detect(env);
  const tty = stream ? undefined : (options.tty ?? env.PIXEL_TTY ?? ownTty());

  const embed = stream ? null : (env.PIXEL_EMBED ?? null);
  const name = options.name ?? browserHost?.app.getName() ?? path.basename(process.argv[1] ?? "pixel");
  let scaler: PageScaler | null = null;
  let registry: ViewRegistry | null = null;
  let embedder: EmbedderHost | null = null;
  let stopping = false;
  let stopServingScreen: (() => void) | null = null;
  const relaunchFd = launched.PIXEL_RELAUNCH_FD ? Number(launched.PIXEL_RELAUNCH_FD) : null;
  const resumeToken = options.sessionEnv ? options.sessionEnv[RESUME_TOKEN_ENV] : launched[RESUME_TOKEN_ENV];
  const launcher = options.launcher ?? (options.sessionEnv ? null : parseResumeLauncher(launched[RESUME_LAUNCHER_ENV]));
  const ownsTerminal = tty != null && !embed && !stream;
  const resume = createResumeReporter(ownsTerminal ? resumeToken : undefined, launcher, (body) => engineRoot.reportResume(body));

  const shutdown = (code: number, keepResume = false) => {
    if (stopping) return;
    stopping = true;
    if (!keepResume) resume.clear();
    debug("shutdown", { code, hosted: embed != null });
    liveRoots.delete(root);
    stopServingScreen?.();
    if (embedder) browserHost?.uninstallEmbedderApi(embedder);
    if (registry) {
      for (const host of [...registry.hosts()]) {
        try {
          host.stop();
        } catch {}
      }
    }
    browserHost?.flushSessions();
    try {
      engineRoot.stop();
    } catch {}
    finish(code);
  };

  const finish = (code: number) => {
    if (options.onExit) options.onExit(code);
    else if (browserHost) browserHost.app.exit(code);
    else process.exit(code);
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
    onPaste: (event) => {
      options.onPaste?.(event);
      if (!event.defaultPrevented) registry?.handlePaste(event);
    },
    onCopy: options.onCopy,
    onFocus: (focused) => {
      options.onFocus?.(focused);
      registry?.handleTerminalFocus(focused);
    },
    onVisible: (visible) => options.onVisible?.(visible),
    onResize: (size) => {
      const ratio = scaler?.resized(engineRoot.info) ?? null;
      if (registry) {
        if (ratio != null) zoomPages(registry, ratio, scaler!.pageZoom);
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
        const theme = registry.theme();
        if (embedder && browserHost) browserHost.broadcastTheme(embedder, theme);
        else if (theme) for (const host of registry.hosts()) host.setTheme?.(theme);
      }
      options.onColors?.(colors);
    },
    onLayout: (snapshot) => registry?.layout.set(snapshot),
    layoutIds: () => registry?.watchedRects() ?? [],
    onHostClosed: () => shutdown(0),
    onEngineExit: (error) => {
      if (error) process.stderr.write(`pixel engine: ${error}\n`);
      shutdown(error ? 1 : 0, error != null);
    },
  });
  if (browserHost) initOffscreenMode(engineRoot.sharedTextures);
  const displayScale = hostDisplayScale(terminal, env);
  scaler = new PageScaler(electronDisplays, displayScale);
  scaler.resized(engineRoot.info);

  const quit = (entry: ViewEntry | null) => {
    if (options.onQuit) options.onQuit((entry?.handle as WebViewHandle | null) ?? null);
    else shutdown(0);
  };

  registry = new ViewRegistry(
    engineRoot,
    displayScale,
    !engineRoot.info.kittyKeyboard,
    { quit: (entry: ViewEntry | null) => quit(entry) },
  );
  const views = registry;
  if (tty && !embed && !env.PIXEL_DISPLAY_SCALE && !terminal?.reportsCssPixels && new Set(electronDisplays.scaleFactors()).size > 1) {
    void terminalWindowBounds().then((bounds) => {
      const ratio = bounds && !stopping ? scaler!.located(bounds) : null;
      if (ratio != null) zoomPages(views, ratio, scaler!.pageZoom);
    });
  }

  embedder = {
    hosts: () => views.localHosts(),
    theme: () => views.theme(),
    quit: (host) => quit([...views.views].find((view) => view.host === host) ?? null),
  };
  browserHost?.installEmbedderApi(embedder);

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
    displayScale: views.displayScale,
    tty,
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
    stop(code = 0, stopOptions = {}) {
      shutdown(code, stopOptions.terminalClosed ?? false);
    },
    relaunch: relaunchFd != null
      ? (request) => {
          fs.writeSync(relaunchFd, JSON.stringify(request));
          shutdown(0, true);
        }
      : null,
    resumeSupported: resume.supported,
    setResume: (args) => resume.report(args),
  };

  try {
    const hz = browserHost?.screen.getPrimaryDisplay().displayFrequency ?? 0;
    if (hz > 0) engineRoot.setRender({ maxFps: hz });
  } catch {}
  liveRoots.add(root);
  const screenSocket = launched[SCREEN_SOCKET_ENV];
  if (screenSocket) stopServingScreen = serveScreen(screenSocket, () => engineRoot.queryLayout());
  return root;
}
