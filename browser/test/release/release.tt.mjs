import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const RELEASE = path.join(ROOT, "dist-release");
const FIRST = path.join(ROOT, "browser/test/e2e/pages/first.html");
const STAMP = path.join(ROOT, "browser/test/e2e/extensions/stamp");
const TOP_HALF = { x: 0.5, y: 0.3 };

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tb-release-")));
const runtime = fs.mkdtempSync("/tmp/tb-");
const env = {
  HOME: home,
  XDG_DATA_HOME: path.join(home, "data"),
  XDG_BIN_HOME: path.join(home, "bin"),
  XDG_STATE_HOME: path.join(home, "state"),
  XDG_CACHE_HOME: path.join(home, "cache"),
  XDG_CONFIG_HOME: path.join(home, "config"),
  XDG_RUNTIME_DIR: runtime,
};
const BIN = path.join(env.XDG_BIN_HOME, "terminal-browser");
const TB = path.join(env.XDG_BIN_HOME, "tb");
const PATH_WITHOUT_TB = process.env.PATH.split(path.delimiter)
  .filter((dir) => !fs.existsSync(path.join(dir, "tb")))
  .join(path.delimiter);
process.on("exit", () => {
  fs.rmSync(runtime, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

function releaseVersion() {
  const manifest = fs.readdirSync(RELEASE).find((name) => /^manifest-.+\.json$/.test(name));
  // fixme: placeholder copy
  if (!manifest) throw new Error(`no release in ${RELEASE}; build one with scripts/release.sh`);
  return JSON.parse(fs.readFileSync(path.join(RELEASE, manifest), "utf8")).version;
}

function cli(...args) {
  return execFileSync(BIN, args, { env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

test("the installer unpacks the release and sets it up", async ({ launch }) => {
  const term = launch(["bash", path.join(ROOT, "scripts/install-local.sh")], { env: { ...env, PATH: PATH_WITHOUT_TB }, timeout: 60000 });
  await expect(term).toHaveText(`installed terminal-browser ${releaseVersion()}`);
  await expect(term).toHaveText("Install terminal-browser agent skill (recommended)? [Y/n]");
  await term.type("y\n");
  await expect(term).toHaveText("installed skill to ~/.agents/skills");
  await expect(term).toHaveText("Run terminal-browser or tb to start");
  await expect(term).toHaveExited({ code: 0 });
  expect(fs.existsSync(path.join(home, ".agents/skills/terminal-browser/SKILL.md"))).toBe(true);
});

for (const bin of [BIN, TB]) {
  test(`the installed ${path.basename(bin)} command reports the release version`, async ({ launch }) => {
    const term = launch([bin, "--version"], { env });
    await expect(term).toHaveText(`terminal-browser ${releaseVersion()}`);
    await expect(term).toHaveExited({ code: 0 });
  });
}

test("the installed command ignores bunfig.toml and .env in the current folder", () => {
  const cwd = path.join(home, "untrusted");
  const marker = path.join(cwd, "ran");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "bunfig.toml"), 'preload = ["./preload.js"]\n');
  fs.writeFileSync(path.join(cwd, "preload.js"), `require("fs").writeFileSync(${JSON.stringify(marker)}, "")\n`);
  fs.writeFileSync(path.join(cwd, ".env"), "PIXEL_ELECTRON_APP=/missing\n");
  const options = { cwd, env: { ...process.env, ...env, PIXEL_ELECTRON_APP: undefined }, encoding: "utf8" };
  expect(execFileSync(BIN, ["--version"], options)).toContain(releaseVersion());
  execFileSync(BIN, ["setup"], options);
  expect(fs.existsSync(marker)).toBe(false);
});

test("the installer keeps a tb command from another program", async ({ launch }) => {
  const binHome = path.join(home, "other-bin");
  const other = path.join(binHome, "tb");
  fs.mkdirSync(binHome);
  fs.writeFileSync(other, "#!/bin/sh\necho other\n", { mode: 0o755 });
  const term = launch(["bash", path.join(ROOT, "scripts/install-local.sh")], {
    env: { ...env, XDG_BIN_HOME: binHome, PATH: PATH_WITHOUT_TB, TERMINAL_BROWSER_SKIP_SETUP: "1" },
    timeout: 60000,
  });
  await expect(term).toHaveText("Run terminal-browser to start");
  await expect(term).toHaveExited({ code: 0 });
  expect(fs.readFileSync(other, "utf8")).toContain("echo other");
});

test("the installed browser loads a page, takes input, lets agent-browser drive it, and quits cleanly", async ({ launch }) => {
  const term = launch([BIN, "open", FIRST], { cols: 100, rows: 30, env, timeout: 20000 });
  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(term, TOP_HALF, "#ff00ff");

    await term.type("hi");
    await expect(term).toHaveTitle(/^typed:hi$/);

    await term.click({ col: 50, row: 25 });
    await expect(term).toHaveTitle(/^clicked$/);
    await waitForColor(term, TOP_HALF, "#00ff00");

    const [browser] = JSON.parse(cli("ls", "--all", "--json")).browsers;
    cli("action", "--browser", browser.key, "--", "eval", "document.title = 'driven'");
    await expect(term).toHaveTitle(/^driven$/);

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
    const screen = await term.screen();
    expect(screen.altScreen).toBe(false);
    expect(screen.mouseTracking).toBe(false);
  } finally {
    try {
      cli("shutdown");
    } catch {}
    try {
      execFileSync("pkill", ["-f", path.join(env.XDG_DATA_HOME, "terminal-browser/app/")]);
    } catch {}
  }
});

test("the installed browser runs an extension", async ({ launch }) => {
  cli("extensions", "load", STAMP);
  const term = launch([BIN, "open", FIRST], { cols: 100, rows: 30, env, timeout: 20000 });
  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(term, { x: 0.05, y: 0.95 }, "#00c853");
    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    try {
      cli("shutdown");
    } catch {}
    try {
      execFileSync("pkill", ["-f", path.join(env.XDG_DATA_HOME, "terminal-browser/app/")]);
    } catch {}
  }
});

if (process.platform === "linux" && /^ID=(ubuntu|debian)$/m.test(fs.readFileSync("/etc/os-release", "utf8"))) {
  test("missing libraries can be deferred and retried from setup", async ({ launch }) => {
    const tools = fs.mkdtempSync(path.join(home, "tools-"));
    fs.writeFileSync(path.join(tools, "ldd"), "#!/bin/sh\necho 'libnspr4.so => not found'\n", { mode: 0o755 });
    fs.writeFileSync(path.join(tools, "sudo"), '#!/bin/sh\necho "sudo $*"\nexit 1\n', { mode: 0o755 });
    const options = { cols: 100, env: { ...env, XDG_RUNTIME_DIR: tools, PATH: tools + ":" + process.env.PATH } };
    const setup = launch([BIN, "setup"], options);
    await expect(setup).toHaveText("terminal-browser requires the following system libraries to be installed:");
    await expect(setup).toHaveText("libnspr4");
    await expect(setup).toHaveText("Install them using sudo? [Y/n]");
    await setup.type("n\n");
    await expect(setup).toHaveText("To install later, run terminal-browser setup");
    await expect(setup).toHaveExited({ code: 1 });
    const retry = launch([BIN, "setup"], options);
    await expect(retry).toHaveText("Install them using sudo? [Y/n]");
    await retry.type("y\n");
    await expect(retry).toHaveText("sudo apt-get update");
    await expect(retry).toHaveText("Could not install the system libraries.");
    await expect(retry).toHaveExited({ code: 1 });
    const open = launch([BIN, "open", FIRST], options);
    await expect(open).toHaveText("Run terminal-browser setup");
    await expect(open).toHaveExited({ code: 1 });
  });
}
