import type { DiffRow, HighlightSpan, HostOptions, MarkdownBlock, NativeEngine, TerminalStream, TrackpadHelper } from "./native";

export interface NativeBinding {
  pollVideoEvents?(): void;
  activeDisplays?(): Array<{ x: number; y: number; width: number; height: number; hz: number; scale: number }>;
  displayScale?(): number | null;
  openFrameChannel(name: string): [number, number];
  closeFrameChannel(port: number): void;
  sendFrame(name: string, handle: number): boolean;
  receiveFrame(port: number): number;
  releaseFrame(handle: number): void;
  PixelEngine: {
    new (tty?: string, wrapper?: string, sessionEnv?: Record<string, string>, host?: HostOptions, stream?: TerminalStream, trackpadHelper?: TrackpadHelper): NativeEngine;
    withBackend(name: string, options?: string): NativeEngine;
  };
  prepareFonts?(): void;
  highlight(source: string, language: string): HighlightSpan[];
  highlightCaptures(): string[];
  diff(oldSource: string, newSource: string, contextLines?: number): DiffRow[];
  parseMarkdown(source: string, streaming?: boolean): MarkdownBlock[];
  encodeRecording?(jobJson: string, onProgress?: (err: unknown, percent: number) => void): Promise<void>;
  captureFilmstrip?(dir: string, frames: number[], tileWidth: number, width: number, height: number): Promise<Buffer>;
  videoStill?(path: string, ms: number, width: number, height: number, exact: boolean): Promise<string>;
  videoStills?(path: string, times: number[], width: number, height: number): Promise<string>;
  videoInfo?(path: string): Promise<string>;
  videoFrameTimes?(path: string): Promise<string>;
  removeVideoStills?(): void;
  compileShader?(source: string): {
    program?: number;
    params: { name: string; kind: string }[];
    error?: { kind: string; line: number; column: number; message: string };
  };
}

let installed: NativeBinding | null = null;

export function setBinding(binding: NativeBinding): void {
  installed = binding;
}

export function installedBinding(): NativeBinding | null {
  return installed;
}

export function requireBinding(): NativeBinding {
  if (!installed) throw new Error("pixel has no engine binding: import @zenbu-labs/pixel, or call setBinding() from @zenbu-labs/pixel/core first");
  return installed;
}
