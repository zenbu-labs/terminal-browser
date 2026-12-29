import fs from "node:fs";
import path from "node:path";
import { test } from "testingterm";
import { BENCHES } from "./benches.mjs";
import { frameStats, programUsage, watch } from "./lib/measure.mjs";

const HERE = import.meta.dirname;
const TARGET = path.resolve(process.env.BENCH_TARGET ?? path.join(HERE, "../.."));
const BIN = path.join(TARGET, "pixel/packages/pixel/dist/bin.js");
const PIXEL = path.join(TARGET, "pixel/packages/pixel/dist/index.js");
const OUT = path.resolve(process.env.BENCH_OUT_DIR ?? path.join(HERE, "out/run"));
const CASES = (process.env.BENCH_CASES ?? "shm/patched,inline/full").split(",").map((each) => each.split("/"));
const ONLY = process.env.BENCH_ONLY?.split(",");
const WARMUP_MS = 2_000;
const HOST = /^(GHOSTTY_|TERMINAL_|TMUX|KITTY_|ITERM_|WEZTERM_|PIXEL_|BENCH_)/;

const inherited = Object.fromEntries(Object.keys(process.env).filter((key) => HOST.test(key)).map((key) => [key, undefined]));

for (const bench of BENCHES.filter((each) => !ONLY || ONLY.includes(each.name))) {
  if (bench.needs && !fs.existsSync(bench.needs)) continue;
  for (const [transport, presenter] of CASES) {
    const id = `${bench.name}-${transport}-${presenter}`;
    test(id, async ({ launch }) => {
      fs.mkdirSync(OUT, { recursive: true });
      const appOut = path.join(OUT, `${id}.app.json`);
      fs.rmSync(appOut, { force: true });
      const term = launch(["node", BIN, path.join(HERE, "apps", bench.app)], {
        cols: 120,
        rows: 36,
        isolate: true,
        timeout: 90_000,
        env: { ...inherited, ...bench.env, BENCH_OUT: appOut, BENCH_PIXEL: PIXEL, TERMINAL_BROWSER_FRAMES: transport, TERMINAL_BROWSER_PRESENT: presenter },
      });
      await term.waitForTitle("bench:ready", { timeout: 90_000 });
      const state = await bench.prepare?.(term);
      await new Promise((resolve) => setTimeout(resolve, WARMUP_MS));
      if (process.env.BENCH_SHOTS) await term.screenshot({ path: path.join(OUT, `${id}-before.png`) });
      await term.press("f9");
      await term.waitForTitle("bench:profiling", { timeout: 15_000 });
      const { pid } = await term.info();
      const trace = path.join(OUT, `${id}.trace.json`);
      await term.startProfile({ path: trace });
      const stop = watch(pid);
      const inputs = [];
      const start = Date.now();
      try {
        await bench.run(term, () => inputs.push(Date.now()), state);
      } catch (error) {
        stop();
        throw error;
      }
      const end = Date.now();
      const terminal = stop();
      await term.stopProfile();
      if (inputs.length) await term.waitForStable(300, { timeout: 3_000 }).catch(() => {});
      if (process.env.BENCH_SHOTS) await term.screenshot({ path: path.join(OUT, `${id}-after.png`) });
      await term.press("f10");
      await term.waitForTitle("bench:done", { timeout: 60_000 });
      const app = JSON.parse(fs.readFileSync(appOut, "utf8"));
      const window = { start, end };
      const frames = frameStats(app.profile, window, inputs);
      fs.copyFileSync(app.profile, path.join(OUT, `${id}.pixel.json`));
      fs.writeFileSync(
        path.join(OUT, `${id}.json`),
        JSON.stringify({ bench: bench.name, kind: bench.kind, source: bench.source ?? null, web: Boolean(bench.web), transport, presenter, window, inputs: inputs.map((at) => at - start), program: programUsage(trace), terminal, frames, app: { sources: app.sources, elapsedMs: app.elapsedMs, sourceFps: app.sourceFps, runtime: app.runtime } }, null, 2),
      );
      await term.press("ctrl+c");
    }, { timeout: 240_000 });
  }
}
