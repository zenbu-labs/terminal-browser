import fs from "node:fs";
import path from "node:path";
import { createRef, useSyncExternalStore } from "react";

import {
  Box,
  Text,
  Video,
  createRoot,
  makeTheme,
  useTerminalColors,
  useVideoInfo,
  useVideoState,
  useVideoTime,
} from "@zenbu-labs/pixel";
import type { Color, EngineKeyEvent, Theme, VideoHandle, VideoRange } from "@zenbu-labs/pixel";

import { COPY } from "./copy";
import { clock, frameOf } from "./format";
import { Scrubber } from "./scrubber";

const RATES = [0.5, 1, 1.5, 2];

const args = process.argv.slice(2);
const startMuted = args.includes("--muted");
const file = args.find((arg) => !arg.startsWith("--"));
if (!file) {
  process.stderr.write(`${COPY.usage}\n`);
  process.exit(2);
}

const resizeListeners = new Set<() => void>();
const root = createRoot({
  name: "video-player",
  onKey: (event) => handleKey(event),
  onResize() {
    for (const listener of resizeListeners) listener();
  },
});
root.setTitle(COPY.title(path.basename(file)));

const video = createRef<VideoHandle>();
const source = path.resolve(file);

const settings = { muted: startMuted, loop: false, rate: 1, range: null as VideoRange | null };
let version = 0;
const versionListeners = new Set<() => void>();
function update(change: Partial<typeof settings>) {
  Object.assign(settings, change);
  version++;
  for (const listener of versionListeners) listener();
}
function useSettings(): typeof settings {
  useSyncExternalStore(
    (changed) => {
      versionListeners.add(changed);
      return () => versionListeners.delete(changed);
    },
    () => version,
  );
  return settings;
}

const statsFile = process.env.VIDEO_PLAYER_STATS;
if (statsFile) {
  let last = { at: performance.now(), shown: 0, presented: root.framesPresented() };
  setInterval(async () => {
    const handle = video.current;
    if (!handle) return;
    const stats = await handle.stats().catch(() => null);
    if (!stats) return;
    const now = { at: performance.now(), shown: stats.framesShown, presented: root.framesPresented() };
    const seconds = (now.at - last.at) / 1000;
    const line = {
      timeMs: handle.timeMs,
      state: handle.state,
      rate: settings.rate,
      range: settings.range,
      videoFps: (now.shown - last.shown) / seconds,
      engineFps: (now.presented - last.presented) / seconds,
      ...stats,
    };
    fs.appendFileSync(statsFile, `${JSON.stringify(line)}\n`);
    last = now;
  }, 1000);
}

function trimAt(edge: "start" | "end") {
  const handle = video.current;
  if (!handle?.info) return;
  const now = handle.timeMs;
  const range = settings.range ?? { startMs: 0, endMs: handle.info.durationMs };
  const next = edge === "start" ? { startMs: now, endMs: range.endMs } : { startMs: range.startMs, endMs: now };
  if (next.endMs - next.startMs < 100) return;
  update({ range: next });
}

function handleKey(event: EngineKeyEvent): boolean | void {
  if (event.kind === "release") return;
  const key = event.text ?? event.key;
  const handle = video.current;
  if ((event.mods.ctrl && event.key === "c") || key === "q") {
    root.stop();
    return true;
  }
  if (!handle) return;
  if (key === " " || event.key === "space") handle.toggle();
  else if (event.key === "left" || key === ",") handle.step(-1);
  else if (event.key === "right" || key === ".") handle.step(1);
  else if (key === "m") update({ muted: !settings.muted });
  else if (key === "l") update({ loop: !settings.loop });
  else if (key === "[") trimAt("start");
  else if (key === "]") trimAt("end");
  else if (key === "\\") update({ range: null });
  else return;
  return true;
}

function useRem(): number {
  return useSyncExternalStore(
    (changed) => {
      resizeListeners.add(changed);
      return () => resizeListeners.delete(changed);
    },
    () => root.info.basePx,
  );
}

function Toggle({
  label,
  on,
  rem,
  theme,
  onClick,
}: {
  label: string;
  on: boolean;
  rem: number;
  theme: Theme;
  onClick(): void;
}) {
  return (
    <Box
      style={{
        height: rem * 1.8,
        padding: { left: rem * 0.7, right: rem * 0.7 },
        alignItems: "center",
        background: on ? theme.accent : theme.field,
        hoverBackground: on ? theme.accent : theme.hover,
        pointerShape: "pointer",
        flexShrink: 0,
      }}
      onClick={onClick}
    >
      <Text style={{ fontSize: rem * 0.8, color: on ? theme.bg : theme.fg, selectable: false }}>{label}</Text>
    </Box>
  );
}

function Label({ children, rem, color }: { children: string; rem: number; color: Color }) {
  return <Text style={{ fontSize: rem * 0.8, color, selectable: false, wrap: false, flexShrink: 0 }}>{children}</Text>;
}

function Controls({ rem, theme }: { rem: number; theme: Theme }) {
  const { muted, loop, rate, range } = useSettings();
  const state = useVideoState(video);
  const info = useVideoInfo(video);
  const time = useVideoTime(video);
  const playing = state === "playing" || state === "buffering";
  const frame = info ? Math.min(frameOf(time, info.frameRate), Math.max(0, Math.ceil(frameOf(info.durationMs, info.frameRate)) - 1)) : 0;

  return (
    <Box style={{ flexDirection: "column", gap: rem * 0.6, padding: rem * 0.8, flexShrink: 0, background: theme.bg }}>
      <Scrubber video={video} src={source} range={range} rem={rem} theme={theme} />
      <Box style={{ gap: rem * 0.5, alignItems: "center" }}>
        <Toggle label={playing ? COPY.pause : COPY.play} on={playing} rem={rem} theme={theme} onClick={() => video.current?.toggle()} />
        <Label rem={rem} color={theme.fg}>{`${clock(time)} / ${clock(info?.durationMs ?? 0)}`}</Label>
        <Label rem={rem} color={theme.muted}>{`#${frame}`}</Label>
        {range && <Label rem={rem} color={theme.yellow}>{COPY.trim(clock(range.startMs), clock(range.endMs))}</Label>}
        <Box style={{ flexGrow: 1 }} />
        {RATES.map((option) => (
          <Toggle key={option} label={COPY.rate(option)} on={rate === option} rem={rem} theme={theme} onClick={() => update({ rate: option })} />
        ))}
        <Toggle label={muted ? COPY.unmute : COPY.mute} on={muted} rem={rem} theme={theme} onClick={() => update({ muted: !muted })} />
        <Toggle label={COPY.loop} on={loop} rem={rem} theme={theme} onClick={() => update({ loop: !loop })} />
      </Box>
      <Label rem={rem} color={theme.muted}>{COPY.hints}</Label>
    </Box>
  );
}

function Player() {
  const { muted, loop, rate, range } = useSettings();
  const rem = useRem();
  const theme = makeTheme(useTerminalColors());
  const state = useVideoState(video);
  const message = typeof state === "object" ? COPY.failed(state.error) : state === "loading" ? COPY.loading : null;
  return (
    <Box style={{ flexDirection: "column", width: "100%", height: "100%", background: theme.bg }}>
      <Box style={{ flexGrow: 1, flexBasis: 0, background: [0, 0, 0, 255] }}>
        <Video
          ref={video}
          src={source}
          fit="contain"
          muted={muted}
          loop={loop}
          rate={rate}
          range={range}
          scrubbable
          onReady={() => video.current?.play()}
          onClick={() => video.current?.toggle()}
          style={{ width: "100%", height: "100%" }}
        />
        {message && (
          <Box style={{ position: "absolute", inset: { top: 0, left: 0 }, width: "100%", height: "100%", alignItems: "center", justifyContent: "center" }}>
            <Text style={{ fontSize: rem, color: typeof state === "object" ? theme.red : theme.muted }}>{message}</Text>
          </Box>
        )}
      </Box>
      <Controls rem={rem} theme={theme} />
    </Box>
  );
}

root.render(<Player />);
