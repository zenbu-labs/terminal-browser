import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { BENCHES, VIDEO, VIDEO_FPS } from "./benches.mjs";
import { BUCKET_MS } from "./lib/measure.mjs";

const HERE = import.meta.dirname;
const REPO = path.resolve(HERE, "../..");

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    head: { type: "string", default: REPO },
    reps: { type: "string", default: "3" },
    out: { type: "string", default: path.join(HERE, "out") },
    cases: { type: "string", default: "shm/patched,inline/full" },
    only: { type: "string" },
    machine: { type: "string" },
    "report-only": { type: "boolean", default: false },
    combine: { type: "string", multiple: true },
    calibration: { type: "string" },
    "write-calibration": { type: "string" },
  },
});

const OUT = path.resolve(values.out);
const OWNED = ["base", "head", "testingterm", "run.json", "report.md", "digest.json", "results.json"];

const seconds = (cell) => (cell.window.end - cell.window.start) / 1000;
const appSeconds = (cell) => (cell.app.elapsedMs ?? 0) / 1000;
const perFrame = (percent, cell) => (typeof percent !== "number" || !cell.frames.frames ? null : ((percent / 100) * seconds(cell) * 1000) / cell.frames.frames);
const sourceFps = (cell) => {
  if (cell.source === "fixed") return cell.app.sourceFps;
  if (!cell.source || !appSeconds(cell)) return null;
  return (cell.app.sources?.[cell.source] ?? 0) / appSeconds(cell);
};
const paintFps = (cell) => (cell.web && appSeconds(cell) ? (cell.app.sources?.paints ?? 0) / appSeconds(cell) : null);

// fixme: placeholder copy
const METRICS = [
  { key: "fpsMedian", label: "fps", unit: "", better: "higher", relative: 0.1, absolute: 3, read: (cell) => cell.frames.fpsMedian },
  { key: "fpsWorst", label: "worst 1s fps", unit: "", better: "higher", relative: 0.15, absolute: 5, read: (cell) => cell.frames.fpsWorst },
  { key: "sourceFps", label: "source fps", unit: "", better: "higher", relative: 0.1, absolute: 3, read: sourceFps },
  { key: "paintFps", label: "frames handed to pixel per second", unit: "", better: "higher", relative: 0.1, absolute: 3, read: paintFps },
  { key: "slowFrames", label: "slow frames", unit: "%", better: "lower", relative: 0.5, absolute: 3, read: (cell) => cell.frames.slowFrames * 100 },
  { key: "latencyP50", label: "p50 input latency", unit: "ms", better: "lower", relative: 0.2, absolute: 3, read: (cell) => cell.frames.latencyP50 },
  { key: "latencyP95", label: "p95 input latency", unit: "ms", better: "lower", relative: 0.2, absolute: 5, read: (cell) => cell.frames.latencyP95 },
  { key: "unanswered", label: "inputs without a frame", unit: "", better: "lower", relative: 0, absolute: 0.5, read: (cell) => cell.frames.unanswered },
  { key: "longestGap", label: "longest gap between frames", unit: "ms", better: "lower", flag: false, relative: 0.3, absolute: 20, read: (cell) => cell.frames.longestGapMs },
  { key: "programCpuPerFrame", label: "program cpu per frame", unit: "ms", better: "lower", relative: 0.15, absolute: 0.5, read: (cell) => perFrame(cell.program.cpu_percent, cell) },
  { key: "terminalCpuPerFrame", label: "terminal cpu per frame", unit: "ms", better: "lower", relative: 0.15, absolute: 0.5, read: (cell) => perFrame(cell.terminal.cpuPercent, cell) },
  { key: "programGrowth", label: "program memory growth", unit: "MB", better: "lower", relative: 0.5, absolute: 50, read: (cell) => cell.program.rss_growth_mb },
  { key: "terminalGrowth", label: "terminal memory growth", unit: "MB", better: "lower", relative: 0.5, absolute: 30, read: (cell) => cell.terminal.rssGrowthMb },
  { key: "programCpu", label: "program cpu", unit: "%", better: "lower", relative: 0.15, absolute: 2, read: (cell) => cell.program.cpu_percent },
  { key: "terminalCpu", label: "terminal cpu", unit: "%", better: "lower", relative: 0.15, absolute: 2, read: (cell) => cell.terminal.cpuPercent },
  { key: "wakeups", label: "program wakeups", unit: "/s", better: "lower", relative: 0.2, absolute: 50, read: (cell) => cell.program.interrupt_wakeups_per_s },
  { key: "energy", label: "program energy", unit: "mW", better: "lower", relative: 0.3, absolute: 20, read: (cell) => cell.program.energy_mw },
  { key: "programRss", label: "program peak memory", unit: "MB", better: "lower", relative: 0.1, absolute: 20, read: (cell) => cell.program.max_rss_mb },
  { key: "terminalRss", label: "terminal peak memory", unit: "MB", better: "lower", relative: 0.1, absolute: 10, read: (cell) => cell.terminal.rssMaxMb },
  { key: "frameBuild", label: "p95 frame build", unit: "ms", better: "lower", relative: 0.15, absolute: 1, read: (cell) => cell.frames.frameBuildP95Ms },
  { key: "engineCpu", label: "engine cpu", unit: "ms", better: "lower", relative: 0.15, absolute: 50, read: (cell) => cell.frames.engineCpuMs },
  { key: "bytesPerSecond", label: "bytes per second", unit: "B/s", better: "lower", relative: 0.2, absolute: 10_000, read: (cell) => cell.frames.bytesPerSecond },
  { key: "bytesPerFrame", label: "bytes per frame", unit: "B", better: "lower", relative: 0.2, absolute: 64, read: (cell) => cell.frames.bytesPerFrame },
  { key: "pixelsPerFrame", label: "pixels per frame", unit: "px", better: "lower", relative: 0.2, absolute: 1000, read: (cell) => cell.frames.pixelsPerFrame },
];
const metric = (key) => METRICS.find((each) => each.key === key);

const TICK_MS = 10;
const RESOLUTION = {
  fpsMedian: (cell) => 1 / seconds(cell),
  fpsWorst: () => 1,
  programCpu: (cell) => (TICK_MS / 1000 / seconds(cell)) * 100,
  terminalCpu: (cell) => (TICK_MS / 1000 / seconds(cell)) * 100,
  programCpuPerFrame: (cell) => (cell.frames.frames ? TICK_MS / cell.frames.frames : 0),
  terminalCpuPerFrame: (cell) => (cell.frames.frames ? TICK_MS / cell.frames.frames : 0),
  latencyP50: () => 1,
  latencyP95: () => 1,
  unanswered: () => 1,
};
const resolution = (each, cells) => (RESOLUTION[each.key] && cells?.length ? Math.max(...cells.map((cell) => RESOLUTION[each.key](cell))) : 0);

const CALIBRATIONS = 14;
const CALIBRATED = 5;

function bands() {
  if (!values.calibration || !fs.existsSync(values.calibration)) return null;
  const files = fs.readdirSync(values.calibration).filter((file) => file.endsWith(".json")).sort().slice(-CALIBRATIONS);
  if (files.length < CALIBRATED) return null;
  const samples = new Map();
  for (const file of files) {
    const { cases } = JSON.parse(fs.readFileSync(path.join(values.calibration, file), "utf8"));
    for (const [id, metrics] of Object.entries(cases)) {
      for (const [key, value] of Object.entries(metrics)) {
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        const name = `${id}#${key}`;
        samples.set(name, [...(samples.get(name) ?? []), value]);
      }
    }
  }
  const result = new Map();
  for (const [name, list] of samples) {
    if (list.length < CALIBRATED) continue;
    const sorted = [...list].sort((a, b) => a - b);
    result.set(name, sorted[Math.min(sorted.length - 1, Math.ceil(0.99 * sorted.length) - 1)]);
  }
  return result;
}

const BANDS = bands();
const band = (id, each) => BANDS?.get(`${id}#${each.key}`);

// fixme: placeholder copy
const COST = [
  { label: "cpu per frame<br>program / terminal", keys: ["programCpuPerFrame", "terminalCpuPerFrame"] },
  { label: "memory growth<br>program / terminal", keys: ["programGrowth", "terminalGrowth"] },
];

function columns(kind, source, web) {
  // fixme: placeholder copy
  const delivery = web ? { label: "fps<br>page → pixel → terminal", keys: ["sourceFps", "paintFps", "fpsMedian"] } : source ? { label: "fps<br>source → terminal", keys: ["sourceFps", "fpsMedian"] } : null;
  // fixme: placeholder copy
  if (kind === "idle") return [{ label: "cpu<br>program / terminal", keys: ["programCpu", "terminalCpu"] }, { label: "program wakeups", keys: ["wakeups"] }, { label: "program energy", keys: ["energy"] }, COST[1]];
  // fixme: placeholder copy
  if (kind === "input") return [{ label: "p50 input latency", keys: ["latencyP50"] }, { label: "p95 input latency", keys: ["latencyP95"] }, { label: "inputs without<br>a frame", keys: ["unanswered"] }, { label: "slow frames", keys: ["slowFrames"] }, { label: "longest gap<br>between frames", keys: ["longestGap"] }, ...COST];
  // fixme: placeholder copy
  if (kind === "scroll") return [{ label: "fps<br>median / worst 1s", keys: ["fpsMedian", "fpsWorst"] }, ...(delivery ? [delivery] : []), { label: "p95 input latency", keys: ["latencyP95"] }, { label: "inputs without<br>a frame", keys: ["unanswered"] }, { label: "slow frames", keys: ["slowFrames"] }, ...COST];
  // fixme: placeholder copy
  return [...(delivery ? [delivery] : [{ label: "fps<br>median", keys: ["fpsMedian"] }]), { label: "worst 1s fps", keys: ["fpsWorst"] }, { label: "slow frames", keys: ["slowFrames"] }, { label: "longest gap<br>between frames", keys: ["longestGap"] }, ...COST];
}

function revision(dir) {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: dir, encoding: "utf8" }).trim();
    return dirty ? `${sha}+dirty` : sha;
  } catch {
    return "unknown";
  }
}

function machine() {
  return values.machine ?? `${os.cpus()[0]?.model ?? os.arch()} ▪ ${Math.round(os.totalmem() / 2 ** 30)} GB ▪ ${os.platform()} ${os.release()}`;
}

function clean(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => key === "BENCH_SHOTS" || !/^(PIXEL_|TERMINAL_BROWSER_|BENCH_)/.test(key)));
}

function video() {
  if (fs.existsSync(VIDEO)) return null;
  fs.mkdirSync(path.dirname(VIDEO), { recursive: true });
  const made = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc2=size=1920x1080:rate=${VIDEO_FPS}`, "-t", "12", "-pix_fmt", "yuv420p", "-c:v", "libx264", VIDEO], { stdio: "inherit" });
  // fixme: placeholder copy
  return made.status === 0 ? null : "video was skipped because ffmpeg could not make the 1080p clip";
}

function runCase(side, dir, rep, bench, kase) {
  const out = path.join(OUT, side, String(rep));
  const env = { ...clean(process.env), BENCH_OUT_DIR: out, BENCH_TARGET: path.resolve(dir), BENCH_CASES: kase, BENCH_ONLY: bench };
  const label = `${side} ▪ run ${rep + 1} ▪ ${bench} ▪ ${kase.replace("/", " ▪ ")}`;
  console.log(`bench: ${label}`);
  const result = spawnSync(path.join(HERE, "node_modules/.bin/testingterm"), ["run", path.join(HERE, "bench.tt.mjs"), "--workers", "1", "--test-timeout", "240000", "--out", path.join(OUT, "testingterm", `${side}-${rep}-${bench}-${kase.replace("/", "-")}`)], { cwd: HERE, env, stdio: "inherit" });
  // fixme: placeholder copy
  if (result.error) return `${label} ▪ ${result.error.message}`;
  // fixme: placeholder copy
  if (result.signal) return `${label} ▪ stopped by ${result.signal}`;
  // fixme: placeholder copy
  if (result.status !== 0) return `${label} ▪ testingterm exited with ${result.status}`;
  return null;
}

function calibration(run) {
  const head = load("head");
  const base = load("base");
  const cases = {};
  for (const [id, list] of head) {
    cases[id] = Object.fromEntries(
      METRICS.map((each) => {
        const now = stat(list, each);
        const before = stat(base.get(id), each);
        return [each.key, now && before && before.median !== 0 ? Math.abs(now.median / before.median - 1) : null];
      }),
    );
  }
  return { machine: run.machine, commit: run.head, at: run.at, cases };
}

function load(side) {
  const cells = new Map();
  const dir = path.join(OUT, side);
  if (!fs.existsSync(dir)) return cells;
  for (const rep of fs.readdirSync(dir)) {
    for (const file of fs.readdirSync(path.join(dir, rep))) {
      if (!/^[^.]+\.json$/.test(file)) continue;
      const cell = JSON.parse(fs.readFileSync(path.join(dir, rep, file), "utf8"));
      const id = `${cell.bench}|${cell.transport}|${cell.presenter}`;
      cells.set(id, [...(cells.get(id) ?? []), cell]);
    }
  }
  return cells;
}

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

function stat(cells, each) {
  const found = (cells ?? []).map(each.read).filter((value) => typeof value === "number" && Number.isFinite(value));
  if (!found.length) return null;
  return { median: median(found), spread: Math.max(...found) - Math.min(...found), values: found };
}

function compare(each, base, head, context = {}) {
  if (!base || !head) return null;
  const diff = head.median - base.median;
  if (each.flag === false) return { base: base.median, head: head.median, flagged: false, worse: each.better === "lower" ? diff > 0 : diff < 0 };
  const floor = context.floor ?? 0;
  const width = context.band;
  let flagged;
  if (width !== undefined) {
    flagged = Math.abs(diff) > floor && (base.median === 0 ? Math.abs(diff) > floor : Math.abs(diff / base.median) > width);
  } else {
    const noise = Math.max(base.spread, head.spread);
    const relative = Math.abs(base.median) >= each.absolute ? Math.abs(diff / base.median) : Infinity;
    flagged = Math.abs(diff) > Math.max(each.absolute, 2 * noise, floor) && relative > each.relative;
  }
  return { base: base.median, head: head.median, flagged, worse: each.better === "lower" ? diff > 0 : diff < 0 };
}

const context = (id, each, cells) => ({ band: band(id, each), floor: resolution(each, cells) });

function format(value, unit) {
  const abs = Math.abs(value);
  const text = Number.isInteger(value) && abs < 1e4 ? String(value) : abs >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : abs >= 1e4 ? `${(value / 1e3).toFixed(1)}K` : abs >= 100 ? value.toFixed(0) : abs >= 10 ? value.toFixed(1) : value.toFixed(abs >= 1 || abs === 0 ? 1 : 2);
  return unit === "%" ? `${text}%` : unit && unit !== "B" && unit !== "px" ? `${text} ${unit}` : text;
}

function delta(each, change) {
  const diff = change.head - change.base;
  const sign = diff >= 0 ? "+" : "−";
  if (Math.abs(change.base) >= each.absolute) return `${sign}${Math.abs((diff / change.base) * 100).toFixed(0)}%`;
  if (Math.abs(diff) < each.absolute) return null;
  return `${sign}${format(Math.abs(diff), each.unit === "%" ? "pt" : each.unit)}`;
}

const square = (change) => (change.worse ? "🟥" : "🟩");

function cellText(column, head, base, id) {
  const parts = column.keys.map((key) => {
    const each = metric(key);
    const now = stat(head, each);
    return { each, now, change: compare(each, stat(base, each), now, context(id, each, head)), width: band(id, each) };
  });
  if (parts.every((part) => !part.now)) return "▪";
  const separator = column.label.includes("→") ? " → " : " / ";
  const shown = parts.map((part) => (part.now ? `${format(part.now.median, part.each.unit)}${part.width !== undefined ? ` ±${(part.width * 100).toFixed(part.width < 0.1 ? 1 : 0)}%` : ""}` : "▪")).join(separator);
  const flagged = parts.filter((part) => part.change?.flagged);
  if (flagged.length) return `${flagged.some((part) => part.change.worse) ? "🟥" : "🟩"} ${shown} (${flagged.map((part) => delta(part.each, part.change) ?? "").join(", ")})`;
  return shown;
}

function series(cells) {
  const all = (cells ?? []).map((cell) => cell.frames.fpsSeries ?? []).filter((each) => each.length);
  const length = all.length ? Math.min(...all.map((each) => each.length)) : 0;
  return Array.from({ length }, (_, index) => median(all.map((each) => each[index])));
}

function chart(title, base, head) {
  const length = base.length ? Math.min(base.length, head.length) : head.length;
  if (!length) return [];
  const top = Math.max(30, Math.ceil(Math.max(...base.slice(0, length), ...head.slice(0, length)) / 30) * 30);
  // fixme: placeholder copy
  const key = base.length ? "gray base ▪ orange head" : "orange head";
  const lines = ["```mermaid", `%%{init: {"themeVariables": {"xyChart": {"plotColorPalette": "#8b949e, #f78166"}}}}%%`, "xychart-beta", `  title "${title} ▪ ${key}"`, `  x-axis "seconds" 0 --> ${((length - 1) * BUCKET_MS) / 1000}`, `  y-axis "fps" 0 --> ${top}`];
  if (base.length) lines.push(`  line [${base.slice(0, length).join(", ")}]`);
  lines.push(`  line [${head.slice(0, length).join(", ")}]`, "```");
  return lines;
}

// fixme: placeholder copy
const TITLE = "## Performance";
const MARKER = "<!-- pixel-bench -->";
const COMMENT_LIMIT = 60_000;
const HEADLINE_CASE = "shm|patched";

function headlineKeys(kind, source) {
  if (kind === "idle") return ["programCpu"];
  if (kind === "input") return ["latencyP95"];
  if (kind === "animation" && source) return ["fpsMedian", "sourceFps"];
  return ["fpsMedian"];
}

function headlineText(keys, head, base, id) {
  const parts = keys.map((key) => {
    const each = metric(key);
    const now = stat(head, each);
    return { each, now, change: compare(each, stat(base, each), now, context(id, each, head)) };
  });
  if (!parts[0].now) return "▪";
  // fixme: placeholder copy
  const unit = (each) => (each.key.endsWith("Fps") || each.key.startsWith("fps") ? " fps" : each.unit === "ms" ? " ms" : each.unit === "%" ? "%" : "");
  const shown = parts.map((part) => (part.now ? `${format(part.now.median, "")}` : "▪")).join(" / ") + unit(parts[0].each);
  const lead = parts[0].change;
  if (!lead?.flagged) return shown;
  const moved = delta(parts[0].each, lead);
  return `${square(lead)} ${shown}${moved ? ` (${moved})` : ""}`;
}

function report(run) {
  const head = load("head");
  const base = load("base");
  const ids = [...new Set([...head.keys(), ...base.keys()])];
  const sample = (id) => (head.get(id) ?? base.get(id))[0];
  const short = ids.filter((id) => (head.get(id)?.length ?? 0) < run.reps || (run.base !== null && (base.get(id)?.length ?? 0) < run.reps));
  const flagged = [];
  const headlines = {};
  const groups = new Map();
  const charts = [];
  const benches = [...new Set(ids.map((id) => id.split("|")[0]))].sort();
  for (const bench of benches) {
    const cases = ids.filter((id) => id.startsWith(`${bench}|`));
    const first = sample(cases[0]);
    const lead = cases.find((id) => id === `${bench}|${HEADLINE_CASE}`) ?? cases[0];
    headlines[bench] = headlineText(headlineKeys(first.kind, first.source), head.get(lead), base.get(lead), lead);
    const cols = columns(first.kind, first.source, first.web);
    const signature = cols.map((column) => column.label).join("|");
    if (!groups.has(signature)) groups.set(signature, { cols, rows: [] });
    const charted = new Set();
    for (const id of cases) {
      const [, transport, presenter] = id.split("|");
      groups.get(signature).rows.push(`| ${bench} ▪ ${transport} ▪ ${presenter} | ${cols.map((column) => cellText(column, head.get(id), base.get(id), id)).join(" | ")} |`);
      for (const each of METRICS) {
        const change = compare(each, stat(base.get(id), each), stat(head.get(id), each), context(id, each, head.get(id)));
        if (!change?.flagged) continue;
        const moved = delta(each, change);
        flagged.push(`${square(change)} ${bench} ▪ ${transport} ▪ ${presenter} ▪ ${each.label} ${format(change.base, each.unit)} → ${format(change.head, each.unit)}${moved ? ` (${moved})` : ""}`);
        if (first.kind !== "idle" && first.kind !== "input" && ["fpsMedian", "fpsWorst", "longestGap"].includes(each.key)) charted.add(id);
      }
    }
    if (first.kind === "scroll" || first.kind === "animation") {
      const shown = [...new Set([lead, ...charted])];
      for (const id of shown) charts.push(...chart(`${id.replaceAll("|", " ▪ ")} fps`, run.base ? series(base.get(id)) : [], series(head.get(id))), "");
    }
  }
  const tables = [];
  for (const { cols, rows } of groups.values()) tables.push(`| case | ${cols.map((column) => column.label).join(" | ")} |`, `|---|${cols.map(() => "---:").join("|")}|`, ...rows, "");
  tables.push(...charts);
  // fixme: placeholder copy
  const metrics = [`| case | ${METRICS.map((each) => each.label).join(" | ")} |`, `|---|${METRICS.map(() => "---:").join("|")}|`];
  for (const id of ids) {
    const row = METRICS.map((each) => {
      const now = stat(head.get(id), each);
      const before = stat(base.get(id), each);
      if (!now) return "▪";
      return before ? `${format(before.median, each.unit)} → ${format(now.median, each.unit)}` : format(now.median, each.unit);
    });
    metrics.push(`| ${id.replaceAll("|", " ▪ ")} | ${row.join(" | ")} |`);
  }
  const incomplete = [
    ...run.failures,
    ...run.skipped,
    // fixme: placeholder copy
    ...(short.length ? [`missing samples ▪ ${short.map((id) => id.replaceAll("|", " ▪ ")).join(", ")}`] : []),
  ];
  return {
    header: `${run.machine} ▪ ${run.base ? `${run.base} → ` : ""}${run.head} ▪ ${run.reps} ${run.reps === 1 ? "run" : "runs"}`,
    incomplete,
    flagged,
    headlines,
    tables: tables.join("\n"),
    metrics: metrics.join("\n"),
  };
}

function summary(run) {
  const result = {};
  for (const side of ["base", "head"]) result[side] = Object.fromEntries([...load(side).entries()].map(([id, list]) => [id, Object.fromEntries(METRICS.map((each) => [each.key, stat(list, each)]))]));
  return { ...run, cells: result };
}

function render(platforms, { details, charts, metrics }) {
  const lines = [MARKER, TITLE, ""];
  for (const { label, digest } of platforms) {
    // fixme: placeholder copy
    lines.push(`- ${label} ▪ ${digest ? digest.header : "no report"}`);
    // fixme: placeholder copy
    for (const each of digest?.incomplete ?? []) lines.push(`- ⚠ ${label} ▪ incomplete ▪ ${each}`);
  }
  lines.push("");
  const benches = [...new Set(platforms.flatMap(({ digest }) => Object.keys(digest?.headlines ?? {})))].sort();
  // fixme: placeholder copy
  lines.push(`| ${HEADLINE_CASE.replace("|", " ▪ ")} | ${platforms.map(({ label }) => label).join(" | ")} |`, `|---|${platforms.map(() => "---:").join("|")}|`);
  for (const bench of benches) lines.push(`| ${bench} | ${platforms.map(({ digest }) => digest?.headlines[bench] ?? "▪").join(" | ")} |`);
  lines.push("");
  const flagged = platforms.flatMap(({ label, digest }) => (digest?.flagged ?? []).map((each) => `- ${each.slice(0, 2)} ${label} ▪ ${each.slice(3)}`));
  if (flagged.length) lines.push(...flagged, "");
  if (details) {
    for (const { label, digest } of platforms) {
      if (!digest) continue;
      const tables = charts ? digest.tables : digest.tables.replace(/```mermaid[\s\S]*?```\n\n?/g, "");
      lines.push(`<details><summary>${label}</summary>`, "", tables, ...(metrics ? ["", digest.metrics] : []), "", "</details>", "");
    }
  }
  return lines.join("\n");
}

if (values.combine) {
  const platforms = values.combine.map((entry) => {
    const [label, dir] = entry.split("=");
    const file = path.join(dir, "digest.json");
    return { label, digest: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null };
  });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "report.md"), render(platforms, { details: true, charts: true, metrics: true }));
  const shapes = [{ details: true, charts: true }, { details: true, charts: false }, { details: false }];
  const comment = shapes.map((shape) => render(platforms, shape)).find((text) => text.length <= COMMENT_LIMIT) ?? render(platforms, { details: false });
  fs.writeFileSync(path.join(OUT, "comment.md"), comment);
  process.exit(0);
}

const RUN = path.join(OUT, "run.json");
let run;
if (values["report-only"]) {
  // fixme: placeholder copy
  if (!fs.existsSync(RUN)) throw new Error(`${RUN} is missing, so the samples in ${OUT} cannot be attributed to a commit`);
  run = JSON.parse(fs.readFileSync(RUN, "utf8"));
} else {
  for (const name of OWNED) fs.rmSync(path.join(OUT, name), { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const skipped = [video()].filter(Boolean);
  run = { machine: machine(), base: values.base ? revision(values.base) : null, head: revision(values.head), reps: Number(values.reps), cases: values.cases, at: new Date().toISOString(), failures: [], skipped };
  const only = values.only?.split(",");
  const benches = BENCHES.filter((bench) => (!only || only.includes(bench.name)) && (!bench.needs || fs.existsSync(bench.needs)));
  const pairs = benches.flatMap((bench) => values.cases.split(",").map((kase) => [bench.name, kase]));
  for (let rep = 0; rep < run.reps; rep++) {
    pairs.forEach(([bench, kase], index) => {
      const sides = values.base ? [["base", values.base], ["head", values.head]] : [["head", values.head]];
      for (const [side, dir] of (index + rep) % 2 ? sides.reverse() : sides) {
        const failure = runCase(side, dir, rep, bench, kase);
        if (failure) run.failures.push(failure);
      }
    });
  }
  fs.writeFileSync(RUN, JSON.stringify(run, null, 2));
}
const digest = report(run);
fs.writeFileSync(path.join(OUT, "digest.json"), JSON.stringify(digest, null, 2));
fs.writeFileSync(path.join(OUT, "report.md"), render([{ label: os.platform() === "darwin" ? "macOS" : "Linux", digest }], { details: true, charts: true, metrics: true }));
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(summary(run), null, 2));
if (values["write-calibration"] && run.base && run.base === run.head) fs.writeFileSync(values["write-calibration"], JSON.stringify(calibration(run), null, 2));
console.log(fs.readFileSync(path.join(OUT, "report.md"), "utf8"));
if (run.failures.length) process.exitCode = 1;
