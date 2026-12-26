import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { AGENT, alive, page, sandbox, until } from "./harness.mjs";

const AGENT_PAGE = page("agent.html");
const SECOND = page("second.html");
const GRAB_PAGE = page("grab.html");
const GRAB_SCROLLED_PAGE = page("grab-scrolled.html");
const BUTTON = { col: 50, row: 25 };
const SCROLLED_BUTTON = { x: 300, y: 250 };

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

async function agentBridge() {
  const received = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received.push({ path: request.url, authorization: request.headers.authorization, ...JSON.parse(body) });
      response.writeHead(200).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    next: () => until(() => received.shift(), "the browser to send the selection to the agent"),
    close: () => server.close(),
  };
}

test("send to agent posts the picked element and a screenshot of it to the agent bridge", async ({ launch }) => {
  const bridge = await agentBridge();
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const screen = new Screen(screenSocket);
  let screenshot = null;
  try {
    const term = box.open(launch, [GRAB_PAGE], {
      env: {
        TERMINAL_BROWSER_AGENT_BRIDGE: bridge.url,
        TERMINAL_BROWSER_AGENT_TOKEN: "secret",
        PIXEL_SCREEN_SOCKET: screenSocket,
      },
    });
    await expect(term).toHaveTitle(/^grab off$/, { timeout: 60000 });

    await term.press("ctrl+g");
    await expect(term).toHaveTitle(/^grab on/);
    await term.move(BUTTON);
    await expect(term).toHaveTitle(/^grab on button$/);
    await term.click(BUTTON);
    const sent = await bridge.next();
    screenshot = sent.screenshot;
    expect(sent.path).toBe("/agent-text");
    expect(sent.authorization).toBe("Bearer secret");
    expect(sent.text).toBe("[<button>Pick me</button> selector: html > body > button]");
    expect(readPng(screenshot).hex(0.1, 0.5)).toBe("#ffff00");
    await screen.waitForText("Sent to agent");
    await expect(term).toHaveTitle(/^grab off$/);

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
    bridge.close();
    if (screenshot) fs.rmSync(screenshot, { force: true });
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    await box.cleanup();
  }
});

test("the screenshot sent to the agent shows the picked element on a scrolled and zoomed page", async ({ launch }) => {
  const bridge = await agentBridge();
  const box = sandbox();
  let screenshot = null;
  try {
    const term = box.open(launch, [GRAB_SCROLLED_PAGE], {
      env: { TERMINAL_BROWSER_AGENT_BRIDGE: bridge.url, TERMINAL_BROWSER_AGENT_TOKEN: "secret" },
    });
    await expect(term).toHaveTitle(/^grab off, normal size$/, { timeout: 60000 });
    await term.press("ctrl+=");
    await expect(term).toHaveTitle(/^grab off, zoomed$/);

    await term.press("ctrl+g");
    await expect(term).toHaveTitle(/^grab on/);
    await term.move(SCROLLED_BUTTON);
    await expect(term).toHaveTitle(/^grab on button/);
    await term.click(SCROLLED_BUTTON);
    screenshot = (await bridge.next()).screenshot;

    const png = readPng(screenshot);
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]];
    expect(corners.map(([x, y]) => png.hex(x, y))).toEqual(corners.map(() => "#ff00ff"));
    const insideCorners = [[0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95]];
    expect(insideCorners.map(([x, y]) => png.hex(x, y))).toEqual(insideCorners.map(() => "#ffff00"));

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    bridge.close();
    if (screenshot) fs.rmSync(screenshot, { force: true });
    await box.cleanup();
  }
});
