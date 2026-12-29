import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { AGENT, alive, page, sandbox, until } from "./harness.mjs";

const AGENT_PAGE = page("agent.html");
const SECOND = page("second.html");

function agentDaemon(box, key) {
  const appDir = fs.readdirSync(box.dir).find((name) => name.startsWith("terminal-browser"));
  return Number(fs.readFileSync(path.join(box.dir, appDir, `tb-${key}.pid`), "utf8"));
}

// fixme: placeholder copy
const NAME = "an agent snapshots, fills, clicks, reads and screenshots an open browser through terminal-browser action";
// fixme: placeholder copy
const SKIPPED = `${NAME} (skipped: no agent-browser; run scripts/agent-browser.sh or set TERMINAL_BROWSER_AGENT)`;

(AGENT ? test : test.skip)(AGENT ? NAME : SKIPPED, async ({ launch }) => {
  const box = sandbox();
  const shot = path.join(box.dir, "agent.png");
  try {
    const term = box.open(launch, [AGENT_PAGE]);
    await expect(term).toHaveTitle(/^agent$/, { timeout: 60000 });
    const [{ key }] = await box.browsers();
    const action = (...args) => box.cli(["action", "--browser", key, "--", ...args], { TERMINAL_BROWSER_AGENT: AGENT });

    const snapshot = await action("snapshot", "-i");
    const ref = (pattern) => {
      const found = snapshot.match(pattern);
      // fixme: placeholder copy
      if (!found) throw new Error(`expected ${pattern} in the snapshot:\n${snapshot}`);
      return `@${found[1]}`;
    };
    const agentPid = agentDaemon(box, key);
    expect(alive(agentPid)).toBe(true);
    const nameBox = ref(/textbox "Name" \[ref=(e\d+)\]/);
    const greet = ref(/button "Greet" \[ref=(e\d+)\]/);

    await action("fill", nameBox, "Rob");
    await expect(term).toHaveTitle(/^name:Rob$/);

    await action("click", greet);
    await expect(term).toHaveTitle(/^hello Rob$/);
    expect((await action("get", "text", "#greeting")).trim()).toBe("hello Rob");
    expect((await action("get", "title")).trim()).toBe("hello Rob");
    expect((await action("get", "url")).trim()).toBe(`file://${AGENT_PAGE}`);

    expect((await action("eval", "document.title = 'from eval'; 6 * 7")).trim()).toBe("42");
    await expect(term).toHaveTitle(/^from eval$/);

    await action("screenshot", shot);
    expect(readPng(shot).hex(0.5, 0.9)).toBe("#224466");

    await action("open", SECOND);
    await expect(term).toHaveTitle(/^second$/);
    const [{ tabs }] = await box.browsers();
    expect(tabs.map((tab) => [tab.title, tab.active])).toEqual([
      ["from eval", false],
      ["second", true],
    ]);

    expect(JSON.parse(await box.cli(["action", "--browser", key, "done"])).key).toBe(key);

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
    await box.untilWithLog(() => !alive(agentPid), "agent-browser to stop when its browser quits");
  } finally {
    await box.cleanup();
  }
});

const FALLBACK_PREFIX = `tb-${os.userInfo().uid}-`;
const fallbackDirs = () => new Set(fs.readdirSync("/tmp").filter((name) => name.startsWith(FALLBACK_PREFIX)));

const LONG_HOMES = [
  { home: "someone-long", usesTmp: false, name: "action works for a user whose home path is too long to hold agent-browser's socket" },
  {
    home: "someone-with-a-long-home",
    usesTmp: true,
    name: "a user whose home path is too long for any socket opens a browser and drives it, with every socket kept in /tmp",
  },
];

for (const { home: homeName, usesTmp, name } of LONG_HOMES) {
  (AGENT ? test : test.skip)(name, async ({ launch }) => {
    const dir = fs.mkdtempSync("/tmp/tb-home-");
    const home = path.join(dir, homeName);
    fs.mkdirSync(home, { recursive: true });
    const box = sandbox({ XDG_RUNTIME_DIR: undefined }, { home });
    const before = fallbackDirs();
    const created = () => [...fallbackDirs()].filter((entry) => !before.has(entry));
    try {
      const term = box.open(launch, [AGENT_PAGE]);
      await expect(term).toHaveTitle(/^agent$/, { timeout: 60000 });
      const [{ key }] = await box.browsers();
      const action = (...args) => box.cli(["action", "--browser", key, "--", ...args], { TERMINAL_BROWSER_AGENT: AGENT });

      await action("fill", "#name", "Rob");
      await expect(term).toHaveTitle(/^name:Rob$/);
      await action("click", "button");
      await expect(term).toHaveTitle(/^hello Rob$/);
      expect((await action("get", "text", "#greeting")).trim()).toBe("hello Rob");
      expect(created().some((entry) => fs.existsSync(path.join("/tmp", entry, "daemon.sock")))).toBe(usesTmp);

      await term.press("ctrl+q");
      await expect(term).toHaveExited({ code: 0 });
    } finally {
      await box.cleanup();
      for (const entry of created()) fs.rmSync(path.join("/tmp", entry), { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, { timeout: 90000 });
}

// fixme: placeholder copy
const LIFETIME = "agent-browser stops when the daemon shuts down, and a killed daemon's agent-browser is stopped by the next daemon";

(AGENT ? test : test.skip)(LIFETIME, async ({ launch }) => {
  const box = sandbox();
  const touch = (key) => box.cli(["action", "--browser", key, "--", "get", "title"], { TERMINAL_BROWSER_AGENT: AGENT });
  try {
    const first = box.open(launch, [AGENT_PAGE]);
    await expect(first).toHaveTitle(/^agent$/, { timeout: 60000 });
    const [{ key: firstKey, pid: firstDaemon }] = await box.browsers();
    await touch(firstKey);
    const orphan = agentDaemon(box, firstKey);

    process.kill(firstDaemon, "SIGKILL");
    await expect(first).toHaveExited();
    expect(alive(orphan)).toBe(true);

    const second = box.open(launch, [SECOND]);
    await expect(second).toHaveTitle(/^second$/, { timeout: 60000 });
    await box.untilWithLog(() => !alive(orphan), "the next daemon to stop the killed daemon's agent-browser");

    const [{ key: secondKey }] = await box.browsers();
    await touch(secondKey);
    const agentPid = agentDaemon(box, secondKey);
    expect(alive(agentPid)).toBe(true);

    expect(await box.cli(["shutdown"])).toBe("daemon stopped, with 1 open\n");
    await expect(second).toHaveExited();
    await box.untilWithLog(() => !alive(agentPid), "agent-browser to stop when the daemon shuts down");
  } finally {
    await box.cleanup();
  }
}, { timeout: 90000 });
