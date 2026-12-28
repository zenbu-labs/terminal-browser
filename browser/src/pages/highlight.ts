import path from "node:path";
import { Worker } from "node:worker_threads";

import type { HighlightReply, HighlightRequest } from "./highlight-worker";
import { escape } from "./style";

const MAX_SOURCE_LENGTH = 1024 * 1024;

const waiting = new Map<number, (html: string | null) => void>();
let worker: Worker | null = null;
let sequence = 0;

function start(): Worker {
  const started = new Worker(path.join(__dirname, "highlight-worker.js"));
  const stopped = () => {
    if (worker !== started) return;
    worker = null;
    for (const finish of waiting.values()) finish(null);
    waiting.clear();
  };
  started.on("message", ({ id, html }: HighlightReply) => {
    waiting.get(id)?.(html);
    waiting.delete(id);
    if (waiting.size === 0) started.unref();
  });
  started.on("error", stopped);
  started.on("exit", stopped);
  return started;
}

export async function highlight(source: string, language: string): Promise<string> {
  const code = source.replace(/\r\n?/g, "\n");
  if (code.length > MAX_SOURCE_LENGTH) return escape(code);
  const html = await new Promise<string | null>((resolve) => {
    const id = ++sequence;
    worker ??= start();
    waiting.set(id, resolve);
    worker.ref();
    worker.postMessage({ id, source: code, language } satisfies HighlightRequest);
  });
  return html ?? escape(code);
}
