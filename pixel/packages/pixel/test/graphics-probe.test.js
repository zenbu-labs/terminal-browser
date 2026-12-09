const { test } = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const GRAPHICS = path.join(__dirname, "..", "dist", "terminal", "graphics.js");

test("the graphics probe reads every answer it asked for, so none reach the program run next", () => {
  const run = spawnSync("python3", [path.join(__dirname, "pty-probe.py"), GRAPHICS], { encoding: "utf8", timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  const { output, leftover } = JSON.parse(run.stdout);
  assert.match(output, /(?<!un)supported\r?\n/);
  assert.equal(JSON.stringify(leftover), JSON.stringify(""));
});
