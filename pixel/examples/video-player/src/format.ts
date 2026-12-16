export function clock(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const minutes = Math.floor(total / 60);
  const seconds = Math.floor(total % 60);
  const tenths = Math.floor((total * 10) % 10);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

export function frameOf(ms: number, frameRate: number): number {
  return Math.floor((ms * frameRate) / 1000 + 1e-6);
}
