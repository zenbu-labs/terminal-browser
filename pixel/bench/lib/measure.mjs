import { execFileSync } from "node:child_process";
import fs from "node:fs";

export const BUCKET_MS = 500;
const FRAME_BUDGET_MS = 1000 / 60;
const TICKS_PER_SECOND = 100;
const LATE_MS = 2_000;

function readUsage(pid) {
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const rss = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
      return { cpu: (Number(fields[11]) + Number(fields[12])) / TICKS_PER_SECOND, rssKb: Number(rss ?? 0) };
    }
    const [time, rss] = execFileSync("ps", ["-o", "time=,rss=", "-p", String(pid)], { encoding: "utf8" }).trim().split(/\s+/);
    const cpu = time.split(/[:-]/).map(Number).reduce((total, part) => total * 60 + part, 0);
    return { cpu, rssKb: Number(rss) };
  } catch {
    return null;
  }
}

export function watch(pid) {
  const started = Date.now();
  const first = readUsage(pid);
  const rss = first ? [first.rssKb] : [];
  const timer = setInterval(() => {
    const now = readUsage(pid);
    if (now) rss.push(now.rssKb);
  }, 100);
  timer.unref();
  return () => {
    clearInterval(timer);
    const last = readUsage(pid);
    if (last) rss.push(last.rssKb);
    const seconds = (Date.now() - started) / 1000;
    return {
      cpuPercent: first && last && seconds > 0 ? ((last.cpu - first.cpu) / seconds) * 100 : null,
      rssMaxMb: rss.length ? Math.max(...rss) / 1024 : null,
      rssGrowthMb: rss.length ? (rss[rss.length - 1] - rss[0]) / 1024 : null,
    };
  };
}

export function programUsage(file) {
  const trace = JSON.parse(fs.readFileSync(file, "utf8"));
  const rss = trace.traceEvents.filter((event) => event.name === "program" && event.ph === "C" && typeof event.args?.rss_mb === "number").map((event) => event.args.rss_mb);
  return { ...trace.metadata.summary?.program, rss_growth_mb: rss.length ? rss[rss.length - 1] - rss[0] : null };
}

const quantile = (values, q) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};

function rates(presents, duration) {
  if (duration < 1000) {
    const fps = duration > 0 ? presents.length / (duration / 1000) : 0;
    return { median: fps, worst: fps };
  }
  const counts = [];
  for (let from = 0; from + 1000 <= duration; from += 250) counts.push(presents.filter((at) => at >= from && at < from + 1000).length);
  return { median: quantile(counts, 0.5), worst: Math.min(...counts) };
}

export function frameStats(file, window, inputs) {
  const profile = JSON.parse(fs.readFileSync(file, "utf8"));
  const from = window.start - profile.meta.startEpochMs;
  const to = window.end - profile.meta.startEpochMs;
  const inside = (at) => at >= from && at <= to;
  const samples = (name) => profile.counters.filter((counter) => counter.name === name && inside(counter.at) && (name !== "bytes" || counter.value > 0));
  const values = (name) => samples(name).map((counter) => counter.value);
  const sum = (list) => list.reduce((total, value) => total + value, 0);
  const builds = profile.spans.filter((span) => span.name === "frame" && inside(span.start)).map((span) => span.dur);
  const presents = samples("bytes").map((counter) => counter.at - from).sort((a, b) => a - b);
  const bytes = values("bytes");
  const pixels = values("present.pixels");
  const duration = to - from;
  const late = profile.counters.filter((counter) => counter.name === "bytes" && counter.value > 0 && counter.at >= from && counter.at <= to + LATE_MS).map((counter) => counter.at - from).sort((a, b) => a - b);
  const responses = inputs.map((at) => at - window.start).map((at) => {
    const next = late.find((present) => present >= at);
    return next === undefined ? null : next - at;
  });
  const latencies = responses.filter((latency) => latency !== null);
  const gaps = presents.slice(1).map((at, index) => at - presents[index]);
  const buckets = Math.max(1, Math.floor(duration / BUCKET_MS));
  const { median, worst } = rates(presents, duration);
  return {
    frames: presents.length,
    fpsMedian: median,
    fpsWorst: worst,
    fpsSeries: Array.from({ length: buckets }, (_, index) => presents.filter((at) => at >= index * BUCKET_MS && at < (index + 1) * BUCKET_MS).length * (1000 / BUCKET_MS)),
    slowFrames: builds.length ? builds.filter((ms) => ms > FRAME_BUDGET_MS).length / builds.length : 0,
    latencyP50: quantile(latencies, 0.5),
    latencyP95: quantile(latencies, 0.95),
    unanswered: inputs.length ? inputs.length - latencies.length : null,
    longestGapMs: gaps.length ? Math.max(...gaps) : null,
    frameBuildP95Ms: quantile(builds, 0.95),
    bytesPerSecond: duration > 0 ? sum(bytes) / (duration / 1000) : null,
    bytesPerFrame: bytes.length ? sum(bytes) / bytes.length : null,
    pixelsPerFrame: pixels.length ? sum(pixels) / pixels.length : null,
    wholeFrames: sum(values("present.whole_frame")),
    engineCpuMs: sum(values("cpu.frame_process_us")) / 1000,
    surfaceFrames: profile.spans.filter((span) => span.name === "surface.convert" && inside(span.start)).length,
    setup: profile.meta.setup ?? null,
  };
}
