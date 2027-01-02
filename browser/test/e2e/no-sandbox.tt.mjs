import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { CLI, page, sandbox } from "./harness.mjs";
import { only, openHeadless } from "./headless.mjs";

const AS_ROOT = process.getuid() === 0 ? [] : ["sudo", "-n"];
const ELECTRON = process.env.PIXEL_ELECTRON_APP ?? path.resolve(import.meta.dirname, "../../../pixel/packages/pixel/electron/dist/pixel");
const STAMP = path.resolve(import.meta.dirname, "extensions/stamp");
const rootTest = process.platform === "linux" ? test : test.skip;

function rootBox() {
  const dir = fs.mkdtempSync("/tmp/tb-");
  const shell = (...args) => [...AS_ROOT, "env", `HOME=${dir}`, `XDG_RUNTIME_DIR=${dir}`, `PATH=${process.env.PATH}`, `PIXEL_ELECTRON_APP=${ELECTRON}`, "TERM_PROGRAM=ghostty", "TERM_PROGRAM_VERSION=1.3.0", ...args];
  const command = (...args) => shell("node", CLI, ...args);
  const run = ([program, ...args]) => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return {
    command,
    shell,
    run,
    cli: (...args) => run(command(...args)),
    cleanup() {
      try {
        run(command("shutdown"));
      } catch {}
      run([...AS_ROOT, "rm", "-rf", dir]);
    },
  };
}

rootTest("root is told what --no-sandbox does, and can browse with it", async ({ launch }) => {
  const box = rootBox();
  try {
    const refused = launch(box.command("open", page("first.html")), { cols: 100, rows: 30, isolate: true });
    await expect(refused).toHaveText("Warning: the sandbox keeps websites away");
    await expect(refused).toHaveText("terminal-browser --no-sandbox");
    await expect(refused).toHaveExited({ code: 1 });
    await refused.screenshot({ name: "refused" });

    const term = launch(box.command("--no-sandbox", page("first.html")), { cols: 100, rows: 30, isolate: true, timeout: 30000 });
    await expect(term).toHaveTitle(/^first$/);
    await waitForColor(term, { x: 0.5, y: 0.3 }, "#ff00ff");
    await term.type("hi");
    await expect(term).toHaveTitle(/^typed:hi$/);
    await term.screenshot({ name: "browsing" });
    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    box.cleanup();
  }
});

rootTest("root is told the same when the browser would open in a split", async ({ launch }) => {
  const box = rootBox();
  const socket = `tb-root-${process.pid}`;
  const tmux = (...args) => box.shell("tmux", "-L", socket, ...args);
  const term = launch(tmux("-f", "/dev/null", "new-session", "bash", "--noprofile", "--norc"), { cols: 100, rows: 30, isolate: true, timeout: 30000 });
  try {
    await expect(term).toHaveText("#");
    await term.type(`node ${CLI} open --split right ${page("first.html")}`);
    await term.press("Enter");
    await expect(term).toHaveText("To display graphics inside tmux, passthrough needs to be enabled:");
    await term.press("1");
    await expect(term).toHaveText("Warning: the sandbox keeps websites away", { timeout: 10000 });
    expect(box.run(tmux("list-panes")).trim().split("\n").length).toBe(1);
  } finally {
    try {
      box.run(tmux("kill-server"));
    } catch {}
    box.cleanup();
  }
});

rootTest("content scripts run for root without the sandbox", async ({ launch }) => {
  const box = rootBox();
  try {
    const term = launch(box.command("open", "--no-sandbox", "--load-extension", STAMP, page("first.html")), { cols: 100, rows: 30, isolate: true, timeout: 30000 });
    await expect(term).toHaveTitle(/^first$/);
    await waitForColor(term, { x: 0.05, y: 0.95 }, "#00c853");
  } finally {
    box.cleanup();
  }
});

(process.getuid() === 0 ? test.skip : test)("a browser only opens without the sandbox when --no-sandbox is passed", async ({ launch }) => {
  const box = sandbox();
  const daemon = async () => {
    const { key } = await only(box);
    return execFileSync("ps", ["-ww", "-o", "args=", "-p", key.split("-")[0]], { encoding: "utf8" });
  };
  try {
    await openHeadless(launch, box, ["--no-sandbox", page("first.html")]);
    expect(await daemon()).toContain("--no-sandbox");
    const refused = await box.cli(["--headless", page("second.html")]).then(() => null, (error) => error.message);
    expect(refused).toContain("another browser is open without the sandbox");
    expect((await box.browsers()).length).toBe(1);
    await box.cli(["close", (await only(box)).key]);
    await openHeadless(launch, box, [page("first.html")]);
    expect((await daemon()).includes("--no-sandbox")).toBe(false);
  } finally {
    await box.cleanup();
  }
});
