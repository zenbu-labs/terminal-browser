export const COPY = {
  title: (file: string) => `${file} — video player`,
  usage: "usage: pixel examples/video-player -- <video file> [--muted]",
  loading: "Opening video…",
  failed: (error: string) => `Couldn't play this video: ${error}`,
  play: "Play",
  pause: "Pause",
  mute: "Mute",
  unmute: "Unmute",
  loop: "Loop",
  rate: (rate: number) => `${rate}×`,
  trim: (start: string, end: string) => `trim ${start}–${end}`,
  hints: "space play · ←/→ frame · [ ] trim start/end · \\ clear trim · m mute · l loop · q quit",
};
