import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { MAC, page, sandbox, until } from "./harness.mjs";

const LONG = page("long.html");
const SOCKET_NAME = "pixel-native-scroll-1.sock";
const NAME = "browsers in different daemons share one trackpad helper, survive it being killed, and let it exit after the last one quits";

function helpers(tmp) {
  try {
    return execFileSync("pgrep", ["-f", path.join(tmp, SOCKET_NAME)], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

function scrollY(title) {
  const found = title.match(/^scroll:(\d+) /);
  return found ? Number(found[1]) : 0;
}

async function scrolls(term, what) {
  const before = scrollY((await term.screen()).title);
  await term.wheel(before > 0 ? -10 : 10, { col: 50, row: 15 });
  // fixme: placeholder copy
  await until(async () => scrollY((await term.screen()).title) !== before, `${what} to scroll`, 10000);
}

(MAC ? test : test.skip)(MAC ? NAME : `${NAME} (skipped: the helper is macOS only)`, async ({ launch }) => {
  const tmp = fs.mkdtempSync("/tmp/tb-scroll-");
  const isolated = { TMPDIR: tmp, NATIVE_SCROLL_HELPER_IGNORE_INPUT: "1" };
  const first = sandbox(isolated);
  const second = sandbox(isolated);
  try {
    const a = first.open(launch, [LONG]);
    await expect(a).toHaveTitle(/^loaded loads:1 /, { timeout: 60000 });
    // fixme: placeholder copy
    const [helper] = await until(() => helpers(tmp).length === 1 && helpers(tmp), "one helper for the first browser");
    await scrolls(a, "the first browser");

    const b = second.open(launch, [LONG]);
    await expect(b).toHaveTitle(/^loaded loads:1 /, { timeout: 60000 });
    await scrolls(b, "the second browser");
    expect(helpers(tmp)).toEqual([helper]);

    process.kill(helper, "SIGKILL");
    // fixme: placeholder copy
    const [replacement] = await until(() => {
      const now = helpers(tmp);
      return now.length === 1 && now[0] !== helper && now;
    }, "one replacement helper after the first was killed");
    await scrolls(a, "the first browser after the helper was replaced");
    await scrolls(b, "the second browser after the helper was replaced");

    await a.close();
    await first.cleanup();
    await scrolls(b, "the second browser after the first quit");
    expect(helpers(tmp)).toEqual([replacement]);

    await b.close();
    await second.cleanup();
    // fixme: placeholder copy
    await until(() => helpers(tmp).length === 0, "the helper to exit after the last browser quit", 10000);
  } finally {
    await first.cleanup().catch(() => {});
    await second.cleanup().catch(() => {});
    for (const pid of helpers(tmp)) process.kill(pid, "SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
