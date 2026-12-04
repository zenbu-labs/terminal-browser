const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const CLI = path.resolve(__dirname, "..", "dist", "main.js");
const PIXEL_BIN = path.resolve(
  __dirname,
  "..",
  "..",
  "pixel",
  "packages",
  "pixel",
  "electron",
  "dist",
  ...(process.platform === "darwin" ? ["Electron.app", "Contents", "MacOS", "pixel"] : ["pixel"]),
);

const skip = fs.existsSync(PIXEL_BIN) ? false : `no Electron at ${PIXEL_BIN}`;

const PTY_DRIVER = `
import fcntl, json, os, pty, select, signal, struct, subprocess, sys, tempfile, termios, time

spec = json.loads(sys.argv[1])
cli = spec["cli"]
action = spec["action"]

with tempfile.TemporaryDirectory(prefix="tb-pty-test-") as tmp:
    master, slave = pty.openpty()
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 800, 480))
    # Keep a slave handle open so the kernel preserves termios after the child exits, just like a shell.
    keep_slave = os.dup(slave)
    env = {
        "PATH": os.environ["PATH"],
        "HOME": tmp,
        "XDG_DATA_HOME": os.path.join(tmp, "data"),
        "XDG_STATE_HOME": os.path.join(tmp, "state"),
        "XDG_CACHE_HOME": os.path.join(tmp, "cache"),
        "XDG_RUNTIME_DIR": os.path.join(tmp, "run"),
        "TERMINAL_BROWSER_CONFIG_DIR": os.path.join(tmp, "config"),
        "TERM": "xterm-kitty",
        "TERMINAL_BROWSER_DISABLE_GPU": "1",
    }
    os.makedirs(env["XDG_RUNTIME_DIR"], exist_ok=True)
    proc = subprocess.Popen(
        [spec["node"], cli, "open", "about:blank"],
        stdin=slave,
        stdout=slave,
        stderr=slave,
        env=env,
        close_fds=True,
        start_new_session=True,
    )
    os.close(slave)

    out = bytearray()
    replied_probe = False
    replied_kitty_kb = False
    entered_modes = False

    def pump(timeout=0.05):
        global replied_probe, replied_kitty_kb, entered_modes
        r, _, _ = select.select([master], [], [], timeout)
        if master not in r:
            return False
        try:
            chunk = os.read(master, 65536)
        except OSError:
            return False
        if not chunk:
            return False
        out.extend(chunk)
        if not replied_probe and b"Gi=4207," in out and b"\\x1b[c" in out:
            os.write(master, b"\\x1b_Gi=4207;OK\\x1b\\\\\\x1b[?62;22c")
            replied_probe = True
        if not replied_kitty_kb and b"\\x1b[?u" in out:
            os.write(master, b"\\x1b[?1u")
            replied_kitty_kb = True
        if not entered_modes and b"\\x1b[>27u" in out and b"\\x1b[?2048h" in out:
            entered_modes = True
        return True

    deadline = time.time() + 20
    while time.time() < deadline and not entered_modes:
        if proc.poll() is not None:
            break
        pump(0.1)

    t_end = time.time() + 0.3
    while time.time() < t_end:
        pump(0.05)

    if not entered_modes:
        proc.kill()
        proc.wait(timeout=5)
        os.close(keep_slave)
        os.close(master)
        sys.stderr.write("failed to enter modes: " + repr(bytes(out[-500:])) + "\\n")
        sys.exit(2)

    ls = subprocess.run([spec["node"], cli, "ls", "--all", "--json"], env=env, capture_output=True, text=True, timeout=10)
    browsers = json.loads(ls.stdout)["browsers"]
    daemon_pid = browsers[0]["pid"] if browsers else None
    action_out = ""

    if action == "shutdown":
        shut = subprocess.run([spec["node"], cli, "shutdown"], env=env, capture_output=True, text=True, timeout=10)
        action_out = shut.stdout
    elif action == "sigkill_daemon":
        os.kill(daemon_pid, signal.SIGKILL)
    elif action in ("sigterm_view", "sighup_view"):
        if spec.get("freeze_daemon") and daemon_pid:
            os.kill(daemon_pid, signal.SIGSTOP)
        os.kill(proc.pid, signal.SIGTERM if action == "sigterm_view" else signal.SIGHUP)

    wait_end = time.time() + 8
    while time.time() < wait_end and proc.poll() is None:
        pump(0.05)

    drain_end = time.time() + 0.3
    while time.time() < drain_end:
        pump(0.05)

    timed_out = proc.poll() is None
    if timed_out:
        proc.kill()
    view_rc = proc.wait(timeout=5)
    if spec.get("freeze_daemon") and daemon_pid:
        try:
            os.kill(daemon_pid, signal.SIGKILL)
        except OSError:
            pass
    elif daemon_pid and action != "shutdown":
        try:
            os.kill(daemon_pid, signal.SIGTERM)
        except OSError:
            pass

    attrs = termios.tcgetattr(master)
    os.close(keep_slave)
    os.close(master)

    sys.stdout.write(json.dumps({
        "enteredModes": entered_modes,
        "actionOut": action_out,
        "viewExit": view_rc,
        "timedOut": timed_out,
        "termios": {
            "icanon": bool(attrs[3] & termios.ICANON),
            "echo": bool(attrs[3] & termios.ECHO),
            "isig": bool(attrs[3] & termios.ISIG),
        },
        "transcript": out.decode("latin1"),
    }))
`;

function parseTerminalState(transcript) {
  const state = {
    altScreen: false,
    cursorHidden: false,
    mouseAny: false,
    mouseSgr: false,
    mousePixels: false,
    focusEvents: false,
    bracketedPaste: false,
    inBandResize: false,
    kittyKeyboardStack: [],
  };
  const pattern = /\x1b\[\?(\d+)([hl])|\x1b\[>(\d+)u|\x1b\[<(\d*)u/g;
  for (const match of transcript.matchAll(pattern)) {
    if (match[1]) {
      const enabled = match[2] === "h";
      switch (Number(match[1])) {
        case 1049:
          state.altScreen = enabled;
          break;
        case 25:
          state.cursorHidden = !enabled;
          break;
        case 1003:
          state.mouseAny = enabled;
          break;
        case 1006:
          state.mouseSgr = enabled;
          break;
        case 1016:
          state.mousePixels = enabled;
          break;
        case 1004:
          state.focusEvents = enabled;
          break;
        case 2004:
          state.bracketedPaste = enabled;
          break;
        case 2048:
          state.inBandResize = enabled;
          break;
      }
    } else if (match[3]) {
      state.kittyKeyboardStack.push(Number(match[3]));
    } else {
      const count = match[4] ? Number(match[4]) : 1;
      state.kittyKeyboardStack.splice(-count);
    }
  }
  return state;
}

function runPtyScenario(action, extra = {}) {
  const spec = JSON.stringify({ cli: CLI, node: process.execPath, action, ...extra });
  const run = spawnSync("python3", ["-c", PTY_DRIVER, spec], {
    encoding: "utf8",
    timeout: 45_000,
  });
  assert.equal(run.status, 0, run.stderr || `driver exited ${run.status}`);
  return JSON.parse(run.stdout);
}

function assertCleanTerminal(result) {
  assert.equal(result.timedOut, false);
  const state = parseTerminalState(result.transcript);
  assert.deepEqual(state, {
    altScreen: false,
    cursorHidden: false,
    mouseAny: false,
    mouseSgr: false,
    mousePixels: false,
    focusEvents: false,
    bracketedPaste: false,
    inBandResize: false,
    kittyKeyboardStack: [],
  });
  assert.deepEqual(result.termios, { icanon: true, echo: true, isig: true });
}

test("terminal-browser shutdown from outside restores all terminal modes and termios", { skip }, () => {
  const result = runPtyScenario("shutdown");
  assert.match(result.actionOut, /daemon stopped, with 1 open/);
  assert.equal(result.viewExit, 0);
  assertCleanTerminal(result);
});

test("daemon dying abruptly restores all terminal modes and termios", { skip }, () => {
  const result = runPtyScenario("sigkill_daemon");
  assertCleanTerminal(result);
});

test("SIGTERM on the view process restores all terminal modes and termios even if daemon stalls", { skip }, () => {
  const result = runPtyScenario("sigterm_view", { freeze_daemon: true });
  assertCleanTerminal(result);
});

test("SIGHUP on the view process restores all terminal modes and termios even if daemon stalls", { skip }, () => {
  const result = runPtyScenario("sighup_view", { freeze_daemon: true });
  assertCleanTerminal(result);
});
