const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { checkTerminal, detect } = require("../dist/terminal/index.js");

const FIXTURES = path.join(__dirname, "fixtures");

// both draw with ghostty's engine and report ghostty everywhere they can
const GHOSTTY_LOOKALIKE = {
  TERM: "xterm-ghostty",
  TERM_PROGRAM: "ghostty",
  GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources/ghostty",
};
const GHOSTTY_LOOKALIKES = new Set(["cmux", "supacode"]);

/** Answers from recorded output, and remembers what was asked. */
function recorder(exec) {
  const commands = [];
  const run = async (bin, args) => {
    const command = [bin, ...args].join(" ");
    commands.push(command);
    const output = exec[command];
    if (output === undefined) throw new Error(`nothing recorded for: ${command}`);
    return output;
  };
  return { run, commands };
}

for (const file of fs.readdirSync(FIXTURES)) {
  const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURES, file), "utf8"));
  const { env, exec, expect } = fixture;

  test(`${expect.name}: knows which pane it is in`, async () => {
    const { run } = recorder(exec);
    const terminal = detect(env, run);
    assert.equal(terminal?.name, expect.name);
    if (GHOSTTY_LOOKALIKES.has(expect.name)) {
      assert.equal(detect({ ...env, ...GHOSTTY_LOOKALIKE }, run)?.name, expect.name);
    }
    assert.deepEqual(await terminal.getCurrentPane({ tty: null, cwd: "/" }), expect.currentPane);
  });

  test(`${expect.name}: opens a split`, async () => {
    const { run, commands } = recorder(exec);
    const terminal = detect(env, run);
    await terminal.split(expect.split.request);
    assert.deepEqual(commands, expect.split.commands);
  });

  if (expect.pasteKey) {
    test(`${expect.name}: presses ctrl+v as a key, never as pasted text`, async () => {
      const { run, commands } = recorder({ ...exec, ...Object.fromEntries(expect.pasteKey.commands.map((c) => [c, ""])) });
      const terminal = detect(env, run);
      await terminal.pasteKey(expect.currentPane.id);
      assert.deepEqual(commands, expect.pasteKey.commands);
      assert.ok(commands.every((command) => !command.includes("\x1b[200~")));
    });
  }
}

test("an unknown terminal is nobody", () => {
  assert.equal(detect({ TERM: "xterm-256color" }, async () => ""), null);
});

test("vscode draws but cannot open panes", () => {
  const terminal = detect({ TERM_PROGRAM: "vscode" }, async () => "");
  assert.equal(terminal?.name, "vscode");
  assert.equal(terminal?.split, undefined);
});

// there is no tty here, so nothing answers and recognising the terminal is all we have
test("a terminal we know draws when the tty will not say, a stranger does not", async () => {
  const known = await checkTerminal(detect({ TERM_PROGRAM: "vscode" }, async () => ""), {});
  assert.equal(known.graphics, "supported");
  const stranger = await checkTerminal(detect({ TERM: "xterm-256color" }, async () => ""), {});
  assert.equal(stranger.graphics, "unsupported");
});

test("a multiplexer wins over the terminal it runs in", () => {
  const terminal = detect({ TMUX: "/tmp/x,1,0", TERM_PROGRAM: "ghostty" }, async () => "");
  assert.equal(terminal?.name, "tmux");
});

// a terminal opened from ghostty inherits every ghostty variable, and answering "ghostty"
// there sends apple events from the wrong app — which macOS asks the person to allow
test("a pane variable beats the variables the terminal was launched with", () => {
  const terminal = detect(
    {
      TTY7_PANE: "%3",
      TERM: "xterm-ghostty",
      TERM_PROGRAM: "ghostty",
      GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources/ghostty",
    },
    async () => "",
  );
  assert.equal(terminal?.name, "tty7");
});

test("plain ghostty is still ghostty", () => {
  assert.equal(detect(GHOSTTY_LOOKALIKE, async () => "")?.name, "ghostty");
});


function tempHerdrConfig(initialContent) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-cfg-"));
  const configPath = path.join(dir, "config.toml");
  if (initialContent !== null) fs.writeFileSync(configPath, initialContent);
  return configPath;
}

test("herdr prepare enables kitty graphics from a blank config", async () => {
  const configPath = tempHerdrConfig(null);
  const env = { HERDR_PANE_ID: "w1:p1", HERDR_CONFIG_PATH: configPath };
  const { run, commands } = recorder({
    "herdr server reload-config": JSON.stringify({ result: { status: "applied" } }),
  });
  await detect(env, run).prepare();
  assert.equal(fs.readFileSync(configPath, "utf8"), "[experimental]\nkitty_graphics = true\n");
  assert.deepEqual(commands, ["herdr server reload-config"]);
});

test("herdr prepare inserts into an existing experimental table instead of duplicating it", async () => {
  const configPath = tempHerdrConfig(
    "onboarding = false\n\n[experimental]\nreveal_hidden_cursor_for_cjk_ime = true\n",
  );
  const env = { HERDR_PANE_ID: "w1:p1", HERDR_CONFIG_PATH: configPath };
  const { run } = recorder({
    "herdr server reload-config": JSON.stringify({ result: { status: "applied" } }),
  });
  await detect(env, run).prepare();
  const content = fs.readFileSync(configPath, "utf8");
  assert.match(content, /\[experimental\]\nkitty_graphics = true\nreveal_hidden_cursor_for_cjk_ime = true/);
  assert.equal((content.match(/\[experimental\]/g) ?? []).length, 1);
});

test("herdr prepare flips an explicit kitty_graphics = false instead of duplicating the key", async () => {
  const configPath = tempHerdrConfig("[experimental]\nkitty_graphics = false\n");
  const env = { HERDR_PANE_ID: "w1:p1", HERDR_CONFIG_PATH: configPath };
  const { run } = recorder({
    "herdr server reload-config": JSON.stringify({ result: { status: "applied" } }),
  });
  await detect(env, run).prepare();
  assert.equal(fs.readFileSync(configPath, "utf8"), "[experimental]\nkitty_graphics = true\n");
});

test("herdr prepare leaves an already-enabled config alone and never reloads", async () => {
  const configPath = tempHerdrConfig("[experimental]\nkitty_graphics = true\n");
  const env = { HERDR_PANE_ID: "w1:p1", HERDR_CONFIG_PATH: configPath };
  const { run, commands } = recorder({});
  await detect(env, run).prepare();
  assert.deepEqual(commands, []);
});

test("herdr prepare stays silent when herdr itself cannot be run", async () => {
  const configPath = tempHerdrConfig(null);
  const env = { HERDR_PANE_ID: "w1:p1", HERDR_CONFIG_PATH: configPath };
  const run = async () => {
    throw new Error("spawn herdr ENOENT");
  };
  const originalError = console.error;
  const warnings = [];
  console.error = (message) => warnings.push(message);
  try {
    await assert.doesNotReject(detect(env, run).prepare());
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(warnings, []);
});


test("tmux finds the pane touching the given side, across the divider", async () => {
  const listing = "%18\t0\t0\t157\t20\n%19\t0\t22\t157\t41\n%20\t159\t0\t200\t41\n";
  const { run } = recorder({ "tmux list-panes -t %18 -F #{pane_id}\t#{pane_left}\t#{pane_top}\t#{pane_right}\t#{pane_bottom}": listing });
  const terminal = detect({ TMUX: "/tmp/x,1,0", TMUX_PANE: "%18" }, run);
  const from = { id: "%18", tab: "main:@1" };
  assert.deepEqual(await terminal.neighbor(from, "down"), { id: "%19", tab: "main:@1" });
  assert.deepEqual(await terminal.neighbor(from, "right"), { id: "%20", tab: "main:@1" });
  assert.equal(await terminal.neighbor(from, "up"), null);
  assert.equal(await terminal.neighbor(from, "left"), null);
});

test("herdr asks the terminal for the neighbor", async () => {
  const answer = JSON.stringify({ result: { neighbor: { neighbor_pane_id: "wJ:p3", layout: { tab_id: "wJ:t1" } } } });
  const none = JSON.stringify({ result: { neighbor: { neighbor_pane_id: null, layout: { tab_id: "wJ:t1" } } } });
  const { run } = recorder({
    "herdr pane neighbor --pane wJ:p1 --direction right": answer,
    "herdr pane neighbor --pane wJ:p1 --direction left": none,
  });
  const terminal = detect({ HERDR_PANE_ID: "wJ:p1", HERDR_TAB_ID: "wJ:t1", TERM_PROGRAM: "herdr" }, run);
  assert.equal(terminal?.name, "herdr");
  assert.deepEqual(await terminal.neighbor({ id: "wJ:p1", tab: "wJ:t1" }, "right"), { id: "wJ:p3", tab: "wJ:t1" });
  assert.equal(await terminal.neighbor({ id: "wJ:p1", tab: "wJ:t1" }, "left"), null);
});

test("kitty rebuilds pane rectangles from the splits pair tree", async () => {
  const ls = JSON.stringify([{ id: 1, tabs: [{
    id: 7, is_active: true, layout: "splits", enabled_layouts: ["splits"],
    layout_state: { pairs: { horizontal: true, bias: 0.4, one: 10, two: { horizontal: false, one: 11, two: 12 } } },
    groups: [{ id: 10, windows: [100] }, { id: 11, windows: [101] }, { id: 12, windows: [102] }],
    windows: [{ id: 100 }, { id: 101 }, { id: 102 }],
  }] }]);
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "fake-kitten-"));
  fs.writeFileSync(path.join(bin, "kitten"), "#!/bin/sh\n", { mode: 0o755 });
  const { run } = recorder({ [`${path.join(bin, "kitten")} @ ls`]: ls });
  const terminal = detect({ TERM: "xterm-kitty", KITTY_WINDOW_ID: "100", KITTY_PID: "1", PATH: bin }, run);
  const from = { id: "100", tab: "1:7" };
  assert.deepEqual(await terminal.neighbor(from, "right"), { id: "101", tab: "1:7" });
  assert.equal(await terminal.neighbor(from, "left"), null);
  assert.deepEqual(await terminal.neighbor({ id: "102", tab: "1:7" }, "up"), { id: "101", tab: "1:7" });
  assert.deepEqual(await terminal.neighbor({ id: "102", tab: "1:7" }, "left"), { id: "100", tab: "1:7" });
});

test("cmux uses pane frames from the socket and answers with the neighbor's shown surface", async () => {
  const paneList = JSON.stringify({ panes: [
    { id: "pane-a", pixel_frame: { x: 0, y: 0, width: 600, height: 800 } },
    { id: "pane-b", pixel_frame: { x: 604, y: 0, width: 596, height: 400 } },
    { id: "pane-c", pixel_frame: { x: 604, y: 404, width: 596, height: 396 } },
  ] });
  const exec = {
    'cmux rpc pane.list {"workspace_id":"ws-1"} --json --id-format both': paneList,
    "cmux list-pane-surfaces --pane pane-a --json --id-format both": JSON.stringify({ surfaces: [{ id: "s-a", focused: true }] }),
    "cmux list-pane-surfaces --pane pane-b --json --id-format both": JSON.stringify({ surfaces: [{ id: "s-b1" }, { id: "s-b2", focused: true }] }),
    "cmux list-pane-surfaces --pane pane-c --json --id-format both": JSON.stringify({ surfaces: [{ id: "s-c" }] }),
  };
  const { run } = recorder(exec);
  const terminal = detect({ CMUX_SURFACE_ID: "s-a", CMUX_WORKSPACE_ID: "ws-1" }, run);
  assert.equal(terminal?.name, "cmux");
  const from = { id: "s-a", tab: "ws-1" };
  assert.deepEqual(await terminal.neighbor(from, "right"), { id: "s-b2", tab: "ws-1" });
  assert.equal(await terminal.neighbor(from, "left"), null);
  assert.deepEqual(await terminal.neighbor({ id: "s-c", tab: "ws-1" }, "up"), { id: "s-b2", tab: "ws-1" });
  assert.deepEqual(await terminal.neighbor({ id: "s-b1", tab: "ws-1" }, "left"), { id: "s-a", tab: "ws-1" });
});

test("rex reads block rectangles from the window layout tree", async () => {
  const layout = {
    rect: [0, 0, 1, 1],
    split: {
      direction: "horizontal",
      before: { rect: [0, 0, 0.6, 1], block_id: "block:a" },
      after: {
        rect: [0.6, 0, 0.4, 1],
        split: {
          direction: "vertical",
          before: { rect: [0.6, 0, 0.4, 0.5], block_id: "block:b" },
          after: { rect: [0.6, 0.5, 0.4, 0.5], block_id: "block:c" },
        },
      },
    },
  };
  const window = JSON.stringify({ layers: [{ kind: "tiled", layout }, { kind: "floating" }] });
  const { run } = recorder({ "rex window inspect window:1 --json": window });
  const terminal = detect({ TERM_PROGRAM: "rex", REX_BLOCK: "block:a" }, run);
  assert.equal(terminal?.name, "rex");
  const at = (id) => ({ id, tab: "window:1" });
  assert.deepEqual(await terminal.neighbor(at("block:a"), "right"), at("block:b"));
  assert.equal(await terminal.neighbor(at("block:a"), "left"), null);
  assert.deepEqual(await terminal.neighbor(at("block:c"), "up"), at("block:b"));
  assert.deepEqual(await terminal.neighbor(at("block:c"), "left"), at("block:a"));
});

const THURM_ENV = { TERM_PROGRAM: "ghostty", THURM_PANE_ID: "3" };
const thurmPane = (id, pid, alive = true) => ({ id, pid, alive });
const thurmLeaf = (id) => ({ type: "pane", id });
const thurmSplit = (dir, ratio, first, second) => ({ type: "split", dir, ratio, first, second });

test("thurm reads pane rectangles from the tab's split tree", async () => {
  const root = thurmSplit("right", 0.6, thurmLeaf(1), thurmSplit("down", 0.5, thurmLeaf(2), thurmLeaf(3)));
  const layout = JSON.stringify({ windows: [{ tabs: [{ root, floating: [{ id: 4 }] }] }] });
  const { run } = recorder({ "thurm layout --json": layout });
  const terminal = detect(THURM_ENV, run);
  assert.equal(terminal?.name, "thurm");
  const at = (id) => ({ id, tab: "tab:1" });
  assert.deepEqual(await terminal.neighbor(at("1"), "right"), at("2"));
  assert.equal(await terminal.neighbor(at("1"), "left"), null);
  assert.deepEqual(await terminal.neighbor(at("3"), "up"), at("2"));
  assert.deepEqual(await terminal.neighbor(at("3"), "left"), at("1"));
});

test("thurm lists live panes with their tab and tty", async () => {
  const layout = JSON.stringify({
    windows: [{ tabs: [{ root: thurmSplit("left", 0.5, thurmLeaf(7), thurmLeaf(3)) }] }],
    workspaces: [{ tabs: [{ root: thurmLeaf(9) }] }],
  });
  const listed = JSON.stringify([thurmPane(3, 300), thurmPane(7, 700), thurmPane(9, 900), thurmPane(11, 1100, false)]);
  const { run } = recorder({
    "thurm layout --json": layout,
    "thurm list --json": listed,
    "ps -o pid=,tty= -p 300,700,900": "  300 ttys003\n  700 ttys007\n  900 ??\n",
  });
  assert.deepEqual(await detect(THURM_ENV, run).listPanes(), [
    { id: "3", tab: "tab:3", tty: "/dev/ttys003", command: null },
    { id: "7", tab: "tab:3", tty: "/dev/ttys007", command: null },
    { id: "9", tab: "tab:9", tty: null, command: null },
  ]);
});

test("thurm finds a pane in the quick terminal", async () => {
  const { run } = recorder({
    "thurm layout --json": JSON.stringify({ windows: [{ tabs: [{ root: thurmLeaf(1) }] }], quick: { root: thurmLeaf(3) } }),
    "thurm list --json": JSON.stringify([thurmPane(1, 100), thurmPane(3, 300)]),
  });
  assert.deepEqual(await detect(THURM_ENV, run).getCurrentPane(), { id: "3", tab: "tab:3" });
});

test("thurm waits for the layout save when its pane is new", async () => {
  const before = { windows: [{ tabs: [{ root: thurmLeaf(1) }] }] };
  const saved = { windows: [{ tabs: [{ root: thurmSplit("right", 0.5, thurmLeaf(1), thurmLeaf(3)) }] }] };
  let firstRead = null;
  const run = async (bin, args) => {
    const command = [bin, ...args].join(" ");
    if (command === "thurm layout --json") {
      firstRead ??= performance.now();
      return JSON.stringify(performance.now() - firstRead >= 500 ? saved : before);
    }
    if (command === "thurm list --json") return JSON.stringify([thurmPane(1, 100), thurmPane(3, 300)]);
    throw new Error(`nothing recorded for: ${command}`);
  };
  assert.deepEqual(await detect(THURM_ENV, run).getCurrentPane(), { id: "3", tab: "tab:1" });
});

test("thurm gives up on a pane that is not live", async () => {
  const { run } = recorder({
    "thurm layout --json": JSON.stringify({ windows: [{ tabs: [{ root: thurmLeaf(1) }] }] }),
    "thurm list --json": JSON.stringify([thurmPane(1, 100)]),
  });
  assert.equal(await detect(THURM_ENV, run).getCurrentPane(), null);
});

test("thurm sends multi-line text as a bracketed paste and one line as typed", async () => {
  const sent = [];
  const run = async (bin, args, input) => {
    sent.push([[bin, ...args].join(" "), input]);
    return "";
  };
  const terminal = detect(THURM_ENV, run);
  await terminal.sendText("5", "one line");
  await terminal.sendText("5", "two\nlines");
  assert.deepEqual(sent, [
    ["thurm send --pane 5 --no-enter -", "one line"],
    ["thurm send --pane 5 --no-enter --paste -", "two\nlines"],
  ]);
});

test("a Ghostty started from a thurm pane is ghostty, not thurm", () => {
  const env = { ...THURM_ENV, GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources/ghostty" };
  assert.equal(detect(env, async () => "")?.name, "ghostty");
});

const GHOSTTY_ENV = {
  TERM: "xterm-ghostty",
  TERM_PROGRAM: "ghostty",
  TERM_PROGRAM_VERSION: "1.3.1",
  GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources/ghostty",
};
const onMac = { skip: process.platform !== "darwin" };
const GHOSTTY_BIN = "/Applications/Ghostty.app/Contents/MacOS/ghostty";
const FORKY_BIN = "/Applications/Forky.app/Contents/MacOS/ghostty";
const processTable = (rows) => rows.map((row) => row.join(" ")).join("\n") + "\n";

// a test process lives under whatever launched node, so the pretend ghostty is grafted
// in as our own parent to get a shell -> ghostty ancestry without knowing the real tree
test("ghostty scripts the instance this shell runs inside, not the newest one", onMac, async () => {
  const { run, commands } = recorder({
    "ps -axo pid=,ppid=,tty=,command=": processTable([
      [process.pid, process.ppid, "ttys001", "node test"],
      [process.ppid, 1, "??", FORKY_BIN],
      [9001, 1, "??", GHOSTTY_BIN],
      [9002, 1, "??", `${GHOSTTY_BIN} -e sh -c python3 probe.py`],
    ]),
    [`osascript -l JavaScript - ${process.ppid} list`]: "w1\tt1\tAAAA\t\t\t/Users/me\n",
  });
  const terminal = detect(GHOSTTY_ENV, run);
  assert.deepEqual(await terminal.listPanes(), [
    { id: "AAAA", tab: "w1:t1", tty: null, command: null },
  ]);
  assert.ok(commands.includes(`osascript -l JavaScript - ${process.ppid} list`));
  assert.ok(!commands.includes("osascript -l JavaScript - 9001 list"));
  assert.ok(!commands.includes("osascript -l JavaScript - 9002 list"));
});

test("ghostty falls back to the only instance when this shell is not inside one", onMac, async () => {
  const { run, commands } = recorder({
    "ps -axo pid=,ppid=,tty=,command=": processTable([
      [process.pid, 1, "ttys001", "node test"],
      [7000, 1, "??", GHOSTTY_BIN],
    ]),
    "osascript -l JavaScript - 7000 list": "w1\tt1\tAAAA\t\t\t/Users/me\n",
  });
  await detect(GHOSTTY_ENV, run).listPanes();
  assert.ok(commands.includes("osascript -l JavaScript - 7000 list"));
});

test("ghostty finds the instance through the caller tty when ancestry does not reach one", onMac, async () => {
  const { run, commands } = recorder({
    "ps -axo pid=,ppid=,tty=,command=": processTable([
      [process.pid, 1, "??", "node daemon"],
      [7000, 1, "??", GHOSTTY_BIN],
      [7001, 7000, "ttys009", "login"],
      [7002, 7001, "ttys009", "-zsh"],
      [8000, 1, "??", `${GHOSTTY_BIN} -e probe`],
    ]),
    "osascript -l JavaScript - 7000 list": "w1\tt1\tAAAA\t\t/dev/ttys009\t/Users/me\n",
  });
  const terminal = detect(GHOSTTY_ENV, run);
  const pane = await terminal.getCurrentPane({ tty: "/dev/ttys009", cwd: "/" });
  assert.deepEqual(pane, { id: "AAAA", tab: "w1:t1", tty: "/dev/ttys009", command: null });
  const panes = await terminal.listPanes({ commands: () => true, tty: "/dev/ttys009" });
  assert.deepEqual(panes, [{ id: "AAAA", tab: "w1:t1", tty: "/dev/ttys009", command: null }]);
  assert.ok(commands.includes("osascript -l JavaScript - 7000 list"));
});

const TWO_TERMINALS = processTable([
  [process.pid, process.ppid, "??", "node daemon"],
  [process.ppid, 1, "??", FORKY_BIN],
  [7000, 1, "??", GHOSTTY_BIN],
  [7001, 7000, "ttys102", "login"],
  [7002, 7001, "ttys102", "terminal-browser open"],
]);

test("ghostty scripts the app that holds the caller tty, not the one the daemon started in", onMac, async () => {
  const { run, commands } = recorder({
    "ps -axo pid=,ppid=,tty=,command=": TWO_TERMINALS,
    "osascript -l JavaScript - 7000 list": "w1\tt1\tAAAA\t\t/dev/ttys102\t/Users/me\n",
    "osascript -l JavaScript - 7000 focus AAAA": "ok",
  });
  const terminal = detect(GHOSTTY_ENV, run);
  const pane = await terminal.getCurrentPane({ tty: "/dev/ttys102", cwd: "/" });
  assert.deepEqual(pane, { id: "AAAA", tab: "w1:t1", tty: "/dev/ttys102", command: null });
  await terminal.focusPane("AAAA");
  assert.ok(!commands.some((command) => command.startsWith(`osascript -l JavaScript - ${process.ppid} `)));
});

test("ghostty finds the caller's app even after a request that had no tty", onMac, async () => {
  const { run } = recorder({
    "ps -axo pid=,ppid=,tty=,command=": TWO_TERMINALS,
    [`osascript -l JavaScript - ${process.ppid} list`]: "w9\tt9\tZZZZ\t\t/dev/ttys001\t/Users/me\n",
    "osascript -l JavaScript - 7000 list": "w1\tt1\tAAAA\t\t/dev/ttys102\t/Users/me\n",
    "osascript -l JavaScript - 7000 focus AAAA": "ok",
  });
  const terminal = detect(GHOSTTY_ENV, run);
  assert.equal((await terminal.listPanes())[0].id, "ZZZZ");
  assert.equal((await terminal.getCurrentPane({ tty: "/dev/ttys102", cwd: "/" })).id, "AAAA");
  await terminal.focusPane("AAAA");
});

test("ghostty looks for a marked tty in the app that holds it, not the app asked first", onMac, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-ttys-"));
  const fakeTty = (name) => {
    fs.writeFileSync(path.join(dir, name), "");
    return path.relative("/dev", path.join(dir, name));
  };
  const shell = fakeTty("shell");
  const browser = fakeTty("browser");
  const directory = (tty) => {
    const written = /file:\/\/[^/]*(\/[^\x07]*)\x07/.exec(fs.readFileSync(`/dev/${tty}`, "utf8"));
    return written ? decodeURIComponent(written[1]) : "/work/api";
  };
  const table = processTable([
    [process.pid, 1, "??", "node daemon"],
    [6000, 1, "??", FORKY_BIN],
    [6001, 6000, shell, "login"],
    [7000, 1, "??", GHOSTTY_BIN],
    [7001, 7000, browser, "login"],
  ]);
  const answers = {
    "ps -axo pid=,ppid=,tty=,command=": () => table,
    "osascript -l JavaScript - 6000 list": () => `w1\tt1\tSHELL\t\t\t${directory(shell)}\n`,
    "osascript -l JavaScript - 7000 list": () => `w1\tt1\tBROWSER\t\t\t${directory(browser)}\n`,
  };
  const terminal = detect(GHOSTTY_ENV, async (bin, args) => answers[[bin, ...args].join(" ")]());
  try {
    assert.equal((await terminal.getCurrentPane({ tty: `/dev/${browser}`, cwd: "/work/ui" })).id, "BROWSER");
    assert.equal((await terminal.getCurrentPane({ tty: `/dev/${shell}`, cwd: "/work/ui" })).id, "SHELL");
    assert.equal(directory(shell), "/work/api");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ghostty refuses to guess between instances it cannot connect to this shell", onMac, async () => {
  const { run } = recorder({
    "ps -axo pid=,ppid=,tty=,command=": processTable([
      [process.pid, 1, "ttys001", "node test"],
      [7000, 1, "??", GHOSTTY_BIN],
      [8000, 1, "??", `${GHOSTTY_BIN} -e probe`],
    ]),
  });
  await assert.rejects(detect(GHOSTTY_ENV, run).listPanes(), /2 Ghostty processes.*7000, 8000/);
});

test("ghostty splits through the owning instance with the direction code", onMac, async () => {
  const { run, commands } = recorder({
    [`ps -o pid=,ppid=,command= -p ${process.pid}`]: `${process.pid} ${process.ppid} node test\n`,
    [`ps -o pid=,ppid=,command= -p ${process.ppid}`]: `${process.ppid} 1 ${GHOSTTY_BIN}\n`,
    [`osascript -l JavaScript - ${process.ppid} split AAAA GSrt ${process.cwd()} /bin/sh -c 'pixel open; exit $?'`]: "BBBB",
  });
  await detect(GHOSTTY_ENV, run).split({
    from: { id: "AAAA", tab: "w1:t1" },
    direction: "right",
    command: ["pixel", "open"],
    size: null,
    tty: null,
  });
  assert.deepEqual(commands, [
    `ps -o pid=,ppid=,command= -p ${process.pid}`,
    `ps -o pid=,ppid=,command= -p ${process.ppid}`,
    `osascript -l JavaScript - ${process.ppid} split AAAA GSrt ${process.cwd()} /bin/sh -c 'pixel open; exit $?'`,
  ]);
});

test("ghostty asks the owning instance for a split's neighbor by window and tab", onMac, async () => {
  const { run, commands } = recorder({
    "ps -axo pid=,ppid=,tty=,command=": processTable([
      [process.pid, process.ppid, "ttys001", "node test"],
      [process.ppid, 1, "??", GHOSTTY_BIN],
    ]),
    [`osascript -l JavaScript - ${process.ppid} neighbor w1 t1 AAAA right`]: "BBBB\n",
  });
  const found = await detect(GHOSTTY_ENV, run).neighbor({ id: "AAAA", tab: "w1:t1" }, "right");
  assert.deepEqual(found, { id: "BBBB", tab: "w1:t1" });
  assert.equal(commands.at(-1), `osascript -l JavaScript - ${process.ppid} neighbor w1 t1 AAAA right`);
});

// ssh carries LC_* across, so a shell on another machine says iTerm2 while osascript there
// would have nothing to talk to. ITERM_SESSION_ID stays behind, so it is the honest signal
test("a session reached over ssh from iTerm2 is not iTerm2", () => {
  const env = { LC_TERMINAL: "iTerm2", LC_TERMINAL_VERSION: "3.7b", TERM: "xterm-256color" };
  assert.equal(detect(env, async () => ""), null);
});

test("a terminal launched from iTerm2 keeps its own name", () => {
  const env = { ...GHOSTTY_LOOKALIKE, ITERM_SESSION_ID: "w0t0p0:CLOSED" };
  assert.equal(detect(env, async () => "")?.name, "ghostty");
});

test("iTerm2 trusts the tty over the id the shell inherited", async () => {
  const listed = "23551\t1\tLIVE\t/dev/ttys003\n23551\t2\tOTHER\t/dev/ttys004\n";
  for (const inheritedId of ["CLOSED", "OTHER"]) {
    const env = { TERM_PROGRAM: "iTerm.app", ITERM_SESSION_ID: `w0t0p0:${inheritedId}` };
    const terminal = detect(env, async () => listed);
    assert.deepEqual(await terminal.getCurrentPane({ tty: "/dev/ttys003", cwd: "/" }), {
      id: "LIVE",
      tab: "23551:1",
    });
  }
});

function serveLines(socketPath, onConnection) {
  return new Promise((resolve) => {
    const server = net.createServer(onConnection);
    server.listen(socketPath, () => resolve(server));
  });
}

function herdrFrame(channel, kind, payload) {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, Buffer.from(payload)]);
}

const herdrPane = (id, terminal, weight) => ({
  id,
  type: "block",
  content: { terminal },
  ...(weight === undefined ? {} : { size: { weight } }),
});

async function herdrApp(t, { root, terminals = [], windowOpen = true, TERM = "xterm-256color" }) {
  const dir = fs.mkdtempSync(path.join("/tmp", "herdr-app-"));
  const coreSocket = path.join(dir, "core.sock");
  const commands = [];
  const typed = [];
  const attachments = [];

  const answers = {
    "doc.get": { version: 1, value: { spaces: [{ id: "s1", tabs: [{ id: "tab1", root }, { id: "tab2", root: { id: "tab2", type: "row", children: [herdrPane("p9", "t9")] } }] }] } },
    "terminal.list": { terminals },
  };
  const core = await serveLines(coreSocket, (socket) => {
    let buffer = Buffer.alloc(0);
    let framed = false;
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!framed) {
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        const request = JSON.parse(buffer.subarray(0, end));
        buffer = buffer.subarray(end + 1);
        framed = request.method === "hello";
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result: answers[request.method] ?? {} })}\n`);
      }
      while (buffer.length >= 9 && buffer.length >= 9 + buffer.readUInt32LE(5)) {
        const kind = buffer.readUInt8(4);
        const payload = buffer.subarray(9, 9 + buffer.readUInt32LE(5));
        buffer = buffer.subarray(9 + payload.length);
        if (kind === 0) {
          const { id, params } = JSON.parse(payload);
          attachments.push(params);
          const reply = params.terminal === "gone" ? { error: { message: 'no terminal "gone"' } } : { result: { channel: 7 } };
          const answer = Buffer.concat([herdrFrame(0, 0, JSON.stringify({ id, ...reply })), herdrFrame(7, 0, "the current screen")]);
          socket.write(answer.subarray(0, 12));
          setTimeout(() => socket.write(answer.subarray(12)), 5);
        }
        if (kind === 6) typed.push(payload.toString());
        if (kind === 2) socket.write(herdrFrame(7, 2, ""));
      }
    });
  });
  const app = windowOpen && await serveLines(path.join(dir, "herdr-app.sock"), (socket) => {
    socket.on("data", (line) => {
      const command = JSON.parse(line);
      commands.push([command.do, command.args]);
      socket.end(`${JSON.stringify(command.do === "pane.split" ? { pane: "new", terminal: "t8" } : { ok: true })}\n`);
    });
  });
  t.after(() => {
    core.close();
    if (app) app.close();
    fs.rmSync(dir, { recursive: true });
  });

  const env = { TERM, TERM_PROGRAM: "ghostty", HC_TERMINAL_ID: "t1", HC_TERMINAL_SOCKET: coreSocket, HERDR_APP_HOME: dir };
  const run = async () => " 41 ttys004\n 42 ??\n";
  return { terminal: detect(env, run), env, commands, typed, attachments };
}

const HERDR_ROW = {
  id: "tab1",
  type: "row",
  children: [
    herdrPane("p1", "t1", 0.4),
    { id: "s2", type: "column", size: { weight: 0.6 }, children: [herdrPane("p2", "t2", 0.3), herdrPane("p3", "t3", 0.7)] },
  ],
};

test("the herdr app knows its pane, and finds neighbors from the tab's split tree", async (t) => {
  const { terminal } = await herdrApp(t, { root: HERDR_ROW });
  const from = { id: "t1", tab: "tab1" };
  assert.equal(terminal?.name, "herdr-app");
  assert.deepEqual(await terminal.getCurrentPane({ tty: null, cwd: "/" }), from);
  assert.deepEqual(await terminal.neighbor(from, "right"), { id: "t3", tab: "tab1" });
  assert.deepEqual(await terminal.neighbor({ id: "t3", tab: "tab1" }, "up"), { id: "t2", tab: "tab1" });
  assert.deepEqual(await terminal.neighbor({ id: "t2", tab: "tab1" }, "left"), from);
  assert.equal(await terminal.neighbor(from, "left"), null);
});

test("the herdr app lists panes of every tab with their tty and command", async (t) => {
  const terminals = [
    { address: "t1", pid: 41, foreground: { argv: ["claude", "--resume"] } },
    { address: "t9", pid: 42, foreground: null },
    { address: "t50", pid: 43, foreground: { argv: ["hidden"] } },
  ];
  const { terminal } = await herdrApp(t, { root: { id: "tab1", type: "row", children: [herdrPane("p1", "t1")] }, terminals });
  assert.deepEqual(await terminal.listPanes(), [
    { id: "t1", tab: "tab1", tty: "/dev/ttys004", command: "claude --resume" },
    { id: "t9", tab: "tab2", tty: null, command: null },
  ]);
});

test("the herdr app splits to the left by swapping, and divides the share the pane already had", async (t) => {
  const { terminal, commands } = await herdrApp(t, { root: HERDR_ROW });
  await terminal.split({ from: { id: "t1", tab: "tab1" }, direction: "left", command: ["echo", "a b"], size: 0.75, tty: null });
  assert.deepEqual(commands.map(([name]) => name), ["pane.split", "pane.swap", "layout.resize", "layout.resize"]);
  assert.deepEqual(commands[0][1], { pane: "p1", direction: "right", argv: ["echo", "a b"] });
  assert.deepEqual(commands[1][1], { pane: "new", target: "p1" });
  assert.equal(commands[2][1].id, "new");
  assert.ok(Math.abs(commands[2][1].weight - 0.3) < 1e-9);
  assert.equal(commands[3][1].id, "p1");
  assert.ok(Math.abs(commands[3][1].weight - 0.1) < 1e-9);
});

test("the herdr app gives a split across the row a container of its own to divide", async (t) => {
  const { terminal, commands } = await herdrApp(t, { root: HERDR_ROW });
  await terminal.split({ from: { id: "t1", tab: "tab1" }, direction: "down", command: ["cat"], size: 0.75, tty: null });
  assert.deepEqual(commands, [
    ["pane.split", { pane: "p1", direction: "down", argv: ["cat"] }],
    ["layout.resize", { id: "new", weight: 0.75 }],
    ["layout.resize", { id: "p1", weight: 0.25 }],
  ]);
});

test("the herdr app types text without enter and without resizing the terminal", async (t) => {
  const { terminal, typed, attachments } = await herdrApp(t, { root: HERDR_ROW });
  await terminal.sendText("t2", "one line");
  await terminal.sendText("t2", "two\nlines");
  await terminal.pasteKey("t2");
  assert.deepEqual(typed, ["one line", "\x1b[200~two\nlines\x1b[201~", "\x16"]);
  assert.ok(attachments.every(({ terminal, resumed, cols }) => terminal === "t2" && resumed && cols === 1));
  await assert.rejects(terminal.sendText("gone", "x"), /no terminal "gone"/);
});

test("the herdr app says so when its window is closed", async (t) => {
  const { terminal } = await herdrApp(t, { root: HERDR_ROW, windowOpen: false });
  await assert.rejects(terminal.focusPane("t2"), /no Herdr window is open on the computer this pane runs on/);
});

test("tmux in a herdr app pane is tmux, and a terminal started from one keeps its own name", async (t) => {
  const { env } = await herdrApp(t, { root: HERDR_ROW });
  assert.equal(detect({ ...env, TMUX: "/tmp/x,1,0" }, async () => "")?.name, "tmux");
  assert.equal(detect({ ...env, ...GHOSTTY_LOOKALIKE }, async () => "")?.name, "ghostty");
  assert.equal(detect({ ...env, TERM_PROGRAM: "WezTerm", WEZTERM_PANE: "0" }, async () => "")?.name, "wezterm");
  assert.equal(detect({ ...env, TERM_PROGRAM: "iTerm.app", ITERM_SESSION_ID: "w0t0p0:1" }, async () => "")?.name, "iterm2");
  assert.equal(detect({ ...env, TERM: "xterm-kitty", KITTY_WINDOW_ID: "1" }, async () => "")?.name, "kitty");
});
