import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test, expect } from "testingterm";
import { APP_DIR_NAME } from "../../../shared/dist/paths.js";
import { alive, CLI, expectRestored, page, sandbox, until } from "./harness.mjs";

const FIRST = page("first.html");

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
  const state = path.join(box.dir, "state");
  const logs = path.join(state, APP_DIR_NAME, "logs");
  fs.mkdirSync(logs, { recursive: true });
  const log = path.join(logs, "stderr.log");
  // The daemon is started as `sh -c "exec electron ... 2>>stderr.log"`; with a fifo there, it waits until the test reads it.
  execFileSync("mkfifo", [log]);
  let reader = null;
  const readLog = () => {
    reader ??= new net.Socket({ fd: fs.openSync(log, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK) });
    reader.resume();
  };
  try {
    const term = box.run(launch, ["/usr/bin/env", `XDG_STATE_HOME=${state}`, "node", CLI, "open", own]);
    const daemon = await until(() => daemonSpawnedBy(`open ${own}`), "the open command to spawn the daemon", 20000);

    await new Promise((resolve) => setTimeout(resolve, 17000));
    expect(alive(daemon)).toBe(true);
    expect(fs.existsSync(path.join(box.dir, APP_DIR_NAME, "daemon.sock"))).toBe(false);
    readLog();

    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await term.press("ctrl+q");
    await expectRestored(term, expect);
  } finally {
    readLog();
    await box.cleanup();
    reader.destroy();
  }
}, { timeout: 90000 });
