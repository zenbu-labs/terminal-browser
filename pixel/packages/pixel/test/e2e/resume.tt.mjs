import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "resume-app");
const OPTIONS = { cols: 80, rows: 24, isolate: true, timeout: 15000 };
const RESUMING = { ...OPTIONS, capabilities: { programResume: true } };

test("a pixel app resumes with the state it last reported, and quitting clears it", async ({ launch }) => {
  const first = launch(["node", PIXEL, APP], RESUMING);
  await expect(first).toHaveTitle("count:0 resume:reported token:hidden");
  await first.press("a");
  await first.press("a");
  await expect(first).toHaveTitle("count:2 resume:reported token:hidden");
  await expect(first).toHaveResumeRecord({ cwd: process.cwd() });

  const record = await first.resumeRecord();
  expect(record.argv[0]).toMatch(/^\/.*\/node$/);
  expect(record.argv.slice(1)).toEqual([PIXEL, path.join(APP, "main.js"), "--", "--count=2"]);
  expect((await first.resumeReports()).every((report) => report.verdict === "accepted")).toBe(true);

  const resumed = await first.resume();
  expect((await first.resumeReports()).some((report) => report.verdict === "cleared")).toBe(false);
  await expect(resumed).toHaveTitle("count:2 resume:reported token:hidden");
  await resumed.press("a");
  await expect(resumed).toHaveTitle("count:3 resume:reported token:hidden");
  expect((await resumed.resumeRecord()).argv.at(-1)).toBe("--count=3");

  await resumed.press("ctrl+c");
  await expect(resumed).toHaveExited({ code: 0 });
  await expect(resumed).not.toHaveResumeRecord();
  expect((await resumed.resumeReports()).at(-1).verdict).toBe("cleared");
});

test("without a token the app runs normally and reports nothing", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], OPTIONS);
  await expect(term).toHaveTitle("count:0 resume:unsupported token:hidden");
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
