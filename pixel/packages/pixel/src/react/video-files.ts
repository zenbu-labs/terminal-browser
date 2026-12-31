import { requireBinding } from "./binding";

export interface VideoInfo {
  durationMs: number;
  width: number;
  height: number;
  frameRate: number;
  hasAudio: boolean;
  rotation?: number;
}

export type VideoState = "loading" | "paused" | "playing" | "buffering" | "ended" | { error: string };

export interface VideoStill {
  path: string;
  width: number;
  height: number;
}

export interface StillOptions {
  width: number;
  height: number;
  exact?: boolean;
}


export function videoInfo(path: string): Promise<VideoInfo> {
  const info = requireBinding().videoInfo;
  if (!info) return Promise.reject(new Error("this engine can't read video files"));
  return info(path).then((json) => JSON.parse(json) as VideoInfo);
}

export function videoFrameTimes(path: string): Promise<number[]> {
  const times = requireBinding().videoFrameTimes;
  if (!times) return Promise.reject(new Error("this engine can't read video files"));
  return times(path).then((json) => JSON.parse(json) as number[]);
}

export function videoStill(path: string, ms: number, options: StillOptions): Promise<VideoStill> {
  const still = requireBinding().videoStill;
  if (!still) return Promise.reject(new Error("this engine can't decode video stills"));
  const width = Math.max(1, Math.round(options.width));
  const height = Math.max(1, Math.round(options.height));
  return still(path, Math.max(ms, 0), width, height, options.exact ?? true).then(
    (json) => JSON.parse(json) as VideoStill,
  );
}

export function videoStills(path: string, times: number[], size: Pick<StillOptions, "width" | "height">): Promise<VideoStill[]> {
  const stills = requireBinding().videoStills;
  if (!stills) return Promise.reject(new Error("this engine can't decode video stills"));
  const width = Math.max(1, Math.round(size.width));
  const height = Math.max(1, Math.round(size.height));
  return stills(path, times.map((ms) => Math.max(ms, 0)), width, height).then((json) => JSON.parse(json) as VideoStill[]);
}
