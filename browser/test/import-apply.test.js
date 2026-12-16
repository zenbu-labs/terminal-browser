const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

// applyImport needs a real Electron cookie store, so the checks run inside pixel's Electron
// and report one JSON line each.
const pixel = path.dirname(require.resolve("@zenbu-labs/pixel/package.json", { paths: [path.join(__dirname, "..")] }));
const electron = path.join(pixel, "electron", "dist", ...(process.platform === "darwin" ? ["Electron.app", "Contents", "MacOS", "pixel"] : ["pixel"]));
const script = path.join(__dirname, "electron", "import-apply.js");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "import-apply-"));

function run(phase) {
  const args = process.platform === "linux" ? [script, "--ozone-platform=headless"] : [script];
  const result = spawnSync(electron, args, {
    env: { ...process.env, USER_DATA: userData, PHASE: phase, ELECTRON_RUN_AS_NODE: "" },
    encoding: "utf8",
    timeout: 120_000,
  });
  const lines = result.stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
  const expected = lines.find((line) => "expected" in line)?.expected;
  const checks = lines.filter((line) => "name" in line);
  return { status: result.status, expected, checks, stderr: result.stderr };
}

const skip = fs.existsSync(electron) ? false : `no Electron at ${electron}`;

for (const phase of ["first", "restart"]) {
  test(`applyImport in Electron (${phase} run)`, { skip }, async (t) => {
    const { status, expected, checks, stderr } = run(phase);
    assert.equal(status, 0, `Electron exited with ${status}: ${stderr.slice(-2000)}`);
    assert.equal(checks.length, expected, "the Electron script stopped before finishing its checks");
    for (const result of checks) {
      await t.test(result.name, () => assert.ok(result.ok, result.error));
    }
  });
}
