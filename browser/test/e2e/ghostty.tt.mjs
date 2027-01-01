import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { CLI, MAC, page, sandbox, until } from "./harness.mjs";

const OSASCRIPT = path.resolve(import.meta.dirname, "osascript-ghostty.mjs");
const REGISTER = `
const fs = require("node:fs");
const [file, app, id, tty] = process.argv.slice(1);
fs.writeFileSync(file + ".tmp", JSON.stringify({ app, id, tty }));
fs.renameSync(file + ".tmp", file);
`;

function ghosttyApps(launch) {
  const box = sandbox({
    TERM_PROGRAM: "ghostty",
    TERM_PROGRAM_VERSION: "1.3.1",
    GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources/ghostty",
  });
  const root = path.join(box.dir, "ghostty");
  const bin = path.join(root, "bin");
  for (const name of ["bin", "panes", "splits", "staged"]) fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.symlinkSync(OSASCRIPT, path.join(bin, "osascript"));
  const pane = (app, id, command) => {
    const staged = path.join(root, "staged", `${id}.json`);
    const listed = path.join(root, "panes", `${id}.json`);
    const inside = `export PATH="${bin}:$PATH" FAKE_GHOSTTY="${root}"
node -e '${REGISTER}' "${staged}" "${app}" "${id}" "$(tty)" && mv "${staged}" "${listed}"
${command}
exit $?`;
    return box.run(launch, ["bash", "-c", 'exec -a "$0" bash -c "$1"', `/Applications/${app}.app/Contents/MacOS/ghostty`, inside]);
  };
  const timer = setInterval(() => {
    for (const file of fs.readdirSync(path.join(root, "splits")).filter((name) => name.endsWith(".json"))) {
      const request = path.join(root, "splits", file);
      const { app, id, command } = JSON.parse(fs.readFileSync(request, "utf8"));
      fs.rmSync(request);
      pane(app, id, command);
    }
  }, 20);
  return {
    box,
    pane,
    async cleanup() {
      await box.cleanup();
      clearInterval(timer);
    },
  };
}

if (MAC) {
  test("a browser in Ghostty takes new tabs when the daemon was started from another Ghostty based app", async ({ launch }) => {
    const { box, pane, cleanup } = ghosttyApps(launch);
    try {
      pane("Forky", "forky", `node "${CLI}" open "${page("first.html")}"`);
      await until(async () => (await box.browsers()).length === 1, "the browser in Forky to open");

      const shell = pane("Ghostty", "shell", 'while read -r line; do eval "$line"; echo "finished with $?"; done');
      const run = async (args, count) => {
        await shell.type(`node "${CLI}" ${args}\n`);
        await until(async () => (await shell.text()).split("finished with 0").length - 1 === count, `command ${count} to finish`);
      };
      await run(`open "${page("first.html")}" --split right`, 1);
      await until(async () => (await box.browsers()).length === 2, "the split to open");
      await run(`new-tab "${page("second.html")}"`, 2);
      await run("ls", 3);

      await expect(shell).toHaveText("(this tab)");
      const browsers = await box.browsers();
      expect(browsers.map((browser) => browser.tabs.length).sort()).toEqual([1, 2]);
      expect(browsers.find((browser) => browser.tabs.length === 2).splitDir).toBe("right");
    } finally {
      await cleanup();
    }
  });
}
