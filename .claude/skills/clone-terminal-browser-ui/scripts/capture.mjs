#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    steps: { type: "string" },
    out: { type: "string", default: "/tmp/mock-ui/real" },
    repo: { type: "string", default: path.resolve(import.meta.dirname, "../../../..") },
    cols: { type: "string", default: "110" },
    rows: { type: "string", default: "34" },
    help: { type: "boolean", short: "h", default: false },
  },
});
if (values.help || !values.steps) {
  // fixme: placeholder copy
  console.log("usage: capture.mjs --steps steps.mjs [--out dir] [--cols 110] [--rows 34] [--repo checkout]\n\nsteps.mjs exports default async ({ term, screen, snap, click, page }) => { ... }, and can export urls, the pages to open first. snap(name) writes name.png and name.json. The checkout must be built.");
  process.exit(values.help ? 0 : 1);
}

const repo = path.resolve(values.repo);
if (!fs.existsSync(path.join(repo, "cli/dist/main.js")) || !fs.existsSync(path.join(repo, "browser/dist/main.js"))) {
  // fixme: placeholder copy
  console.error(`${repo} isn't built. Run pnpm install and pnpm build there, or pass --repo with a checkout that is.`);
  process.exit(1);
}
const out = path.resolve(values.out);
fs.mkdirSync(out, { recursive: true });
const dir = fs.mkdtempSync("/tmp/tb-capture-");
const file = path.join(dir, "capture.tt.mjs");
const from = (name) => JSON.stringify(path.join(repo, name));
fs.writeFileSync(
  file,
  `import fs from "node:fs";
import path from "node:path";
import { test } from "testingterm";
import { sandbox, page } from ${from("browser/test/e2e/harness.mjs")};
import { Screen, screenSocketPath } from ${from("pixel/packages/pixel/test/e2e/screen.mjs")};
import * as steps from ${JSON.stringify(path.resolve(values.steps))};
test("capture", async ({ launch }) => {
  const box = sandbox();
  const socket = screenSocketPath();
  const urls = steps.urls ?? [page("first.html")];
  const term = box.open(launch, urls, { cols: ${Number(values.cols)}, rows: ${Number(values.rows)}, env: { PIXEL_SCREEN_SOCKET: socket } });
  const screen = new Screen(socket);
  const info = await term.info();
  const { padding } = info;
  const click = async (wanted, options) => {
    const node = typeof wanted === "object" && "x" in wanted ? wanted : await screen.settledNode(wanted);
    await term.click({ x: padding + node.x + (node.w ?? 0) / 2, y: padding + node.y + (node.h ?? 0) / 2 }, options);
  };
  const snap = async (name) => {
    let last = "";
    await screen.until((drawn) => {
      const now = JSON.stringify(drawn.nodes);
      const same = now === last;
      last = now;
      return same;
    }, "a still screen");
    const shot = await term.screenshot({ name });
    fs.copyFileSync(shot.path, path.join(${JSON.stringify(out)}, name + ".png"));
    fs.writeFileSync(path.join(${JSON.stringify(out)}, name + ".json"), JSON.stringify({ info: { width: info.width, height: info.height, scale: info.scale, padding, query: { rem: (info.cellHeight / 1.32).toFixed(3) } }, nodes: screen.latest.nodes.filter((node) => node.text) }, null, 1));
  };
  try {
    await screen.until((drawn) => drawn.nodes.length > 0, "the browser", 60000);
    await steps.default({ term, screen, snap, click, page });
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(socket), { recursive: true, force: true });
  }
}, { timeout: 90_000 });
`,
);
const ran = spawnSync("testingterm", ["run", file], { cwd: repo, encoding: "utf8", timeout: 110_000 });
fs.rmSync(dir, { recursive: true, force: true });
if (ran.status !== 0) {
  console.error(`${ran.stdout ?? ""}${ran.stderr ?? ""}`.slice(-4000));
  process.exit(1);
}
for (const name of fs.readdirSync(out).filter((each) => /\.(png|json)$/.test(each)).sort()) console.log(path.join(out, name));
