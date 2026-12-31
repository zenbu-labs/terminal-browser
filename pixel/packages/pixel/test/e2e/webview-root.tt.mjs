import path from "node:path";
import { expect, test } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "webview-transparent");
const AS_ROOT = process.getuid() === 0 ? [] : ["sudo", "-n", "-H"];
const TERMINAL = ["env", "TERM_PROGRAM=ghostty", "TERM_PROGRAM_VERSION=1.3.0"];

// fixme: placeholder copy
(process.platform === "linux" ? test : test.skip)("a page renders when the app runs as root", async ({ launch }) => {
  const term = launch([...AS_ROOT, ...TERMINAL, process.execPath, PIXEL, APP], { cols: 100, rows: 30, isolate: true });
  const { padding } = await term.info();
  await expect(term).toHaveColorAt({ x: padding + 90, y: padding + 70 }, "#ff0000", { timeout: 30000 });
  await term.screenshot({ name: "root" });
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
