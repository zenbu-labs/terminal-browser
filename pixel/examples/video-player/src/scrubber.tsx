import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { Box, Image, useRect, useVideoTime, videoInfo, videoStill } from "@zenbu-labs/pixel";
import type { NodeHandle, Theme, VideoHandle, VideoInfo, VideoRange } from "@zenbu-labs/pixel";

const MAX_TILES = 24;

function useFilmstrip(src: string, info: VideoInfo | null, barWidth: number, tileHeight: number): string[] {
  const [tiles, setTiles] = useState<string[]>([]);
  const aspect = info && info.height > 0 ? info.width / info.height : 16 / 9;
  const count = Math.min(MAX_TILES, Math.max(1, Math.ceil(barWidth / (tileHeight * aspect))));

  useEffect(() => {
    if (!info || barWidth <= 0) return;
    let cancelled = false;
    setTiles([]);
    const tileWidth = barWidth / count;
    const times = Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * info.durationMs);
    (async () => {
      for (const [i, ms] of times.entries()) {
        const still = await videoStill(src, ms, { width: tileWidth * 2, height: tileHeight * 2, exact: false }).catch(() => null);
        if (cancelled) return;
        if (still) setTiles((current) => Object.assign([...current], { [i]: still.path }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [src, info, barWidth, tileHeight, count]);

  return Array.from({ length: count }, (_, i) => tiles[i] ?? "");
}

export function Scrubber({
  video,
  src,
  range,
  rem,
  theme,
}: {
  video: RefObject<VideoHandle | null>;
  src: string;
  range: VideoRange | null;
  rem: number;
  theme: Theme;
}) {
  const bar = useRef<NodeHandle>(null);
  const rect = useRect(bar);
  const [info, setInfo] = useState<VideoInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    videoInfo(src).then((read) => !cancelled && setInfo(read), () => {});
    return () => {
      cancelled = true;
    };
  }, [src]);
  const time = useVideoTime(video);
  const dragging = useRef(false);
  const resume = useRef(false);
  const [held, setHeld] = useState<number | null>(null);
  const tileHeight = Math.round(rem * 3);
  const width = rect?.width ?? 0;
  const tiles = useFilmstrip(src, info, width, tileHeight);
  const duration = info?.durationMs ?? 0;
  const at = (x: number) => (duration * Math.min(Math.max(x, 0), width)) / Math.max(width, 1);
  const shown = held ?? time;
  const progress = duration > 0 ? Math.min(shown / duration, 1) : 0;
  const frameMs = info && info.frameRate > 0 ? 1000 / info.frameRate : 40;
  useEffect(() => {
    if (held === null || dragging.current) return;
    const settle = () => {
      setHeld(null);
      if (resume.current) video.current?.play();
      resume.current = false;
    };
    if (Math.abs(time - held) <= frameMs) return settle();
    const timeout = setTimeout(settle, 1000);
    return () => clearTimeout(timeout);
  }, [time, held, frameMs]);

  return (
    <Box
      ref={bar}
      style={{
        height: tileHeight,
        background: theme.field,
        overflow: "hidden",
        pointerShape: "pointer",
        flexShrink: 0,
      }}
      onDrag={(event) => {
        const ms = at(event.x - (rect?.x ?? 0));
        setHeld(ms);
        if (event.phase === "start") {
          dragging.current = true;
          resume.current = video.current?.playing ?? false;
          video.current?.pause();
        } else if (event.phase === "move") {
          video.current?.seek(ms);
        } else {
          dragging.current = false;
          video.current?.seek(ms, { exact: true });
        }
      }}
    >
      {tiles.map((src, i) =>
        src ? (
          <Image key={i} src={src} style={{ flexGrow: 1, flexBasis: 0, height: tileHeight }} />
        ) : (
          <Box key={i} style={{ flexGrow: 1, flexBasis: 0, height: tileHeight }} />
        ),
      )}
      {range && duration > 0 && (
        <Box
          style={{
            position: "absolute",
            inset: { left: 0, top: 0 },
            width: (range.startMs / duration) * width,
            height: tileHeight,
            background: [0, 0, 0, 170],
          }}
        />
      )}
      {range && duration > 0 && (
        <Box
          style={{
            position: "absolute",
            inset: { left: (range.endMs / duration) * width, top: 0 },
            width: (1 - range.endMs / duration) * width,
            height: tileHeight,
            background: [0, 0, 0, 170],
          }}
        />
      )}
      {range && duration > 0 && (
        <Box
          style={{
            position: "absolute",
            inset: { left: (range.startMs / duration) * width, top: 0 },
            width: ((range.endMs - range.startMs) / duration) * width,
            height: tileHeight,
            border: { width: 3, color: theme.yellow },
          }}
        />
      )}
      <Box
        style={{
          position: "absolute",
          inset: { left: 0, top: 0 },
          width: progress * width,
          height: tileHeight,
          background: [0, 0, 0, 90],
        }}
      />
      <Box
        style={{
          position: "absolute",
          inset: { left: Math.max(0, progress * width - 1), top: 0 },
          width: 3,
          height: tileHeight,
          background: theme.accent,
        }}
      />
    </Box>
  );
}
