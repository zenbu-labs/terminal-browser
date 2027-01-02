import { createElement, Profiler as ReactProfiler, type ReactNode } from "react";
import { ConcurrentRoot } from "react-reconciler/constants";

import {
  APP_VIEW,
  Bridge,
  ChangeSource,
  Container,
  DEVTOOLS_VIEW,
  devtoolsBridge,
  getBridge,
  MarkRef,
  reconciler,
} from "./reconciler-config";
import { isCancelable, propagate, propagatingEvent } from "./events";
import { PasteEvent, type CopyEvent, type CopyPart, type InputLine, type PasteSource, type PastedImage, type SelectionPart } from "./reconciler-config";
import type { FontFace } from "./styles";
import { createNativeEngine } from "./native";
import type { EngineInfo, HostOptions, NativeEngine, TerminalColors, TerminalStream, TrackpadHelper } from "./native";
import { Surface, surfaceId } from "./surface";
import { installedBinding } from "./binding";
import { Playback, registerVideoHost, type VideoEventJson } from "./video-host";
import { handleDevtoolsKey } from "./devtools/app";
import {
  attachDevtools,
  closeDevtools,
  engineOp,
  onEngineProfile,
  openDevtools,
  requestLayout,
  selectNode,
  startRecording,
  stopRecording,
  toggleDevtools,
  unmountDevtools,
} from "./devtools/controller";
import { setProfileExporter } from "./devtools/profile-exporter";
import { installFiberHook } from "./devtools/fiber-hook";
import type { Rgba } from "./native";
import { publishColors } from "./colors";
import { refreshTheme } from "./devtools/theme";
import {
  devtoolsStore,
  DevtoolsTab,
  engineLogs,
  inspectorStore,
  layoutStore,
  LayoutRect,
  LayoutSnapshot,
  profilerStore,
  recordSpan,
} from "./devtools/stores";
import type { LogLevel } from "./devtools/store";

function appLog(level: LogLevel, target: string, text: string): void {
  engineLogs.push(level, target, text);
}

export {
  Box,
  Text,
  Input,
  Image,
  MarkedText,
  Path,
} from "./components";
export { PasteEvent };
export { cancelable } from "./events";
export type { PropagatingEvent } from "./events";
export type { NodeHandle } from "./components";
export { appLog };
export { layoutStore, profilerStore, engineLogs } from "./devtools/stores";
export { useStore } from "./devtools/store";
export type { LogRow, LogBuffer } from "./devtools/store";
export type { DevtoolsTab, LayoutSnapshot, ProfileSession } from "./devtools/stores";
export type {
  BoxProps,
  TextProps,
  TextSpan,
  InputGutter,
  InputProps,
  MarkRef,
  PasteSource,
  PastedImage,
  CaretInfo,
  CaretShape,
  ChangeInfo,
  InputLine,
  ChangeSource,
  ImageProps,
  ImageAdvancedProps,
  MarkedTextProps,
  ClickEvent,
  ContextMenuEvent,
  ContainerSelection,
  CopyEvent,
  CopyPart,
  DragEvent,
  EventMods,
  MouseMoveEvent,
  MouseDownEvent,
  KeyEvent,
  PointerHandlers,
  ScrollAlign,
  ScrollAxis,
  ScrollEvent,
  SelectionPart,
  WheelEvent,
  PointerEvent,
  ShapeStroke,
  PathProps,
} from "./reconciler-config";
export type { BlendMode, Color, Edges, Ellipsis, Filter, FontFace, FontFamily, InsetEdges, InsetValue, LinearGradient, Mask, MaskStop, PointerShape, ScrollbarStyle, Style } from "./styles";
export type {
  DeviceInfo,
  DiffEmphasis,
  DiffRow,
  EngineInfo,
  HighlightSpan,
  HostOptions,
  MarkdownBlock,
  MarkdownCell,
  MarkdownImage,
  MarkdownRow,
  MarkdownSpan,
  Rgba,
  SurfaceShm,
  TerminalColors,
  TerminalStream,
  TrackpadHelper,
} from "./native";
export { shader, ShaderError } from "./shader";
export type { Shader, ShaderParam, ShaderParamType, ShaderUse } from "./shader";
export { HIGHLIGHT_CAPTURES, captureFilmstrip, diff, encodeRecording, highlight, parseMarkdown, prepareFonts } from "./native";
export { useTerminalColors } from "./colors";
export { Surface, SurfaceCapture } from "./surface";
export { videoFrameTimes, videoInfo, videoStill } from "./video-files";
export type { StillOptions, VideoInfo, VideoState, VideoStill } from "./video-files";
export type { VideoStats } from "./video-host";
export type {
  SurfaceFrame,
  SurfaceTexture,
  CaptureStats,
  CaptureFrameMeta,
  CaptureIndex,
} from "./surface";
export { Markdown, MARKDOWN_LAYOUT } from "./markdown";
export type { MarkdownLabels, MarkdownLayout, MarkdownProps, MarkdownShader, MarkdownTheme } from "./markdown";
export { openDevtools, closeDevtools, toggleDevtools, requestLayout, engineOp };

export function requestClipboardImage(): void {
  const bridge = getBridge();
  bridge.push(APP_VIEW, { op: "requestClipboardImage" });
  bridge.flush();
}

export interface Idle {
  applyMs: number;
}

const idleCallbacks = new Map<number, (idle: Idle) => void>();
let nextIdleRequest = 0;

export function requestIdle(callback: (idle: Idle) => void): () => void {
  const request = nextIdleRequest++;
  idleCallbacks.set(request, callback);
  const bridge = getBridge();
  bridge.push(APP_VIEW, { op: "requestIdle", request });
  bridge.flush();
  return () => idleCallbacks.delete(request);
}

export function setClipboard(text: string): void {
  const bridge = getBridge();
  bridge.push(APP_VIEW, { op: "setClipboard", text });
  bridge.flush();
}

export interface KeyMods {
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  super: boolean;
}

export interface EngineKeyEvent {
  key: string;
  kind: "press" | "repeat" | "release";
  text?: string;
  mods: KeyMods;
}

export type BackendMessage = { type: string; [key: string]: unknown };

export type DefaultMenuEntry =
  | { separator?: false; key: string; label: string; shortcut?: string; enabled: boolean }
  | { separator: true };

// fixme: placeholder copy
/**
 * The built-in right-click menu, handed to the app to draw instead of the engine.
 * Call `choose` with an item's key to run it, or `dismiss` when the menu closes without a choice.
 */
export interface DefaultMenu {
  x: number;
  y: number;
  items: DefaultMenuEntry[];
  choose(key: string): void;
  dismiss(): void;
}

export interface RootOptions {
  fonts?: FontFace[];
  onKey?: (event: EngineKeyEvent) => void;
  onRightClick?: (event: { x: number; y: number }) => void;
  // fixme: placeholder copy
  /** Draw the built-in right-click menu (undo, copy, paste and the rest) with the app's own components. */
  onDefaultMenu?: (menu: DefaultMenu) => void;
  onPaste?: (event: PasteEvent) => void;
  onCopy?: (event: CopyEvent) => void;
  copyOnSelect?: boolean;
  shaderFps?: number;
  onFocus?: (focused: boolean) => void;
  onVisible?: (visible: boolean) => void;
  onEngineExit?: (error: string | null) => void;
  onResize?: (size: { width: number; height: number; basePx: number }) => void;
  onColors?: (colors: TerminalColors) => void;
  onLayout?: (snapshot: LayoutSnapshot) => void;
  layoutIds?: () => number[];
  onHostClosed?: () => void;
  keyEventTypes?: boolean;
  focusClick?: boolean;
  unfocusedHover?: boolean;
  devtools?: boolean;
  cwd?: string;
  tty?: string;
  host?: HostOptions;
  stream?: TerminalStream;
  wrapper?: "tmux";
  sessionEnv?: NodeJS.ProcessEnv;
  // fixme: placeholder copy
  /**
   * Where trackpad scroll and pinch gestures come from on macOS.
   * Leave it out to start a private helper that only this app uses and that quits with it.
   * `join` connects to a helper another app serves; `joinOrHost` may start one that other apps share.
   */
  trackpadHelper?: TrackpadHelper;
}

export interface EngineRootOptions extends RootOptions {
  engine?: NativeEngine;
  onBackendMessage?: (message: BackendMessage) => void;
}


export interface RenderSettings {
  maxFps?: number;
  highlightTransmits?: boolean;
  frameEvents?: boolean;
  tiles?: "auto" | "on" | "off";
  imageRate?: "auto" | number;
}

export interface ProgramStatus {
  id?: string;
  state: "idle" | "working" | "done" | "blocked" | "error" | "clear";
  kind?: "permission" | "question" | "auth";
  progress?: number;
  app?: string;
  title?: string;
  msg?: string;
}

export interface PixelRoot {
  info: EngineInfo;
  sharedTextures: boolean;
  visible(): boolean;
  onVisibleChange(listener: () => void): () => void;
  render(element: ReactNode): void;
  flushSync<T>(fn: () => T): T;
  registerFont(face: FontFace): Promise<void>;
  createSurface(): Surface;
  surfaceStats(): SurfaceStats;
  framesPresented(): number;
  stop(): void;
  openDevtools(tab?: DevtoolsTab): void;
  closeDevtools(): void;
  startProfile(): void;
  stopProfile(): Promise<string | null>;
  setRender(settings: RenderSettings): void;
  setLogFile(path: string | null): void;
  setFocusClick(enabled: boolean): void;
  setUnfocusedHover(enabled: boolean | null): void;
  highlightTransmits(): boolean;
  // nudge resize is a ridiculous api
  nudgeResize(): void;
  queryLayout(ids?: number[]): void;
  measureBeforePaint(done: () => void): void;
  setClearColor(color: Rgba): void;
  setCopyOnSelect(on: boolean): void;
  setShaderFps(fps: number): void;
  requestClipboardImage(): void;
  setClipboard(text: string): void;
  setTitle(text: string): void;
  setStatus(status: ProgramStatus): void;
  statusSupported(): boolean;
  onStatusSupportedChange(listener: () => void): () => void;
}

export interface EngineRoot extends PixelRoot {
  sendToBackend(message: BackendMessage): void;
  reportResume(body: string): void;
}


export interface SurfaceStats {
  submitted: number;
  coalesced: number;
  presented: number;
  rows: number;
}

/**
 * this looks like a really sus data type to me (probably should be a discriminated union over type?)
 */
interface EngineEventJson {
  type: string;
  targets?: number[];
  origins?: [number, number][];
  atMs?: number;
  view?: number;
  node?: number;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  mods?: KeyMods;
  offset?: number | null;
  character?: number | null;
  max?: number;
  offsetX?: number;
  maxX?: number;
  following?: boolean;
  stuck?: boolean;
  width?: number;
  height?: number;
  cellWidth?: number;
  cellHeight?: number;
  basePx?: number;
  lineHeight?: number;
  displayScale?: number;
  colors?: TerminalColors;
  message?: string;
  error?: string | null;
  path?: string;
  id?: number;
  video?: number;
  cursor?: number;
  change?: number;
  caret?: { x: number; y: number; w: number; h: number };
  lines?: InputLine[];
  source?: string;
  request?: number;
  selection?: { start: number; end: number } | null;
  shader?: string;
  applyMs?: number;
  seq?: number;
  token?: number;
  items?: DefaultMenuEntry[];
  epochMs?: number;
  deltaX?: number;
  deltaY?: number;
  precise?: boolean;
  focused?: boolean;
  visible?: boolean;
  phase?: string;
  kind?: string;
  button?: string;
  w?: number;
  h?: number;
  parts?: unknown[];
  level?: string;
  target?: string;
  stats?: { frameMs: number; fps: number };
  nodes?: LayoutRect[];
  partial?: boolean;
  spans?: Array<{
    name: string;
    start: number;
    dur: number;
    depth: number;
    view: number;
    arg?: number | null;
  }>;
  counters?: Array<{ name: string; at: number; value: number }>;
  marks?: unknown[];
  setup?: Record<string, string>;
}

function applyColors(colors: TerminalColors): void {
  publishColors(colors);
  refreshTheme(colors);
  devtoolsStore.update((s) => ({ ...s, background: colors.background }));
}

function fontFaceOp(face: FontFace) {
  return { family: face.family, path: face.src, weight: face.weight, italic: face.style === "italic" };
}

export interface RootPlatform {
  installConsoleCapture(): void;
  setProfileDirectory(dir: string): void;
  exportProfile(): string | null;
  requestFrameRate(fps: number): void;
  onTerminalResize(listener: () => void): () => void;
  onProcessExit(listener: () => void): () => void;
  exitWithEngine(error: string | null): void;
}

function rethrowUncaught(error: unknown) {
  setImmediate(() => {
    throw error;
  });
}

export function createEngineRoot(options: EngineRootOptions, platform: RootPlatform): EngineRoot {
  const bridge = options.engine
    ? new Bridge(options.engine)
    : options.tty || options.host || options.stream
      ? new Bridge(createNativeEngine(options.tty, options.wrapper, options.sessionEnv, options.host, options.stream, options.trackpadHelper))
      : getBridge(options.wrapper, options.trackpadHelper);
  const devtoolsEnabled = options.devtools !== false;
  setProfileExporter(platform.exportProfile);
  if (options.cwd) platform.setProfileDirectory(options.cwd);
  let devtoolsInstalled = false;
  const enableDevtools = () => {
    if (devtoolsInstalled) return;
    devtoolsInstalled = true;
    platform.installConsoleCapture();
    installFiberHook();
    reconciler.injectIntoDevTools();
    bridge.onFlush = (sample) => {
      recordSpan({
        name: sample.measured ? `layout measure (${sample.ops} ops)` : `ops flush (${sample.ops} ops)`,
        start: sample.start,
        dur: sample.dur,
        depth: 0,
        lane: "bridge",
        arg: sample.seq,
      });
    };
  };
  const info = JSON.parse(bridge.engine.info()) as EngineInfo;
  applyColors(info.colors);
  bridge.engine.setKeyEventTypes(!!options.keyEventTypes);
  if (options.focusClick !== undefined) bridge.engine.setFocusClick(options.focusClick);
  if (options.unfocusedHover !== undefined) bridge.engine.setUnfocusedHover(options.unfocusedHover);
  const askLayout = (ids?: number[]) => {
    if (ids?.length !== 0) bridge.push(APP_VIEW, { op: "queryLayout", ids });
  };
  const queryLayout = (ids?: number[]) => {
    askLayout(ids);
    bridge.flush();
  };
  let visible = true;
  const visibleListeners = new Set<() => void>();
  const setVisible = (next: boolean) => {
    if (next === visible) return;
    visible = next;
    for (const listener of [...visibleListeners]) listener();
  };
  const isVisible = () => visible;
  const onVisibleChange = (listener: () => void) => {
    visibleListeners.add(listener);
    return () => {
      visibleListeners.delete(listener);
    };
  };
  let statusSupported = false;
  const statusSupportedListeners = new Set<() => void>();
  let stopRequeryingWhenShown = () => {};
  if (options.onLayout) {
    let queued = false;
    let appCommitted = false;
    let missed = false;
    const queryWatched = () => queryLayout(options.layoutIds?.());
    stopRequeryingWhenShown = onVisibleChange(() => {
      if (!visible || !missed) return;
      missed = false;
      queryWatched();
    });
    bridge.layoutIds = () => options.layoutIds?.() ?? [];
    bridge.onMeasured = (layout) => receiveLayout(JSON.parse(layout));
    bridge.afterCommit = (view) => {
      appCommitted ||= view === APP_VIEW;
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (appCommitted && !bridge.wantsMeasure()) {
          if (visible) askLayout(options.layoutIds?.());
          else missed = true;
        }
        appCommitted = false;
        bridge.flush();
      });
    };
  }
  const container: Container = { bridge, view: APP_VIEW, children: [] };
  bridge.containers[APP_VIEW] = container;
  let nextFontRequest = 0;
  const fontRequests = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  const requestFont = (face: FontFace, settle: { resolve: () => void; reject: (error: Error) => void }) => {
    const request = nextFontRequest++;
    fontRequests.set(request, settle);
    bridge.push(APP_VIEW, { op: "registerFont", request, ...fontFaceOp(face) });
  };
  for (const face of options.fonts ?? []) requestFont(face, { resolve: () => {}, reject: (error) => console.error(error.message) });
  const root = reconciler.createContainer(
    container,
    ConcurrentRoot,
    null,
    false,
    null,
    "pixel",
    rethrowUncaught,
    reconciler.defaultOnCaughtError,
    (error: unknown) => {
      engineLogs.push("error", "react", String(error));
    },
    () => {},
    null
  );
  if (devtoolsEnabled) platform.installConsoleCapture();

  const videos = new Map<number, Playback>();
  let videoTimer: ReturnType<typeof setInterval> | undefined;
  let nextVideoId = 1;
  let nextSurfaceId = 1;

  const propsOf = (view: number) => bridge.propsById[view] as Map<number, Record<string, unknown>> | undefined;
  const answer = (view: number, token: number | undefined, run: () => { defaultPrevented: boolean }) => {
    let prevented = false;
    try {
      prevented = run().defaultPrevented;
    } finally {
      if (typeof token === "number") {
        bridge.flush();
        bridge.push(view, { op: "resolveEvent", token, prevented });
        bridge.flush();
      }
    }
  };

  const commitThenAck = (view: number, ack: "ackKey" | "ackChange", token: number | undefined, run: () => void) => {
    try {
      reconciler.flushSyncFromReconciler(run);
    } finally {
      if (typeof token === "number") {
        bridge.flush();
        bridge.push(view, { op: ack, token });
        bridge.flush();
      }
    }
  };

  const receiveLayout = (event: EngineEventJson) => {
    const rects = new Map<number, LayoutRect>();
    for (const node of event.nodes ?? []) rects.set(node.id, node);
    const snapshot: LayoutSnapshot = {
      rects,
      stats: event.stats ?? { frameMs: 0, fps: 0 },
      width: event.width ?? 0,
      height: event.height ?? 0,
      at: Date.now(),
    };
    if (!event.partial) layoutStore.set(snapshot);
    options.onLayout?.(snapshot);
  };

  let firstRender: "none" | "pending" | "done" = "none";
  let typedEarly: EngineEventJson[] = [];

  const finishFirstRender = () => {
    if (firstRender === "done") return;
    firstRender = "done";
    queueMicrotask(() => {
      const events = typedEarly;
      typedEarly = [];
      for (const event of events) dispatch(event);
    });
  };

  const dispatch = (event: EngineEventJson) => {
    // Before the first render commits, nothing is focused, so typed input would be lost.
    if (firstRender === "pending" && (event.type === "key" || event.type === "paste")) {
      typedEarly.push(event);
      return;
    }
    const view = event.view ?? APP_VIEW;
    switch (event.type) {
      case "click": {
        commitThenAck(view, "ackKey", event.token, () => {
          const click = propagatingEvent({ x: event.x!, y: event.y!, offset: event.offset ?? undefined, character: event.character ?? undefined });
          propagate(propsOf(view), event.targets ?? [], "onClick", click);
        });
        break;
      }
      case "clickOutside": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onClickOutside?.(propagatingEvent({ x: event.x!, y: event.y! }));
        break;
      }
      case "change": {
        bridge.seenChanges[view].set(event.node!, event.change ?? 0);
        const props = bridge.propsById[view]?.get(event.node!);
        commitThenAck(view, "ackChange", event.token, () =>
          props?.onChange?.(event.text!, {
            cursor: event.cursor ?? 0,
            ...(event.caret ?? { x: 0, y: 0, w: 0, h: 0 }),
            selection: event.selection ?? null,
            source: (event.source as ChangeSource) ?? "edit",
            marks: (event.marks as MarkRef[] | undefined) ?? [],
          })
        );
        break;
      }
      case "caret": {
        const props = bridge.propsById[view]?.get(event.node!);
        reconciler.flushSyncFromReconciler(() =>
          props?.onCaret?.({
            cursor: event.cursor ?? 0,
            ...(event.caret ?? { x: 0, y: 0, w: 0, h: 0 }),
            selection: event.selection ?? null,
          })
        );
        break;
      }
      case "shaderEnd": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onShaderEnd?.(event.shader!);
        break;
      }
      case "lines": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onLines?.(event.lines ?? []);
        break;
      }
      case "submit": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onSubmit?.(event.text!, (event.marks as MarkRef[] | undefined) ?? []);
        break;
      }
      case "serializeMarks": {
        const request = (event.marks ?? []) as unknown as Array<{
          node: number;
          id: number;
          index: number;
        }>;
        const replies: Array<{ index: number; data: string }> = [];
        for (const entry of request) {
          const props = bridge.propsById[view]?.get(entry.node);
          const data = props?.serializeMark?.(entry.id);
          if (typeof data === "string") replies.push({ index: entry.index, data });
        }
        bridge.push(view, { op: "richClipboard", token: event.token as number, marks: replies });
        bridge.flush();
        break;
      }
      case "pasteImage": {
        const image = {
          path: event.path!,
          width: event.width!,
          height: event.height!,
          source: event.source as PasteSource,
        };
        const paste = new PasteEvent("", null, image);
        bridge.propsById[view]?.get(event.node!)?.onPaste?.(paste);
        if (!paste.defaultPrevented && view === APP_VIEW) options.onPaste?.(paste);
        break;
      }
      case "scroll": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onScroll?.({ offset: event.offset!, max: event.max!, offsetX: event.offsetX!, maxX: event.maxX!, following: !!event.following });
        break;
      }
      case "stick": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onStick?.(!!event.stuck);
        break;
      }
      case "selection": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onSelection?.({
          text: event.text ?? "",
          x: event.x ?? 0,
          y: event.y ?? 0,
          w: event.w ?? 0,
          h: event.h ?? 0,
          parts: (event.parts ?? []) as SelectionPart[],
        });
        break;
      }
      case "copy": {
        const copy = propagate(propsOf(view), event.targets ?? [], "onCopy", propagatingEvent({ text: event.text ?? "", parts: (event.parts ?? []) as CopyPart[] }));
        if (!copy.propagationStopped && view === APP_VIEW) options.onCopy?.(copy);
        break;
      }
      case "drag": {
        const drag = propagatingEvent({
          phase: event.phase as "start" | "move" | "end",
          x: event.x!,
          y: event.y!,
          mods: event.mods ?? { shift: false, alt: false, ctrl: false, super: false },
          offset: event.offset ?? undefined,
        });
        propagate(propsOf(view), event.targets ?? [], "onDrag", drag);
        break;
      }
      case "hoverEnter": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onMouseEnter?.();
        break;
      }
      case "hoverLeave": {
        const props = bridge.propsById[view]?.get(event.node!);
        props?.onMouseLeave?.();
        break;
      }
      case "wheel": {
        const wheel = propagatingEvent({
          x: event.x!,
          y: event.y!,
          deltaX: event.deltaX ?? 0,
          deltaY: event.deltaY ?? 0,
          precise: !!event.precise,
          mods: event.mods ?? { shift: false, alt: false, ctrl: false, super: false },
        });
        answer(view, event.token, () =>
          propagate(propsOf(view), event.targets ?? [], "onWheel", wheel, (index) => {
            const [x, y] = event.origins?.[index] ?? [0, 0];
            wheel.x = event.x! - x;
            wheel.y = event.y! - y;
          }),
        );
        break;
      }
      case "mouseDown": {
        const down = propagatingEvent({
          button: event.button as "left" | "middle" | "right" | "none",
          mods: event.mods ?? { shift: false, alt: false, ctrl: false, super: false },
          x: event.x!,
          y: event.y!,
        });
        answer(view, event.token, () => propagate(propsOf(view), event.targets ?? [], "onMouseDown", down));
        break;
      }
      case "pointer": {
        const pointer = propagatingEvent({
          kind: event.kind as "down" | "up" | "move",
          button: event.button as "left" | "middle" | "right" | "none",
          mods: event.mods!,
          x: event.x!,
          y: event.y!,
        });
        propagate(propsOf(view), event.targets ?? [], "onPointer", pointer, (index) => {
          const [x, y] = event.origins?.[index] ?? [0, 0];
          pointer.x = event.x! - x;
          pointer.y = event.y! - y;
        });
        break;
      }
      case "mouseMove": {
        const move = propagatingEvent({ x: event.x!, y: event.y!, offset: event.offset ?? undefined });
        propagate(propsOf(view), event.targets ?? [], "onMouseMove", move);
        break;
      }
      case "colors": {
        info.colors = event.colors!;
        applyColors(info.colors);
        options.onColors?.(info.colors);
        break;
      }
      case "resize": {
        const size = {
          width: event.width!,
          height: event.height!,
          basePx: event.basePx!,
        };
        if (view === APP_VIEW) {
          info.width = size.width;
          info.height = size.height;
          info.cellWidth = event.cellWidth!;
          info.cellHeight = event.cellHeight!;
          info.basePx = size.basePx;
          info.lineHeight = event.lineHeight!;
          info.displayScale = event.displayScale!;
          options.onResize?.(size);
        } else if (devtoolsBridge() === bridge) {
          devtoolsStore.update((s) => ({ ...s, ...size }));
        }
        break;
      }
      case "key": {
        commitThenAck(view, "ackKey", event.token, () => {
          if (view === DEVTOOLS_VIEW) {
            if (devtoolsBridge() === bridge) handleDevtoolsKey(event.key!);
          } else {
            options.onKey?.({
              key: event.key!,
              kind: event.kind as "press" | "repeat" | "release",
              text: event.text,
              mods: event.mods!,
            });
          }
        });
        break;
      }
      case "nodeKey": {
        const key = propagatingEvent({
          key: event.key!,
          kind: event.kind as "press" | "repeat" | "release",
          text: event.text,
          mods: event.mods!,
        });
        answer(view, event.token, () => reconciler.flushSyncFromReconciler(() => propagate(propsOf(view), event.targets ?? [], "onKey", key)));
        break;
      }
      case "rightClick": {
        const nodes = event.targets ?? [];
        if (nodes.length > 0) propagate(propsOf(view), nodes, "onContextMenu", propagatingEvent({ x: event.x!, y: event.y!, offset: event.offset ?? undefined }));
        else if (view === APP_VIEW) options.onRightClick?.({ x: event.x!, y: event.y! });
        break;
      }
      case "menu": {
        if (view !== APP_VIEW || !options.onDefaultMenu) break;
        const items = (event.items ?? []).filter((item) => item.separator || item.key !== "menu:devtools" || devtoolsEnabled);
        while (items.at(-1)?.separator) items.pop();
        const send = (key: string | null) => {
          bridge.push(APP_VIEW, { op: "chooseMenuItem", key });
          bridge.flush();
        };
        // The app usually closes its menu in the same click; run the choice once that menu is gone so Select All does not reach into it.
        const sendAfterClose = (key: string | null) => setTimeout(() => send(key), 0);
        if (items.length === 0) {
          send(null);
          break;
        }
        options.onDefaultMenu({ x: event.x!, y: event.y!, items, choose: (key) => sendAfterClose(key), dismiss: () => sendAfterClose(null) });
        break;
      }
      case "paste": {
        const paste = new PasteEvent(event.text ?? "", (event.path as string | null | undefined) ?? null, null);
        if (event.node == null) {
          if (view === APP_VIEW) options.onPaste?.(paste);
          break;
        }
        const handler = bridge.propsById[view]?.get(event.node)?.onPaste;
        answer(view, event.token, () => {
          handler?.(paste);
          return { defaultPrevented: paste.defaultPrevented && isCancelable(handler) };
        });
        break;
      }
      case "focus":
        options.onFocus?.(!!event.focused);
        break;
      case "visible":
        reconciler.flushSyncFromReconciler(() => setVisible(!!event.visible));
        options.onVisible?.(!!event.visible);
        if (event.visible) {
          bridge.push(view, { op: "shown" });
          bridge.flush();
        }
        break;
      case "statusSupported":
        statusSupported = true;
        for (const listener of [...statusSupportedListeners]) listener();
        break;
      case "devtools":
        enableDevtools();
        attachDevtools(bridge);
        toggleDevtools();
        break;
      case "inspect":
        if (devtoolsEnabled && view === APP_VIEW && event.node != null) {
          enableDevtools();
          attachDevtools(bridge);
          openDevtools(event.node);
          selectNode(event.node, true);
        }
        break;
      case "log":
        engineLogs.push(
          (event.level as LogLevel) ?? "info",
          event.target ?? "engine",
          event.message ?? event.text ?? "",
          event.epochMs
        );
        break;
      case "layout":
        receiveLayout(event);
        break;
      case "profile":
        onEngineProfile({
          epochMs: event.epochMs ?? 0,
          spans: event.spans ?? [],
          counters: event.counters ?? [],
          marks: (event.marks as Array<{
            name: string;
            label: string;
            start: number;
            dur: number;
            view: number;
          }> | undefined) ?? [],
          setup: event.setup,
        });
        break;
      case "error":
        engineLogs.push("error", "bridge", event.message ?? "unknown bridge error");
        break;
      case "hostClosed":
        options.onHostClosed?.();
        break;
      case "idle": {
        const callback = idleCallbacks.get(event.request!);
        idleCallbacks.delete(event.request!);
        callback?.({ applyMs: event.applyMs ?? 0 });
        break;
      }
      case "fontRegistered": {
        const settle = fontRequests.get(event.request!);
        fontRequests.delete(event.request!);
        if (event.error) settle?.reject(new Error(`font ${event.path} failed to load: ${event.error}`));
        else settle?.resolve();
        break;
      }
      case "video":
        videos.get(event.video!)?.receive(event as unknown as VideoEventJson);
        break;
      case "exit":
        if (options.onEngineExit) {
          options.onEngineExit(event.error ?? null);
        } else {
          platform.exitWithEngine(event.error ?? null);
        }
        break;
      default:
        options.onBackendMessage?.(event as unknown as BackendMessage);
    }
  };

  bridge.engine.start((err, json) => {
    if (err) return;
    const event = JSON.parse(json) as EngineEventJson;
    dispatch(event);
    if (event.atMs && event.type !== "profile" && profilerStore.get().recording) {
      const now = performance.timeOrigin + performance.now();
      recordSpan({
        name: `event ${event.type}`,
        start: event.atMs,
        dur: Math.max(now - event.atMs, 0.01),
        depth: 0,
        lane: "bridge",
      });
    }
  });

  const menuMode = options.onRightClick ? "off" : options.onDefaultMenu ? "delegate" : devtoolsEnabled ? "draw" : "off";
  if (menuMode !== "draw") {
    bridge.push(APP_VIEW, { op: "setMenuMode", mode: menuMode });
    bridge.flush();
  }
  if (options.copyOnSelect) {
    bridge.push(APP_VIEW, { op: "setCopyOnSelect", on: true });
    bridge.flush();
  }
  if (options.shaderFps) {
    bridge.push(APP_VIEW, { op: "setShaderFps", fps: options.shaderFps });
    bridge.flush();
  }

  /**
   * 
   * fixme: node types?
   */
  const forwardResize = () => bridge.engine.applyOps(JSON.stringify({ view: 0, ops: [] }));
  const ownsStdout = !options.tty && !options.host;
  const stopForwardingResize = ownsStdout ? platform.onTerminalResize(forwardResize) : () => {};

  const stopRestoringOnExit = platform.onProcessExit(() => bridge.engine.stop());

  const onAppRender = (
    _id: string,
    phase: "mount" | "update" | "nested-update",
    actualDuration: number,
    _baseDuration: number,
    startTime: number,
    commitTime: number
  ) => {
    recordSpan({
      name: `react ${phase}`,
      start: performance.timeOrigin + startTime,
      dur: Math.max(commitTime - startTime, actualDuration),
      depth: 0,
      lane: "react",
      self: actualDuration,
    });
  };

  const engineRoot: EngineRoot = {
    info,
    sharedTextures: typeof bridge.engine.updateSurfaceTexture === "function",
    visible: isVisible,
    onVisibleChange,
    statusSupported: () => statusSupported,
    onStatusSupportedChange(listener) {
      statusSupportedListeners.add(listener);
      return () => {
        statusSupportedListeners.delete(listener);
      };
    },
    render(element: ReactNode) {
      const wrapped = devtoolsEnabled
        ? createElement(ReactProfiler, { id: "pixel-app", onRender: onAppRender }, element)
        : element;
      if (firstRender === "none") firstRender = "pending";
      reconciler.updateContainer(wrapped, root, null, finishFirstRender);
    },
    flushSync(fn) {
      return reconciler.flushSyncFromReconciler(fn);
    },
    registerFont(face: FontFace) {
      return new Promise<void>((resolve, reject) => {
        requestFont(face, { resolve, reject });
        bridge.flush();
      });
    },
    createSurface() {
      return new Surface(bridge.engine, nextSurfaceId++);
    },
    surfaceStats() {
      return JSON.parse(bridge.engine.surfaceStats()) as SurfaceStats;
    },
    framesPresented() {
      return bridge.engine.framesPresented?.() ?? 0;
    },
    stop() {
      bridge.engine.stop();
      reconciler.flushSyncFromReconciler(() => {
        reconciler.updateContainer(null, root, null, null);
      });
      if (devtoolsBridge() === bridge) unmountDevtools();
      clearInterval(videoTimer);
      stopRequeryingWhenShown();
      stopForwardingResize();
      stopRestoringOnExit();
    },
    openDevtools(tab?: DevtoolsTab) {
      enableDevtools();
      attachDevtools(bridge);
      if (tab) devtoolsStore.update((s) => ({ ...s, tab }));
      openDevtools();
    },
    startProfile() {
      enableDevtools();
      attachDevtools(bridge);
      startRecording();
    },
    stopProfile() {
      return new Promise<string | null>((resolve) => {
        const now = profilerStore.get();
        if (!now.recording && !now.pendingStop) {
          resolve(platform.exportProfile());
          return;
        }
        const unsubscribe = profilerStore.subscribe(() => {
          const state = profilerStore.get();
          if (state.recording || state.pendingStop) return;
          unsubscribe();
          resolve(platform.exportProfile());
        });
        stopRecording();
      });
    },
    setRender(settings: RenderSettings) {
      // The browser should not bother producing frames the engine would only drop.
      if (settings.maxFps !== undefined) platform.requestFrameRate(settings.maxFps);
      devtoolsStore.update((s) => ({
        ...s,
        maxFps: settings.maxFps ?? s.maxFps,
        highlightTransmits: settings.highlightTransmits ?? s.highlightTransmits,
      }));
      bridge.push(APP_VIEW, { op: "setRender", maxFps: settings.maxFps });
      if (
        settings.highlightTransmits !== undefined ||
        settings.frameEvents !== undefined ||
        settings.tiles !== undefined ||
        settings.imageRate !== undefined
      ) {
        bridge.push(APP_VIEW, {
          op: "presenter",
          highlightTransmits: settings.highlightTransmits,
          frameEvents: settings.frameEvents,
          tiles: settings.tiles,
          imageRate: settings.imageRate,
        });
      }
      bridge.flush();
    },
    setLogFile(path: string | null) {
      bridge.push(APP_VIEW, { op: "setLogFile", path });
      bridge.flush();
    },
    setFocusClick(enabled: boolean) {
      bridge.push(APP_VIEW, { op: "setFocusClick", on: enabled });
      bridge.flush();
    },
    setUnfocusedHover(enabled: boolean | null) {
      bridge.push(APP_VIEW, { op: "setUnfocusedHover", on: enabled });
      bridge.flush();
    },
    highlightTransmits() {
      return devtoolsStore.get().highlightTransmits;
    },
    closeDevtools() {
      if (devtoolsBridge() === bridge) closeDevtools();
    },
    // shitty name     
    nudgeResize() {
      forwardResize();
    },
    queryLayout,
    measureBeforePaint(done: () => void) {
      bridge.measureBeforePaint(done);
    },
    setClearColor(color: Rgba) {
      bridge.push(APP_VIEW, { op: "setClearColor", color });
      bridge.flush();
    },
    setCopyOnSelect(on: boolean) {
      bridge.push(APP_VIEW, { op: "setCopyOnSelect", on });
      bridge.flush();
    },
    setShaderFps(fps: number) {
      bridge.push(APP_VIEW, { op: "setShaderFps", fps });
      bridge.flush();
    },
    requestClipboardImage() {
      bridge.push(APP_VIEW, { op: "requestClipboardImage" });
      bridge.flush();
    },
    setClipboard(text: string) {
      bridge.push(APP_VIEW, { op: "setClipboard", text });
      bridge.flush();
    },
    setTitle(text: string) {
      bridge.push(APP_VIEW, { op: "setTitle", text });
      bridge.flush();
    },
    setStatus(status: ProgramStatus) {
      const progress = status.progress === undefined ? undefined : Math.round(Math.min(100, Math.max(0, status.progress)));
      bridge.push(APP_VIEW, { op: "setStatus", ...status, progress });
      bridge.flush();
    },
    sendToBackend(message) {
      bridge.push(APP_VIEW, { op: "backendMessage", message });
      bridge.flush();
    },
    reportResume(body) {
      bridge.push(APP_VIEW, { op: "reportResume", body });
      bridge.flush();
    },
  };
  registerVideoHost(engineRoot, {
    open(path, receive) {
      const id = nextVideoId++;
      const playback = new Playback(bridge.engine, id, new Surface(bridge.engine, nextSurfaceId++), receive, () => {
        videos.delete(id);
        if (!videos.size) clearInterval(videoTimer);
      });
      const poll = installedBinding()?.pollVideoEvents;
      if (!videos.size && poll && !process.versions.electron) videoTimer = setInterval(poll, 16).unref();
      videos.set(id, playback);
      playback.send({ op: "open", path, surface: surfaceId(playback.surface) });
      return playback;
    },
  });
  return engineRoot;
}

export { inspectorStore };
