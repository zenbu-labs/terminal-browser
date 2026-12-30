const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const pluginRoot = path.join(__dirname, "..");
const typesRoot = path.join(pluginRoot, ".claude-plugin", "types", "claude-code");
const fixtureDir = path.join(__dirname, "fixtures", "claude-code-stub");
const tsc = require.resolve("typescript/bin/tsc", {
  paths: [path.join(pluginRoot, "..", "shared")],
});

function readTsconfig() {
  return JSON.parse(fs.readFileSync(path.join(pluginRoot, "tsconfig.json"), "utf8"));
}

function installStubTypes() {
  fs.mkdirSync(typesRoot, { recursive: true });
  fs.copyFileSync(path.join(fixtureDir, "index.d.ts"), path.join(typesRoot, "index.d.ts"));
  fs.copyFileSync(path.join(fixtureDir, "package.json"), path.join(typesRoot, "package.json"));
}

test("tsconfig includes .claude-plugin/types (Claude Code engine output path)", () => {
  const include = readTsconfig().include ?? [];
  assert.ok(
    include.includes(".claude-plugin/types"),
    `expected .claude-plugin/types in include, got ${JSON.stringify(include)}`,
  );
});

test("tsc resolves claude-code from .claude-plugin/types/claude-code", () => {
  installStubTypes();
  const probeConfig = path.join(__dirname, "fixtures", "resolve-probe-tsconfig.json");
  execFileSync(tsc, ["-p", probeConfig], { cwd: pluginRoot, stdio: "pipe" });
});