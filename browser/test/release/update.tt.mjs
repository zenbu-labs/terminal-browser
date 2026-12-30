import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { until } from "../e2e/harness.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const RELEASE = path.join(ROOT, "dist-release");
const page = (name) => path.join(ROOT, "browser/test/e2e/pages", name);
const INSTALLER = fs.readFileSync(path.join(ROOT, "scripts/install.sh"), "utf8");
const MAC = process.platform === "darwin";
const manifest = JSON.parse(fs.readFileSync(path.join(RELEASE, fs.readdirSync(RELEASE).find((name) => /^manifest-.+\.json$/.test(name))), "utf8"));
const sh = (command, args, options = {}) =>
  new Promise((resolve, reject) => execFile(command, args, { encoding: "utf8", ...options }, (error, stdout, stderr) => (error ? reject(new Error(`${command} failed: ${stderr || error.message}`)) : resolve(stdout))));

async function repack(work, version) {
  const file = `terminal-browser-${version}.tar.gz`;
  const stage = path.join(work, version, "terminal-browser");
  fs.mkdirSync(path.dirname(stage), { recursive: true });
  await sh("cp", MAC ? ["-cR", path.join(RELEASE, "terminal-browser"), stage] : ["-a", path.join(RELEASE, "terminal-browser"), stage]);
  fs.writeFileSync(path.join(stage, "VERSION"), `${version}\n`);
  await sh("sh", ["-c", 'tar -cf - -C "$1" terminal-browser | gzip -1 > "$2"', "sh", path.dirname(stage), path.join(work, file)]);
  fs.rmSync(path.dirname(stage), { recursive: true, force: true });
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(path.join(work, file))) hash.update(chunk);
  return { version, file, sha256: hash.digest("hex"), size: fs.statSync(path.join(work, file)).size };
}

test("an update installs beside open browsers, and reloading brings every pane back on it with its tabs", async ({ launch }) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tb-update-")));
  const runtime = fs.mkdtempSync("/tmp/tb-");
  const work = path.join(home, "releases");
  const [old, next] = await Promise.all(["v1.0.0", "v1.1.0"].map((version) => repack(work, version)));
  let latest = old;
  let broken = false;
  let origin = "";
  const installer = (release) =>
    INSTALLER.replace("__PLATFORMS__", `${manifest.platform} ${origin}/${release.file} ${broken ? "0".repeat(64) : release.sha256} ${release.size}`)
      .replace("__VERSION__", release.version)
      .replace("__CHANNEL__", manifest.channel);
  const server = http.createServer((request, response) => {
    if (request.url.endsWith("/latest.json")) return response.end(JSON.stringify({ version: latest.version, install: `${origin}/install` }));
    if (request.url === "/install") return response.end(installer(latest));
    fs.createReadStream(path.join(work, path.basename(request.url))).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;

  const env = {
    HOME: home,
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_BIN_HOME: path.join(home, "bin"),
    XDG_STATE_HOME: path.join(home, "state"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_RUNTIME_DIR: runtime,
    TERMINAL_BROWSER_APPDATA: path.join(home, "appdata"),
    TERMINAL_BROWSER_RELEASE_ORIGIN: origin,
    TERMINAL_BROWSER_SKIP_SETUP: "1",
  };
  const bin = path.join(env.XDG_BIN_HOME, "terminal-browser");
  const installs = path.join(env.XDG_DATA_HOME, "terminal-browser");
  const childEnv = { ...process.env, ...env };
  const cli = (...args) => sh(bin, args, { env: childEnv });
  const browsers = async () => JSON.parse(await cli("ls", "--all", "--json")).browsers;
  const install = () => sh("bash", ["-c", `curl -fsSL ${origin}/install | bash`], { env: childEnv });
  const installedNow = () => path.basename(fs.readlinkSync(path.join(installs, "app")));
  const socket = screenSocketPath();
  const screen = new Screen(socket);

  try {
    await install();
    expect(await cli("--version")).toContain("v1.0.0");
    const left = launch([bin, "open", page("first.html")], { cols: 110, rows: 32, env: { ...env, PIXEL_SCREEN_SOCKET: socket }, record: true });
    await expect(left).toHaveTitle(/^first$/, { timeout: 60000 });
    const [one] = await browsers();
    await cli("new-tab", "--browser", one.key, page("second.html"));
    await expect(left).toHaveTitle(/^second$/);
    const right = launch([bin, "open", page("third.html")], { cols: 110, rows: 32, env, record: true });
    await expect(right).toHaveTitle(/^third$/, { timeout: 30000 });
    const before = await browsers();
    const { padding } = await right.info();
    const clickNode = (node) => right.click({ x: padding + node.x + node.w / 2, y: padding + node.y + node.h / 2 });

    latest = next;
    broken = true;
    expect(await install().catch((error) => error.message)).toContain("checksum mismatch");
    expect(installedNow()).toContain("v1.0.0");

    broken = false;
    const upgraded = await cli("upgrade");
    expect(upgraded).toContain("open browsers keep running v1.0.0");
    expect(installedNow()).toContain("v1.1.0");
    expect((await browsers()).map((browser) => browser.pid)).toEqual(before.map((browser) => browser.pid));
    expect(fs.readdirSync(path.join(installs, "builds")).length).toBe(2);
    await left.press("ctrl+shift+tab");
    await expect(left).toHaveTitle(/^first$/);
    await left.press("ctrl+tab");
    await expect(left).toHaveTitle(/^second$/);

    await screen.node("Version v1.1.0 is installed");
    await right.screenshot();
    await right.press(MAC ? "cmd+p" : "ctrl+k");
    await right.type("reload to");
    await screen.node("Reload to update to v1.1.0");
    await right.screenshot();
    await right.press("Escape");
    await screen.waitForGone("Reload to update to v1.1.0");
    await right.click({ col: 108, row: 0 });
    await clickNode(await screen.node("Settings"));
    await screen.node("v1.1.0 is installed. Reload to use it, and your tabs will reopen");
    await right.screenshot();
    await right.press("Escape");
    await screen.waitForGone("v1.1.0 is installed. Reload to use it, and your tabs will reopen");
    await clickNode(await screen.node("Reload"));

    const after = await until(async () => {
      const found = await browsers();
      return found.length === 2 && found.every((browser) => browser.pid !== before[0].pid) && found;
    }, "both browsers on the new version", 60000);
    const shape = (list) => list.map(({ key, tabs }) => [key, tabs.map((tab) => [tab.id, tab.url, tab.active])]).sort();
    expect(shape(after)).toEqual(shape(before));
    expect(execFileSync("ps", ["-ww", "-o", "command=", "-p", String(after[0].pid)], { encoding: "utf8" })).toContain(installedNow());
    await expect(left).toHaveTitle(/^second$/);
    await expect(right).toHaveTitle(/^third$/);
    await right.screenshot();

    await install();
    expect(fs.readdirSync(path.join(installs, "builds"))).toEqual([installedNow()]);
    for (const term of [left, right]) {
      await term.press("ctrl+q");
      await expect(term).toHaveExited({ code: 0 });
    }

    await cli("shutdown");
    latest = { ...old, version: "v1.2.0" };
    const shown = launch([bin, "open", page("first.html")], { cols: 110, rows: 32, env });
    await expect(shown).toHaveTitle(/^first$/, { timeout: 60000 });
    await until(() => installedNow().startsWith("v1.2.0"), "the browser to install the update by itself", 60000);
    expect((await browsers()).length).toBe(1);
  } finally {
    screen.close();
    server.closeAllConnections();
    server.close();
    await cli("shutdown").catch(() => {});
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10 });
    fs.rmSync(runtime, { recursive: true, force: true });
    fs.rmSync(path.dirname(socket), { recursive: true, force: true });
  }
}, { timeout: 240000 });
