import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { MAC, alive, expectRestored, page, sandbox, until } from "./harness.mjs";

const FIRST = page("first.html");
const SECOND = page("second.html");
const CLOSE_TAB_KEY = MAC ? "cmd+w" : "ctrl+w";

test("terminals share one daemon, list and drive each other's browsers, and survive each other quitting", async ({ launch }) => {
  const box = sandbox();
  try {
    const first = box.open(launch, [FIRST]);
    await expect(first).toHaveTitle(/^first$/, { timeout: 60000 });

    const second = box.open(launch, [SECOND]);
    await expect(second).toHaveTitle(/^second$/);
    await expect(first).toHaveTitle(/^first$/);

    const listed = await box.browsers();
    expect(listed.length).toBe(2);
    const daemon = listed[0].pid;
    expect(listed[1].pid).toBe(daemon);
    const byUrl = (url) => listed.find((browser) => browser.tabs.some((tab) => tab.url.endsWith(url)));
    const firstKey = byUrl("/first.html").key;
    const secondKey = byUrl("/second.html").key;
    expect(firstKey).not.toBe(secondKey);
    expect(byUrl("/first.html").tabs.map((tab) => tab.title)).toEqual(["first"]);

    const opened = await box.cli(["new-tab", "--browser", firstKey, SECOND]);
    expect(opened).toContain(`in ${firstKey}`);
    await expect(first).toHaveTitle(/^second$/);
    const afterNewTab = (await box.browsers()).find((browser) => browser.key === firstKey);
    expect(afterNewTab.tabs.map((tab) => [tab.title, tab.active])).toEqual([
      ["first", false],
      ["second", true],
    ]);

    await second.press("ctrl+q");
    await expectRestored(second, expect);
    await until(async () => (await box.browsers()).length === 1, "one browser after the second quit");

    await first.press(CLOSE_TAB_KEY);
    await expect(first).toHaveTitle(/^first$/);
    await waitForColor(first, { x: 0.5, y: 0.3 }, "#ff00ff");
    await first.type("ok");
    await expect(first).toHaveTitle(/^typed:ok$/);

    const third = box.open(launch, [SECOND]);
    await expect(third).toHaveTitle(/^second$/);
    expect((await box.browsers()).every((browser) => browser.pid === daemon)).toBe(true);

    const stopped = await box.cli(["shutdown"]);
    expect(stopped).toBe("daemon stopped, with 2 open\n");
    await expectRestored(first, expect);
    await expectRestored(third, expect);
    await box.untilWithLog(() => !alive(daemon), "the daemon process to exit");
    expect(await box.cli(["ls", "--all"])).toBe("no terminal browsers running\n");

    const fresh = box.open(launch, [FIRST]);
    await expect(fresh).toHaveTitle(/^first$/, { timeout: 30000 });
    const restarted = await box.browsers();
    expect(restarted.length).toBe(1);
    expect(restarted[0].pid).not.toBe(daemon);
    await fresh.press("ctrl+q");
    await expectRestored(fresh, expect);
  } finally {
    await box.cleanup();
  }
});

function daemonSpawnedBy(parentCommand) {
  const rows = execFileSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
  const parents = new Set(rows.filter((row) => row.command.includes(parentCommand)).map((row) => row.pid));
  return rows.find((row) => parents.has(row.ppid) && row.command.includes("--daemon"))?.pid;
}

test("a daemon that dies while starting fails the open at once with what it wrote and where its log is", async ({ launch }) => {
  const box = sandbox();
  const broken = path.join(box.dir, "broken-electron");
  fs.writeFileSync(broken, "#!/bin/sh\necho 'pixel: the native module is missing' >&2\nexit 7\n", { mode: 0o755 });
  try {
    const started = Date.now();
    const term = box.open(launch, [FIRST], { env: { PIXEL_ELECTRON_APP: broken } });
    await expect(term).toHaveExited({ code: 1, timeout: 14000 });
    expect(Date.now() - started).toBeLessThan(14000);
    await expect(term).toHaveText("the browser daemon exited with code 7 before it was ready", { scrollback: true });
    await expect(term).toHaveText("pixel: the native module is missing", { scrollback: true });
    await expect(term).toHaveText(/Its log is \S+\/logs\/stderr\.log/, { scrollback: true });
  } finally {
    await box.cleanup();
  }
});

test("a daemon slower to start than the old 15 second limit still opens the browser", async ({ launch }) => {
  const box = sandbox();
  const own = path.join(box.dir, "first.html");
  fs.copyFileSync(FIRST, own);
  let daemon = null;
  try {
    const term = box.open(launch, [own]);
    daemon = await until(() => daemonSpawnedBy(`open ${own}`), "the open command to spawn the daemon", 20000);
    process.kill(daemon, "SIGSTOP");
    const appDir = fs.readdirSync(box.dir).find((name) => name.startsWith("terminal-browser"));
    expect(fs.existsSync(path.join(box.dir, appDir ?? "", "daemon.sock"))).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 17000));
    expect(alive(daemon)).toBe(true);
    process.kill(daemon, "SIGCONT");

    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await term.press("ctrl+q");
    await expectRestored(term, expect);
  } finally {
    if (daemon && alive(daemon)) process.kill(daemon, "SIGCONT");
    await box.cleanup();
  }
}, { timeout: 90000 });
