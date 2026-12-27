const assert = require("node:assert/strict");
const { test } = require("node:test");

const { exitedLine, readReport, relaunchLine } = require("../dist/relaunch.js");

test("an app reports its exit code when it is done", () => {
  assert.deepEqual(readReport(exitedLine(3)), { relaunch: null, exited: 3 });
});

test("a report that has not fully arrived is not read yet", () => {
  assert.deepEqual(readReport(exitedLine(0).slice(0, -1)), { relaunch: null, exited: null });
});

test("a relaunch request comes with the exit that follows it", () => {
  const request = { args: ["--resume", "a"], env: { A: "b" } };
  assert.deepEqual(readReport(relaunchLine(request) + exitedLine(0)), { relaunch: request, exited: 0 });
});

test("lines that are not reports are ignored", () => {
  assert.deepEqual(readReport('nonsense\n{"args":"x"}\n'), { relaunch: null, exited: null });
});
