import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { AGENT, CLI, alive, page, sandbox, until } from "./harness.mjs";

const PAGE = page("headless.html");
const SECOND = page("second.html");
const STAMP = path.resolve(import.meta.dirname, "extensions/stamp");

async function openHeadless(launch, box, args, options = {}) {
  const term = box.run(launch, ["node", CLI, "--headless", ...args], { capabilities: "xterm", ...options });
  await expect(term).toHaveExited({ code: 0 }, { timeout: 60000 });
  await expect(term).toHaveText(/browser id: \S+/);
  const key = (await term.screen()).text.match(/browser id: (\S+)/)[1];
  return {
    key,
    term,
    action: (...command) => box.cli(["action", "--browser", key, "--", ...command], { TERMINAL_BROWSER_AGENT: AGENT }),
    evaluate: async (source) =>
      JSON.parse(await box.cli(["action", "--browser", key, "--", "eval", source], { TERMINAL_BROWSER_AGENT: AGENT })),
  };
}

const only = async (box) => (await box.browsers())[0];
const WITHOUT_DISPLAY = process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
const agentTest = AGENT ? test : test.skip;

test("open fails without graphics and points at --headless", async ({ launch }) => {
  const box = sandbox();
  try {
    const term = box.open(launch, [PAGE], { capabilities: "xterm" });
    await expect(term).toHaveExited({ code: 1 });
    await expect(term).toHaveText("--headless");
  } finally {
    await box.cleanup();
  }
});

test("open without any terminal says so and points at --headless", async () => {
  const box = sandbox();
  const output = path.join(box.dir, "output.txt");
  const code = path.join(box.dir, "code.txt");
  const command = `node '${CLI}' open '${PAGE}' >'${output}' 2>&1 </dev/null; echo $? >'${code}'`;
  // The process that starts it exits, so no terminal is left above the command
  const start = `require("node:child_process").spawn("sh", ["-c", ${JSON.stringify(command)}], { detached: true, stdio: "ignore" }).unref()`;
  try {
    spawnSync(process.execPath, ["-e", start], { env: { ...process.env, ...box.env, HOME: box.dir } });
    await until(() => fs.existsSync(code) && fs.readFileSync(code, "utf8"), "the command to exit");
    expect(fs.readFileSync(code, "utf8")).toBe("1\n");
    expect(fs.readFileSync(output, "utf8")).toContain(
      "Non interactive terminal session detected, could not open browser. To run terminal-browser headlessly, pass --headless to the CLI\n",
    );
  } finally {
    await box.cleanup();
  }
});

agentTest("a headless browser outlives its command and an agent can use it", async ({ launch }) => {
  const box = sandbox();
  const shot = path.join(box.dir, "shot.png");
  try {
    const { key, action, evaluate } = await openHeadless(launch, box, ["--viewport", "1000x700", PAGE]);
    const listed = await only(box);
    expect([listed.key, listed.headless, listed.attached]).toEqual([key, true, false]);

    await action("fill", "input", "Rob");
    expect(await evaluate("document.querySelector('input').value")).toBe("Rob");
    expect(await evaluate("[innerWidth, innerHeight, screen.width, screen.height].join()")).toBe("1000,700,1920,1080");
    expect(await evaluate("[document.visibilityState, document.hasFocus()].join()")).toBe("visible,true");
    expect(await evaluate("[matchMedia('(hover: hover)').matches, matchMedia('(pointer: fine)').matches].join()")).toBe("true,true");
    expect(await evaluate("[navigator.webdriver, /Headless/.test(navigator.userAgent)].join()")).toBe("false,false");
    expect(await evaluate("navigator.languages.includes('c')")).toBe(false);
    if (WITHOUT_DISPLAY) expect(await evaluate("!!document.createElement('canvas').getContext('webgl')")).toBe(true);
    expect(await evaluate("countFrames(500)")).toBeGreaterThan(15);
    await action("screenshot", shot);
    expect(readPng(shot).hex(0.5, 0.9)).toBe("#224466");

    await action("open", SECOND);
    await until(async () => (await only(box)).tabs.some((tab) => tab.title === "second"), "the second tab to load");
  } finally {
    await box.cleanup();
  }
});

agentTest("questions nobody can see do not block a headless page", async ({ launch }) => {
  const box = sandbox();
  try {
    const { evaluate } = await openHeadless(launch, box, [PAGE]);
    expect(await evaluate("String(prompt('name?'))")).toBe("null");
    expect(await evaluate("Notification.requestPermission()")).toBe("denied");
    expect(await evaluate("Notification.permission")).toBe("default");
  } finally {
    await box.cleanup();
  }
});

agentTest("attach shows the running page, and leaving it goes back to headless", async ({ launch }) => {
  const box = sandbox();
  try {
    const { key, action, evaluate } = await openHeadless(launch, box, [PAGE]);
    await action("fill", "input", "kept");
    const loadedAt = await evaluate("loadedAt");
    const size = await evaluate("innerWidth");

    for (const leave of [(term) => term.press("ctrl+q"), (term) => term.close()]) {
      const term = box.run(launch, ["node", CLI, "attach", key]);
      await expect(term).toHaveTitle(/^headless$/, { timeout: 30000 });
      await expect(term).toHaveColorAt({ x: 1000, y: 900 }, "#224466", { tolerance: 4, timeout: 15000 });
      expect((await only(box)).attached).toBe(true);
      expect(await evaluate("innerWidth") === size).toBe(false);

      const second = box.run(launch, ["node", CLI, "attach", key]);
      await expect(second).toHaveExited({ code: 1 });
      await expect(second).toHaveText("already attached");
      const split = await box.cli(["attach", key, "--split", "right"]).then(() => null, (failure) => failure);
      expect(split?.message ?? "it succeeded").toContain("already attached");
      expect((await only(box)).attached).toBe(true);

      await leave(term);
      await until(async () => !(await only(box)).attached, "the browser to go back to headless");
      expect(await evaluate("[document.querySelector('input').value, loadedAt, innerWidth].join()")).toBe(`kept,${loadedAt},${size}`);
      expect(await evaluate("countFrames(500)")).toBeGreaterThan(15);
    }

    const term = box.run(launch, ["node", CLI, "attach", key]);
    await expect(term).toHaveTitle(/^headless$/, { timeout: 30000 });
    expect(await box.cli(["close", key])).toBe(`closed ${key}\n`);
    await expect(term).toHaveExited({ code: 0 });
    expect(await box.browsers()).toEqual([]);
  } finally {
    await box.cleanup();
  }
});

test("attach refuses a browser that is already in a pane, and does not suggest --headless", async ({ launch }) => {
  const box = sandbox();
  try {
    const shown = box.open(launch, [PAGE]);
    await expect(shown).toHaveTitle(/^headless$/, { timeout: 60000 });
    const { key } = await only(box);
    const refused = await box.cli(["attach", key]).then(() => null, (failure) => failure);
    expect(refused?.message ?? "it succeeded").toContain(`could not attach ${key}: ${key} is already opened`);

    const headless = await openHeadless(launch, box, [PAGE]);
    const term = box.run(launch, ["node", CLI, "attach", headless.key], { capabilities: "xterm" });
    await expect(term).toHaveExited({ code: 1 });
    await expect(term).toHaveText("Unsupported terminal");
    expect((await term.screen()).text).not.toContain("--headless");
  } finally {
    await box.cleanup();
  }
});

test("a headless browser nobody uses closes itself", async ({ launch }) => {
  const box = sandbox({ TERMINAL_BROWSER_HEADLESS_IDLE_MS: "1500" });
  try {
    await openHeadless(launch, box, [PAGE]);
    expect((await box.browsers()).length).toBe(1);
    await until(async () => (await box.browsers()).length === 0, "the browser to close");
  } finally {
    await box.cleanup();
  }
});

agentTest("an agent without a terminal opens one, answers a confirm, follows a popup and closes it all", async ({ launch }) => {
  const box = sandbox();
  try {
    await expect(box.run(launch, ["node", CLI, "ls"])).toHaveExited({ code: 0 });
    const opened = await box.cli(["open", "--headless", PAGE]);
    const key = opened.match(/browser id: (\S+)/)[1];
    const agent = { TERMINAL_BROWSER_AGENT: AGENT };
    const action = (...command) => box.cli(["action", "--browser", key, "--", ...command], agent);
    expect(await box.cli(["ls", "--all"])).toContain(`${key}  headless`);

    await action("click", "button");
    expect(await action("dialog", "status")).toContain("sure?");
    await action("dialog", "accept");
    await until(async () => (await only(box)).tabs[0].title === "answered:true", "the page to get the answer");

    await action("eval", `window.open(${JSON.stringify(`file://${SECOND}`)}); 1`);
    await until(async () => (await only(box)).tabs.some((tab) => tab.title === "second"), "the popup to become a tab");

    await action("tab", "close");
    await until(async () => (await only(box)).tabs.length === 1, "one tab to close");
    await action("tab", "close");
    await until(async () => (await only(box)).tabs[0].title !== "headless", "a fresh tab in place of the last one");
    expect(await box.cli(["close", key])).toBe(`closed ${key}\n`);
    expect(await box.browsers()).toEqual([]);
  } finally {
    await box.cleanup();
  }
});

test("flags that need a visible browser, or a headless one, are refused", async ({ launch }) => {
  const box = sandbox();
  try {
    await expect(box.run(launch, ["node", CLI, "ls"])).toHaveExited({ code: 0 });
    for (const [args, message] of [
      [["--headless", "--split", "right", PAGE], "--split cannot be used with --headless"],
      [["--headless", "--viewport", "10x10", PAGE], "invalid --viewport 10x10"],
      [["--headless", PAGE, SECOND], "unexpected"],
      [["open", "--viewport", "800x600", PAGE], "must pass --headless when using --viewport"],
      [["attach"], "no headless browsers running"],
      [["close"], "browser id required"],
      [["close", "1-1"], "1-1"],
    ]) {
      const error = await box.cli(args).then(() => null, (failure) => failure);
      expect(error?.message ?? "it succeeded").toContain(message);
    }
    expect(await box.browsers()).toEqual([]);
  } finally {
    await box.cleanup();
  }
});

test("using a headless browser or showing it keeps it from closing itself", async ({ launch }) => {
  const idle = 8000;
  const box = sandbox({ TERMINAL_BROWSER_HEADLESS_IDLE_MS: String(idle) });
  try {
    const { key } = await openHeadless(launch, box, [PAGE]);
    const opened = Date.now();
    while (Date.now() - opened < idle + 1000) {
      await box.cli(["new-tab", "--browser", key, SECOND]);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const term = box.run(launch, ["node", CLI, "attach", key]);
    await expect(term).toHaveTitle(/^second$/, { timeout: 30000 });
    await new Promise((resolve) => setTimeout(resolve, idle + 1000));
    expect((await only(box)).attached).toBe(true);
    await term.press("ctrl+q");
    await until(async () => (await box.browsers()).length === 0, "the browser to close once it is left alone");
  } finally {
    await box.cleanup();
  }
});

test("new-tab without a key never lands in a browser nobody can see, or one shown in another pane", async ({ launch }) => {
  const box = sandbox();
  try {
    const shell = box.run(launch, ["bash", "--noprofile", "--norc"], { capabilities: "xterm" });
    await shell.type(`node '${CLI}' --headless '${PAGE}'\n`);
    await expect(shell).toHaveText(/browser id: \S+/, { timeout: 60000 });
    const newTab = async (round) => {
      await shell.type(`clear; node '${CLI}' new-tab '${SECOND}'; echo round-${round}:$?\n`);
      await expect(shell).toHaveText(`round-${round}:1`);
      expect((await only(box)).tabs.length).toBe(1);
    };
    await newTab(1);
    const term = box.run(launch, ["node", CLI, "attach", (await only(box)).key]);
    await expect(term).toHaveTitle(/^headless$/, { timeout: 30000 });
    await newTab(2);
  } finally {
    await box.cleanup();
  }
});

agentTest("extensions run on a headless page, stay when it is attached and left, and a page can close itself", async ({ launch }) => {
  const box = sandbox();
  try {
    await expect(box.run(launch, ["node", CLI, "ls"])).toHaveExited({ code: 0 });
    await box.cli(["extensions", "load", STAMP]);
    const { key, evaluate, action } = await openHeadless(launch, box, [PAGE]);
    const stamped = () => evaluate("!!document.querySelector('#stamped')");
    await until(stamped, "the extension to stamp the headless page");

    const term = box.run(launch, ["node", CLI, "attach", key]);
    await expect(term).toHaveTitle(/^headless$/, { timeout: 30000 });
    await expect(term).toHaveColorAt({ x: 200, y: 970 }, "#00c853", { tolerance: 6, timeout: 15000 });
    await term.press("ctrl+q");
    await until(async () => !(await only(box)).attached, "the browser to go back to headless");
    expect(await stamped()).toBe(true);

    await action("open", SECOND);
    await until(async () => (await only(box)).tabs.some((tab) => tab.title === "second"), "the second tab to load");
    await until(stamped, "the extension to stamp the second page");
    const before = (await only(box)).tabs.length;
    await action("eval", "setTimeout(() => window.close(), 200); 1");
    await until(async () => {
      const { tabs } = await only(box);
      return tabs.length === Math.max(1, before - 1) && !tabs.some((tab) => tab.title === "second");
    }, "the page to close its tab");
  } finally {
    await box.cleanup();
  }
});

agentTest("a prompt left open when its pane is closed is dismissed", async ({ launch }) => {
  const box = sandbox();
  try {
    const { key, action } = await openHeadless(launch, box, [PAGE]);
    const term = box.run(launch, ["node", CLI, "attach", key]);
    await expect(term).toHaveTitle(/^headless$/, { timeout: 30000 });
    await action("eval", "setTimeout(() => { document.title = 'asking'; document.title = `prompted:${prompt('name?')}`; }, 1000); 1");
    await expect(term).toHaveTitle(/^asking$/);
    await term.press("ctrl+q");
    await until(async () => (await only(box)).tabs[0].title === "prompted:null", "the page to carry on");
  } finally {
    await box.cleanup();
  }
});

test("a headless browser over ssh keeps its tunnel until it closes", async ({ launch }) => {
  const box = sandbox();
  const bin = path.join(box.dir, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(path.resolve(import.meta.dirname, "fake-ssh.mjs"), path.join(bin, "ssh"));
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_SSH_LOG: path.join(box.dir, "ssh.log") };
  const tunnels = () => fs.readFileSync(env.FAKE_SSH_LOG, "utf8").trim().split("\n").map(Number);
  const open = async (url) => (await box.cli(["--headless", "--ssh", "dev@box.test", url], env)).match(/browser id: (\S+)/)[1];
  const loaded = (key, title) =>
    until(async () => (await box.browsers()).find((browser) => browser.key === key).tabs.at(-1).title === title, `${title} to load`);
  try {
    await expect(box.run(launch, ["node", CLI, "ls"])).toHaveExited({ code: 0 });
    const first = await open("http://box.test/first");
    await loaded(first, "over ssh: /first");
    const second = await open("http://box.test/second");
    await loaded(second, "over ssh: /second");
    await box.cli(["close", second], env);
    await box.cli(["new-tab", "--browser", first, "http://box.test/later"], env);
    await loaded(first, "over ssh: /later");
    await box.cli(["close", first], env);
    await until(() => !tunnels().some(alive), "the tunnels to close with the last browser");

    await loaded(await open("http://box.test/third"), "over ssh: /third");
    expect(tunnels().filter(alive).length).toBe(1);
    await box.cli(["shutdown"], env);
    await until(() => !tunnels().some(alive), "the tunnel to close with the daemon");
  } finally {
    await box.cleanup();
  }
});
