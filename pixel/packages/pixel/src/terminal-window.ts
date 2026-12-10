import { execFileSync } from "node:child_process";

import type { Rect } from "./scale";

const run = (command: string, args: string[]) =>
  execFileSync(command, args, { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] });

const FRONTMOST_WINDOW = `
ObjC.import("CoreGraphics");
function run(pids) {
  const owners = pids.map(Number);
  const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0)));
  for (const window of windows) {
    if (window.kCGWindowLayer !== 0 || !owners.includes(window.kCGWindowOwnerPID)) continue;
    const b = window.kCGWindowBounds;
    return [b.X, b.Y, b.Width, b.Height].join(" ");
  }
  return "";
}
`;

export function terminalWindowBounds(): Rect | null {
  if (process.platform !== "darwin") return null;
  try {
    const ancestors = processAncestors(run("ps", ["-axo", "pid=,ppid="]), process.pid);
    const stdout = run("osascript", ["-l", "JavaScript", "-e", FRONTMOST_WINDOW, ...ancestors.map(String)]);
    const [x, y, width, height] = stdout.trim().split(" ").map(Number);
    return width > 0 && height > 0 ? { x, y, width, height } : null;
  } catch {
    return null;
  }
}

function processAncestors(table: string, pid: number): number[] {
  const parents = new Map<number, number>();
  for (const line of table.split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child) parents.set(child, parent);
  }
  const ancestors: number[] = [];
  for (let at = parents.get(pid); at && at > 1 && !ancestors.includes(at); at = parents.get(at)) {
    ancestors.push(at);
  }
  return ancestors;
}
