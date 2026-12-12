import fs from "node:fs";
import fsp from "node:fs/promises";
import { useContext, useEffect, useState } from "react";

import { RootContext } from "../registry";
import type { Surface } from "./surface";
import { videoInfo } from "./video-files";
import { videoHostOf, type Playback } from "./video-host";

async function isAnimatedGif(file: string): Promise<boolean> {
  try {
    const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) return false;
      const { bytesRead, buffer } = await handle.read(Buffer.alloc(6), 0, 6, 0);
      if (bytesRead < 6 || !/^GIF8[79]a$/.test(buffer.toString("latin1"))) return false;
    } finally {
      await handle.close();
    }
    const info = await videoInfo(file);
    return Math.round((info.durationMs * info.frameRate) / 1000) > 1;
  } catch {
    return false;
  }
}

export function useGifFrames(src: string): Surface | undefined {
  const root = useContext(RootContext)?.root;
  const host = root && videoHostOf(root);
  const [frames, setFrames] = useState<Surface>();
  useEffect(() => {
    if (!host || root.info.renderer === "cells") return;
    let closed = false;
    let playback: Playback | undefined;
    void isAnimatedGif(src).then((animated) => {
      if (closed || !animated) return;
      const opened = host.open(src, (event) => {
        if (event.kind !== "ready") return;
        opened.send({ op: "muted", muted: true });
        opened.send({ op: "loop", on: true });
        opened.send({ op: "play" });
      });
      playback = opened;
      setFrames(opened.surface);
    });
    return () => {
      closed = true;
      playback?.close();
      setFrames(undefined);
    };
  }, [host, root, src]);
  return frames;
}
