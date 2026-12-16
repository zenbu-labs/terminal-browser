import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { CLI, MAC, alive, expectRestored, page, sandbox, until } from "./harness.mjs";

const FIRST = page("first.html");
const SECOND = page("second.html");
const THIRD = page("third.html");
const RENAME_KEY = MAC ? "cmd+alt+r" : "ctrl+alt+r";
const RESUMING = { capabilities: { programResume: true } };

function savedSessions(home) {
  const state = path.join(home, ".local", "state");
  if (!fs.existsSync(state)) return [];
  return fs
    .readdirSync(state)
    .filter((name) => name.startsWith("terminal-browser"))
    .flatMap((name) => {
      const dir = path.join(state, name, "resume");
      return fs.existsSync(dir) ? fs.readdirSync(dir).map((file) => path.join(dir, file)) : [];
    });
}

const readSaved = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function installedLauncher(dir) {
  const wrapper = path.join(dir, "Caskroom", "terminal-browser", "1.0.0", "bin", "terminal-browser");
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  fs.writeFileSync(wrapper, `#!/bin/sh\nexport TERMINAL_BROWSER_LAUNCHER="$0"\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`, { mode: 0o755 });
  const link = path.join(dir, "bin", "terminal-browser");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(wrapper, link);
  return link;
}

test("a resumed browser comes back with its tabs, their names and the active tab, even after the daemon restarts", async ({ launch }) => {
  const home = fs.mkdtempSync("/tmp/tb-home-");
  const box = sandbox({}, { home });
  try {
    const launcher = installedLauncher(home);
    const first = box.run(launch, [launcher, "open", FIRST], { ...RESUMING, record: true });
    await expect(first).toHaveTitle(/^first$/, { timeout: 60000 });

    const [browser] = await box.browsers();
    await box.cli(["new-tab", "--browser", browser.key, SECOND]);
    await expect(first).toHaveTitle(/^second$/);
    await box.cli(["new-tab", "--browser", browser.key, THIRD]);
    await expect(first).toHaveTitle(/^third$/);

    await first.press(RENAME_KEY);
    await first.type("docs");
    await first.press("Enter");
    await expect(first).toHaveTitle(/^docs$/);
    await first.press("ctrl+shift+tab");
    await expect(first).toHaveTitle(/^second$/);

    await expect(first).toHaveResumeRecord();
    const record = await first.resumeRecord();
    expect(record.argv.slice(0, 2)).toEqual([launcher, "open"]);
    expect(record.argv.at(-1)).toMatch(/^--restore=[A-Za-z0-9_-]+$/);
    const [file] = await until(() => savedSessions(home).length === 1 && savedSessions(home), "one saved session");
    expect(path.basename(file)).toBe(`${record.argv.at(-1).slice("--restore=".length)}.json`);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const saved = await until(() => {
      const saved = readSaved(file);
      return saved.active === 1 && saved.tabs[2]?.customTitle === "docs" && saved;
    }, "the saved tabs to catch up");
    expect(saved.tabs.map((tab) => [path.basename(new URL(tab.url).pathname), tab.title])).toEqual([
      ["first.html", "first"],
      ["second.html", "second"],
      ["third.html", "third"],
    ]);
    await first.screenshot();

    fs.rmSync(file);
    await first.close();
    await box.untilWithLog(async () => (await box.browsers()).length === 0, "the browser to close with its terminal");
    await box.cli(["shutdown"]);
    await box.untilWithLog(() => !alive(browser.pid), "the daemon to exit");
    expect((await first.resumeRecord())?.argv).toEqual(record.argv);
    expect(fs.existsSync(file)).toBe(true);
    expect((await first.resumeReports()).some((report) => report.verdict !== "accepted")).toBe(false);
    const monthAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    fs.utimesSync(file, monthAgo, monthAgo);

    const resumed = await first.resume();
    await expect(resumed).toHaveTitle(/^second$/, { timeout: 60000 });
    const [back] = await box.untilWithLog(async () => {
      const browsers = await box.browsers();
      return browsers.length === 1 && browsers[0].tabs.length === 3 && browsers;
    }, "the resumed browser to list three tabs");
    expect(back.tabs.map((tab) => [path.basename(new URL(tab.url).pathname), tab.active])).toEqual([
      ["first.html", false],
      ["second.html", true],
      ["third.html", false],
    ]);
    await resumed.press("ctrl+tab");
    await expect(resumed).toHaveTitle(/^docs$/);
    await resumed.screenshot();
    await resumed.press("ctrl+shift+tab");
    await expect(resumed).toHaveTitle(/^second$/);

    await resumed.press("ctrl+q");
    await expectRestored(resumed, expect);
    await expect(resumed).not.toHaveResumeRecord();
    expect((await resumed.resumeReports()).at(-1).verdict).toBe("cleared");
    expect(savedSessions(home)).toEqual([]);
  } finally {
    await box.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a daemon stopped by a signal keeps the tabs and the terminal's resume command", async ({ launch }) => {
  const home = fs.mkdtempSync("/tmp/tb-home-");
  const box = sandbox({}, { home });
  try {
    const term = box.run(launch, ["node", CLI, "open", FIRST], RESUMING);
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    const [browser] = await box.browsers();
    await expect(term).toHaveResumeRecord();
    await until(() => savedSessions(home).length === 1, "saved tabs");
    process.kill(browser.pid, "SIGTERM");
    await box.untilWithLog(() => !alive(browser.pid), "the daemon to exit");
    expect(savedSessions(home).length).toBe(1);
    expect((await term.resumeReports()).some((report) => report.verdict === "cleared")).toBe(false);
  } finally {
    await box.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a browser started without a resume terminal saves nothing", async ({ launch }) => {
  const box = sandbox();
  try {
    const term = box.open(launch, [FIRST]);
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    expect(savedSessions(term.home)).toEqual([]);
    await term.press("ctrl+q");
    await expectRestored(term, expect);
  } finally {
    await box.cleanup();
  }
});
