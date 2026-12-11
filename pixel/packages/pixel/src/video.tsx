import {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ForwardedRef, RefObject } from "react";

import { useRect } from "./layout";
import { Box, type NodeHandle } from "./react/components";
import type { BoxProps } from "./react/reconciler-config";
import type { VideoInfo, VideoState } from "./react/video-files";
import { videoHostOf } from "./react/video-host";
import type { Playback, VideoEventJson, VideoStats } from "./react/video-host";
import { RootContext } from "./registry";

export type VideoFit = "contain" | "cover" | "fill";

export interface VideoRange {
  startMs: number;
  endMs: number;
}

export interface SeekOptions {
  exact?: boolean;
}

export interface VideoProps extends Omit<BoxProps, "surface" | "children"> {
  src: string;
  fit?: VideoFit;
  muted?: boolean;
  loop?: boolean;
  rate?: number;
  volume?: number;
  range?: VideoRange | null;
  onReady?: (info: VideoInfo) => void;
  onTime?: (ms: number) => void;
  onState?: (state: VideoState) => void;
}

export interface VideoHandle {
  readonly timeMs: number;
  readonly state: VideoState;
  readonly info: VideoInfo | null;
  readonly playing: boolean;
  play(): void;
  pause(): void;
  toggle(): void;
  seek(ms: number, options?: SeekOptions): void;
  step(frames: number): void;
  currentTimeMs(): number;
  stats(): Promise<VideoStats>;
}

type Callbacks = Pick<VideoProps, "onReady" | "onTime" | "onState" | "rate" | "range">;

class Controller implements VideoHandle {
  timeMs = 0;
  state: VideoState = "loading";
  info: VideoInfo | null = null;
  callbacks: Callbacks = {};
  private playback: Playback | null = null;
  private timeAt = 0;
  private readonly listeners = new Set<() => void>();
  private statsRequests: ((stats: VideoStats) => void)[] = [];

  get playing(): boolean {
    return this.state === "playing" || this.state === "buffering";
  }

  attach(playback: Playback | null): void {
    this.playback = playback;
    this.timeMs = 0;
    this.state = "loading";
    this.info = null;
    this.statsRequests = [];
    this.changed();
  }

  receive(event: VideoEventJson): void {
    switch (event.kind) {
      case "ready":
        this.info = event.info!;
        this.callbacks.onReady?.(this.info);
        break;
      case "state":
        this.state = event.state!;
        this.timeAt = performance.now();
        this.callbacks.onState?.(this.state);
        break;
      case "time":
        this.timeMs = event.ms!;
        this.timeAt = performance.now();
        this.callbacks.onTime?.(this.timeMs);
        break;
      case "stats":
        this.statsRequests.shift()?.(event.stats!);
        return;
    }
    this.changed();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  play(): void {
    this.playback?.send({ op: "play" });
  }

  pause(): void {
    this.playback?.send({ op: "pause" });
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(ms: number, options: SeekOptions = {}): void {
    if (!this.playback) return;
    const range = this.callbacks.range;
    const end = Math.min(range?.endMs ?? Infinity, this.info?.durationMs ?? Infinity);
    this.timeMs = Math.min(Math.max(ms, range?.startMs ?? 0, 0), end);
    this.timeAt = performance.now();
    this.playback.send({ op: "seek", ms: this.timeMs, exact: options.exact ?? false });
    this.callbacks.onTime?.(this.timeMs);
    this.changed();
  }

  step(frames: number): void {
    this.playback?.send({ op: "step", frames: Math.trunc(frames) });
  }

  currentTimeMs(): number {
    if (this.state !== "playing") return this.timeMs;
    const estimate = this.timeMs + (performance.now() - this.timeAt) * (this.callbacks.rate ?? 1);
    return Math.min(estimate, this.callbacks.range?.endMs ?? this.info?.durationMs ?? estimate);
  }

  stats(): Promise<VideoStats> {
    const playback = this.playback;
    if (!playback) return Promise.reject(new Error("the video is not open"));
    return new Promise((resolve) => {
      this.statsRequests.push(resolve);
      playback.send({ op: "stats" });
    });
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

const refWatchers = new WeakMap<object, Set<() => void>>();

function announce(ref: ForwardedRef<VideoHandle>): void {
  if (!ref || typeof ref === "function") return;
  for (const watcher of refWatchers.get(ref) ?? []) watcher();
}

function watchRef(ref: object, watcher: () => void): () => void {
  let watchers = refWatchers.get(ref);
  if (!watchers) refWatchers.set(ref, (watchers = new Set()));
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}


export const Video = forwardRef<VideoHandle, VideoProps>(function Video(
  { src, fit = "contain", muted = false, loop = false, rate = 1, volume = 1, range = null, onReady, onTime, onState, style, ...props },
  ref,
) {
  const registry = useContext(RootContext);
  // fixme: placeholder copy
  if (!registry) throw new Error("<Video> has to be rendered under a root from createRoot()");
  // wat
  const host = videoHostOf(registry.root);
  // fixme: placeholder copy
  if (!host) throw new Error("this root can't play video");
  const [controller] = useState(() => new Controller());
  controller.callbacks = { onReady, onTime, onState, rate, range };
  const [playback, setPlayback] = useState<Playback | null>(null);
  const outer = useRef<NodeHandle>(null);
  const rect = useRect(outer, { beforePaint: true });
  const info = useSyncExternalStore(
    (changed) => controller.subscribe(changed),
    () => controller.info,
  );

  useImperativeHandle(ref, () => controller, [controller]);
  useLayoutEffect(() => {
    announce(ref);
    return () => queueMicrotask(() => announce(ref));
  }, [ref, controller]);

  useEffect(() => {
    const opened = host.open(src, (event) => controller.receive(event));
    controller.attach(opened);
    setPlayback(opened);
    return () => {
      opened.close();
      controller.attach(null);
      setPlayback(null);
    };
  }, [host, src, controller]);

  useEffect(() => playback?.send({ op: "muted", muted }), [playback, muted]);
  useEffect(() => playback?.send({ op: "loop", on: loop }), [playback, loop]);
  useEffect(() => playback?.send({ op: "rate", rate }), [playback, rate]);
  useEffect(() => playback?.send({ op: "volume", volume: Math.min(Math.max(volume, 0), 1) }), [playback, volume]);
  useEffect(
    () => playback?.send({ op: "range", start: range?.startMs ?? null, end: range?.endMs ?? null }),
    [playback, range?.startMs, range?.endMs],
  );

  const size = rect && info ? fitted(info, rect.width, rect.height, fit) : null;
  return (
    <Box ref={outer} {...props} style={{ overflow: "hidden", alignItems: "center", justifyContent: "center", ...style }}>
      {playback && size ? (
        <Box surface={playback.surface} style={{ width: size.width, height: size.height, flexShrink: 0 }} />
      ) : null}
    </Box>
  );
});

function fitted(info: VideoInfo, width: number, height: number, fit: VideoFit) {
  if (fit === "fill" || info.width === 0 || info.height === 0) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scales = [width / info.width, height / info.height];
  const scale = fit === "cover" ? Math.max(...scales) : Math.min(...scales);
  return {
    width: Math.max(1, Math.round(info.width * scale)),
    height: Math.max(1, Math.round(info.height * scale)),
  };
}

function useFromRef<T>(ref: RefObject<VideoHandle | null>, read: (handle: Controller | null) => T): T {
  const subscribe = useCallback(
    (changed: () => void) => {
      let current: Controller | null = null;
      let unsubscribe = () => {};
      const follow = () => {
        const next = ref.current instanceof Controller ? ref.current : null;
        if (next !== current) {
          unsubscribe();
          current = next;
          unsubscribe = next ? next.subscribe(changed) : () => {};
        }
        changed();
      };
      follow();
      const stopWatching = watchRef(ref, follow);
      return () => {
        stopWatching();
        unsubscribe();
      };
    },
    [ref],
  );
  return useSyncExternalStore(subscribe, () => read(ref.current instanceof Controller ? ref.current : null));
}


export function useVideoTime(ref: RefObject<VideoHandle | null>): number {
  return useFromRef(ref, (handle) => handle?.timeMs ?? 0);
}

export function useVideoState(ref: RefObject<VideoHandle | null>): VideoState {
  return useFromRef(ref, (handle) => handle?.state ?? "loading");
}

export function useVideoInfo(ref: RefObject<VideoHandle | null>): VideoInfo | null {
  return useFromRef(ref, (handle) => handle?.info ?? null);
}
