import type { NativeEngine } from "./native";
import type { Surface } from "./surface";
import type { VideoInfo, VideoState } from "./video-files";

export interface VideoStats {
  framesShown: number;
  firstFrameMs: number | null;
  lastSeek: { exact: boolean; ms: number } | null;
}

export interface VideoEventJson {
  kind: "ready" | "state" | "time" | "stats";
  info?: VideoInfo;
  stats?: VideoStats;
  state?: VideoState;
  ms?: number;
}

export class Playback {
  private closed = false;

  constructor(
    private readonly engine: NativeEngine,
    private readonly id: number,
    readonly surface: Surface,
    readonly receive: (event: VideoEventJson) => void,
    private readonly onClose: () => void,
  ) {}

  send(command: Record<string, unknown>): void {
    if (this.closed) return;
    const submit = this.engine.videoCommand;
    if (!submit) throw new Error("this engine can't play video");
    submit.call(this.engine, JSON.stringify({ ...command, id: this.id }));
  }

  close(): void {
    if (this.closed) return;
    this.send({ op: "close" });
    this.closed = true;
    this.onClose();
  }
}

export interface VideoHost {
  open(path: string, receive: (event: VideoEventJson) => void): Playback;
}

const hosts = new WeakMap<object, VideoHost>();

export function registerVideoHost(root: object, host: VideoHost): void {
  hosts.set(root, host);
}

export function videoHostOf(root: object): VideoHost | undefined {
  return hosts.get(root);
}
