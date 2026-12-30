import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { alive, CLI, expectRestored, page, sandbox, until } from "./harness.mjs";

const FIRST = page("first.html");
const SECOND = page("second.html");
const THIRD = page("third.html");

const shape = (browser) => ({
  key: browser.key,
  tabs: browser.tabs.map((tab) => [tab.id, path.basename(new URL(tab.url).pathname), tab.active]),
});
const byKey = (browsers) => browsers.map(shape).sort((a, b) => a.key.localeCompare(b.key));

async function reopened(box, before) {
  return box.untilWithLog(async () => {
    const browsers = await box.browsers();
    return browsers.length === before.length && browsers.every((browser) => browser.pid !== before[0].pid) && browsers;
  }, `${before.length} browsers in a new process`);
}

test("a reload restarts the browser process and every pane keeps its tabs, tab ids and browser id", async ({ launch }) => {
  const box = sandbox();
  try {
    const left = box.open(launch, [FIRST], { record: true });
    await expect(left).toHaveTitle(/^first$/, { timeout: 60000 });
    const [one] = await box.browsers();
    await box.cli(["new-tab", "--browser", one.key, SECOND]);
    await expect(left).toHaveTitle(/^second$/);
    await box.cli(["new-tab", "--browser", one.key, THIRD]);
    await expect(left).toHaveTitle(/^third$/);
    const first = one.tabs[0].id;
    await left.press("ctrl+shift+tab");
    await expect(left).toHaveTitle(/^second$/);
    const right = box.open(launch, [THIRD]);
    await expect(right).toHaveTitle(/^third$/);
    const before = await box.untilWithLog(async () => {
      const browsers = await box.browsers();
      return browsers.length === 2 && browsers.some((browser) => browser.tabs.find((tab) => tab.active)?.url.endsWith("second.html")) && browsers;
    }, "both browsers to be listed");
    const panes = [(await left.info()).programPid, (await right.info()).programPid];

    const reloaded = box.cli(["reload"]);
    await expect(left).toHaveText("Reloading terminal-browser…");
    expect((await left.screen()).altScreen).toBe(true);
    await left.screenshot();
    expect(await reloaded).toContain("reloaded 2 open browsers");
    const after = await reopened(box, before);
    expect(alive(before[0].pid)).toBe(false);
    expect(new Set(after.map((browser) => browser.pid)).size).toBe(1);
    expect(byKey(after)).toEqual(byKey(before));
    expect(after.find((browser) => browser.key === one.key).tabs[0].id).toBe(first);
    expect([(await left.info()).programPid, (await right.info()).programPid]).toEqual(panes);
    expect(fs.readdirSync(path.join(box.dir, "appdata")).length).toBe(1);

    await expect(left).toHaveTitle(/^second$/);
    await expect(right).toHaveTitle(/^third$/);
    await right.screenshot();
    await left.press("ctrl+shift+tab");
    await expect(left).toHaveTitle(/^first$/);
    await left.type("hi");
    await expect(left).toHaveTitle(/^typed:hi$/);
    await left.press("ctrl+q");
    await expectRestored(left, expect);
    await right.press("ctrl+q");
    await expectRestored(right, expect);
  } finally {
    await box.cleanup();
  }
});

test("the shell never shows through during a reload, and is as it was left after quitting", async ({ launch }) => {
  const box = sandbox();
  try {
    const term = box.run(launch, ["sh", "-c", 'echo "shell before"; "$@"; echo "shell after"', "sh", "node", CLI, "open", FIRST], { env: { NODE_NO_WARNINGS: "1" } });
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    const [{ pid }] = await box.browsers();
    const { frames } = await term.frames(async () => {
      await box.cli(["reload"]);
      await box.untilWithLog(async () => {
        const [browser] = await box.browsers();
        return browser && browser.pid !== pid && browser.tabs[0].title === "first";
      }, "the browser to come back");
    });
    expect(frames.some((frame) => frame.text.includes("Reloading terminal-browser…"))).toBe(true);
    const shown = frames.map((frame) => frame.text.includes("shell before"));
    const held = frames.findIndex((frame) => frame.text.includes("Reloading terminal-browser…"));
    expect(shown.slice(held).includes(true)).toBe(false);
    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
    expect((await term.text()).trim().split(/\n+/)).toEqual(["shell before", "shell after"]);
  } finally {
    await box.cleanup();
  }
});

test("a reload reopens a headless browser under the same id and the pane attached to it", async ({ launch }) => {
  const box = sandbox();
  try {
    const opened = box.open(launch, [FIRST, "--headless"]);
    await expect(opened).toHaveExited({ code: 0, timeout: 60000 });
    const [headless] = await box.browsers();
    await box.cli(["new-tab", "--browser", headless.key, SECOND]);
    const viewer = box.run(launch, ["node", CLI, "attach", headless.key]);
    await expect(viewer).toHaveTitle(/^second$/, { timeout: 60000 });
    const before = await box.browsers();

    expect(await box.cli(["reload"])).toContain("reloaded 1 open browser");
    const after = await reopened(box, before);
    expect(byKey(after)).toEqual(byKey(before));
    await box.untilWithLog(async () => (await box.browsers())[0].attached, "the pane to attach again");
    await expect(viewer).toHaveTitle(/^second$/);
    await viewer.press("ctrl+q");
    await expectRestored(viewer, expect);
    expect((await box.browsers()).length).toBe(1);
  } finally {
    await box.cleanup();
  }
});

test("browsers opened while a reload is running wait for it, and nothing is lost", async ({ launch }) => {
  const box = sandbox();
  try {
    const opened = box.open(launch, [FIRST, "--headless"]);
    await expect(opened).toHaveExited({ code: 0, timeout: 60000 });
    const pane = box.open(launch, [SECOND]);
    await expect(pane).toHaveTitle(/^second$/);
    const before = await box.browsers();
    const reload = box.cli(["reload"]);
    const socket = fs.readdirSync(box.dir).map((name) => path.join(box.dir, name, "daemon.sock")).find((file) => fs.existsSync(file));
    await until(() => !fs.existsSync(socket) || !alive(before[0].pid), "the reload to start");
    const late = [box.open(launch, [THIRD]), box.open(launch, [THIRD])];
    for (const term of late) await expect(term).toHaveTitle(/^third$/, { timeout: 60000 });
    await reload;
    await expect(pane).toHaveTitle(/^second$/);
    const after = await box.untilWithLog(async () => {
      const browsers = await box.browsers();
      return browsers.length === 4 && browsers;
    }, "all four browsers");
    const keys = after.map((browser) => browser.key);
    for (const { key } of before) expect(keys.includes(key)).toBe(true);
    expect(new Set(after.map((browser) => browser.pid)).size).toBe(1);
    expect(fs.readdirSync(path.join(box.dir, "appdata")).length).toBe(1);
  } finally {
    await box.cleanup();
  }
});

test("panes started with different debug settings all come back from a reload", async ({ launch }) => {
  const box = sandbox();
  try {
    const terms = [];
    for (const name of ["a", "b", "c", "d"]) {
      const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: path.join(box.dir, `${name}.sock`) } });
      await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
      terms.push(term);
    }
    const before = await box.browsers();
    await box.cli(["reload"]);
    const after = await reopened(box, before);
    expect(byKey(after)).toEqual(byKey(before));
    for (const term of terms) expect((await term.info()).exited ?? false).toBe(false);
  } finally {
    await box.cleanup();
  }
});

test("closing a pane during a reload does not bring its browser back", async ({ launch }) => {
  const box = sandbox();
  try {
    const kept = box.open(launch, [FIRST]);
    await expect(kept).toHaveTitle(/^first$/, { timeout: 60000 });
    const closed = box.open(launch, [SECOND]);
    await expect(closed).toHaveTitle(/^second$/);
    const [{ pid }] = await box.browsers();
    const reload = box.cli(["reload"]);
    await until(() => !alive(pid), "the old browser process to exit");
    await closed.close();
    await reload;
    await box.untilWithLog(async () => {
      const browsers = await box.browsers();
      return browsers.length === 1 && browsers[0].tabs[0].url.endsWith("first.html");
    }, "only the open pane to come back");
    await expect(kept).toHaveTitle(/^first$/);
  } finally {
    await box.cleanup();
  }
});

test("reload with nothing open says so", async ({ launch }) => {
  const box = sandbox();
  try {
    const term = box.run(launch, ["node", CLI, "reload"]);
    await expect(term).toHaveText("no browsers are open");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    await box.cleanup();
  }
});
