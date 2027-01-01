import { installedBinding, languagesDir, requireBinding } from "./binding";

export interface DamageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SurfaceShm {
  fd: number;
  width: number;
  height: number;
  stride: number;
  size: number;
}

export interface NativeEngine {
  info(): string;
  applyOps(ops: string): void;
  measure?(ops: string, view: number, ids: number[]): { layout: string; moved: boolean } | null;
  renderNode?(view: number, id: number): Buffer | null;
  updateSurface(
    id: number,
    bgra: Buffer,
    width: number,
    height: number,
    damage?: DamageRect,
  ): void;
  updateSurfaceTexture?(
    id: number,
    handle: number,
    damageX: number,
    damageY: number,
    damageWidth: number,
    damageHeight: number,
    scrollTree?: string,
  ): void;
  updateSurfaceShm?(
    id: number,
    shm: SurfaceShm,
    damage?: DamageRect,
    released?: (...args: unknown[]) => void,
    scrollTree?: string,
  ): void;
  removeSurface(id: number): void;
  videoCommand?(command: string): void;
  surfaceStats(): string;
  framesPresented?(): number;
  startSurfaceCapture(surfaceId: number, dir: string): number;
  stopSurfaceCapture(captureId: number): string;
  captureIndex(captureId: number): string;
  captureFrame(captureId: number, index: number): Buffer;
  releaseCapture(captureId: number): void;
  setKeyEventTypes(enabled: boolean): void;
  setFocusClick(enabled: boolean): void;
  setUnfocusedHover(enabled: boolean): void;
  start(callback: (err: unknown, event: string) => void): void;
  stop(): void;
}

export type Rgba = [number, number, number, number];

export type TerminalColors = {
  foreground: Rgba | null;
  background: Rgba | null;
  palette: (Rgba | null)[];
};

/**
 * fixme: this is a very weird name to export
 */
export interface EngineInfo {
  width: number;
  height: number;
  cellWidth: number;
  cellHeight: number;
  basePx: number;
  lineHeight: number;
  displayScale: number;
  device: DeviceInfo;
  renderer?: "kitty" | "cells";
  terminal?: "ghostty" | "libghostty" | "kitty" | "monstar" | "rex" | "unknown";
  kittyKeyboard: boolean;
  hosted: boolean;
  colors: TerminalColors;
}

export interface DeviceInfo {
  name: string;
  lattice: [number, number];
  colors: "truecolor" | "256" | "16" | "mono";
  pointer: "precise" | "coarse";
}

export interface HostOptions {
  socket: string;
  pane: string;
  name: string;
  tty?: string;
}

export interface TerminalStream {
  socket: string;
  cols: number;
  rows: number;
  widthPx?: number;
  heightPx?: number;
}

export type TrackpadHelper =
  | {
      // fixme: placeholder copy
      /**
       * Connect to a trackpad helper that another app already serves at this socket path.
       * This app never starts a helper and never serves trackpad input to other apps.
       * If nothing answers, scrolling falls back to plain wheel ticks.
       */
      join: string;
      joinOrHost?: never;
    }
  | {
      // fixme: placeholder copy
      /**
       * Connect to the trackpad helper at this socket path, or start one there if nothing answers.
       * Other apps run by the same user that use this path will receive the trackpad input
       * from the helper this app starts, even after this app quits, until the last of them disconnects.
       */
      joinOrHost: string;
      join?: never;
    };

export interface HighlightSpan {
  start: number;
  end: number;
  capture: number;
}

export interface MarkdownSpan {
  start: number;
  end: number;
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  code: boolean;
  link?: string;
  incompleteLink: boolean;
}

export interface MarkdownImage {
  src: string;
  alt: string;
  at: number;
}

export interface MarkdownCell {
  text: string;
  spans: MarkdownSpan[];
  images: MarkdownImage[];
}

export interface MarkdownRow {
  cells: MarkdownCell[];
}

export interface MarkdownBlock {
  kind: "paragraph" | "heading" | "code" | "rule" | "image" | "table";
  text: string;
  spans: MarkdownSpan[];
  level: number;
  language: string;
  closed: boolean;
  quote: number;
  listDepth?: number;
  ordinal?: number;
  task?: boolean;
  itemStart: boolean;
  src: string;
  rows: MarkdownRow[];
  aligns: ("left" | "center" | "right" | "none")[];
  sourceStart: number;
  sourceEnd: number;
}

export interface DiffEmphasis {
  start: number;
  end: number;
}

export interface DiffRow {
  kind: "context" | "del" | "add" | "gap";
  oldLine?: number;
  newLine?: number;
  text: string;
  sideStart: number;
  emphasis: DiffEmphasis[];
  count?: number;
}

export function createNativeEngine(
  tty?: string,
  wrapper?: string,
  sessionEnv?: NodeJS.ProcessEnv,
  host?: HostOptions,
  stream?: TerminalStream,
  trackpadHelper?: TrackpadHelper,
): NativeEngine {
  const env = sessionEnv
    ? Object.fromEntries(
        Object.entries(sessionEnv).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : undefined;
  const pixelEngine = new (requireBinding().PixelEngine)(tty, wrapper, env, host, stream, trackpadHelper);

  return pixelEngine
}

export function prepareFonts(): void {
  requireBinding().prepareFonts?.();
}

export function highlight(source: string, language: string): HighlightSpan[] {
  return requireBinding().highlight(source, language);
}

export function loadLanguages(names: readonly string[], { dir = languagesDir() }: { dir?: string } = {}): void {
  requireBinding().loadLanguages(names.map((name) => `${dir}/${name}`));
}

export const HIGHLIGHT_CAPTURES: readonly string[] = installedBinding()?.highlightCaptures() ?? [];

export function diff(oldSource: string, newSource: string, contextLines?: number): DiffRow[] {
  return requireBinding().diff(oldSource, newSource, contextLines);
}

export function encodeRecording(
  jobJson: string,
  onProgress?: (percent: number) => void,
): Promise<void> {
  const encode = requireBinding().encodeRecording;
  if (!encode) return Promise.reject(new Error("this engine can't encode recordings"));
  return encode(
    jobJson,
    onProgress &&
      ((err, percent) => {
        if (err == null) onProgress(percent);
      }),
  );
}

export function captureFilmstrip(
  dir: string,
  frames: number[],
  tileWidth: number,
  width: number,
  height: number,
): Promise<Buffer> {
  const capture = requireBinding().captureFilmstrip;
  if (!capture) return Promise.reject(new Error("this engine can't capture filmstrips"));
  return capture(dir, frames, tileWidth, width, height);
}

export function parseMarkdown(source: string, streaming?: boolean): MarkdownBlock[] {
  return requireBinding().parseMarkdown(source, streaming);
}
