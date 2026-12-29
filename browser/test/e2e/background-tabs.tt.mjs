import http from "node:http";
import { test, expect } from "testingterm";
import { AGENT, MAC, sandbox, until } from "./harness.mjs";

const AGENT_CONTROL_MS = 3000;
const MORE_TABS_THAN_SAVED_FRAMES = 20;
const SLOW_CLICK_MS = 700;
const DEVTOOLS_KEY = MAC ? "cmd+shift+i" : "ctrl+shift+i";

function pageHtml(name) {
  return `<!doctype html><title>tab-${name}</title>
<style>html, body { margin: 0; height: 100%; } a { display: block; height: 100%; background: #ff00ff; }</style>
<a href="/linked" target="_blank">open</a>
<script>
  const report = () => fetch("/size", { method: "POST", body: JSON.stringify({ name: "${name}", size: innerWidth + "x" + innerHeight }) });
  addEventListener("resize", report);
  report();
  let frames = 0;
  const frame = () => { frames++; requestAnimationFrame(frame); };
  frame();
  setInterval(() => fetch("/pulse", { method: "POST", body: JSON.stringify({ name: "${name}", frames, visibility: document.visibilityState, focused: document.hasFocus() }) }), 100);
</script>`;
}

function clickHtml(name) {
  return `<!doctype html><title>tab-${name}</title>
<style>html, body { margin: 0; height: 100%; background: #0000ff; }</style>
<script>addEventListener("click", () => (document.body.style.background = "#00ff00"));</script>`;
}

async function serve() {
  const sizes = new Map();
  const pulses = new Map();
  const server = http.createServer((request, response) => {
    const log = { "/size": sizes, "/pulse": pulses }[request.url];
    if (log) {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const { name, ...entry } = JSON.parse(body);
        log.set(name, [...(log.get(name) ?? []), entry]);
        response.end();
      });
      return;
    }
    response.setHeader("content-type", "text/html");
    const name = request.url.slice(1);
    response.end(name.startsWith("click-") ? clickHtml(name) : pageHtml(name));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: (name) => `http://127.0.0.1:${server.address().port}/${name}`,
    size: (name) => sizes.get(name)?.at(-1).size,
    count: (name) => sizes.get(name)?.length ?? 0,
    async sleeps(name) {
      const from = pulses.get(name)?.length ?? 0;
      // fixme: placeholder copy
      await until(() => (pulses.get(name)?.length ?? 0) >= from + 3, `more reports from ${name}`);
      const recent = pulses.get(name).slice(-2);
      return recent.every((pulse) => pulse.visibility === "hidden") && recent[0].frames === recent[1].frames;
    },
    async runs(name) {
      const from = pulses.get(name)?.length ?? 0;
      // fixme: placeholder copy
      await until(() => (pulses.get(name)?.length ?? 0) >= from + 5, `more reports from ${name}`);
      const recent = pulses.get(name).slice(-3);
      return recent.every((pulse) => pulse.visibility === "visible" && pulse.focused) && recent[2].frames > recent[0].frames;
    },
    close: () => server.close(),
  };
}

test("tabs in the background follow the terminal's size before they are shown", async ({ launch }) => {
  const box = sandbox();
  const pages = await serve();
  try {
    const term = box.open(launch, [pages.url("first")]);
    await expect(term).toHaveTitle("tab-first", { timeout: 60000 });
    await term.press("ctrl+t");
    await term.type(pages.url("second"));
    await term.press("Enter");
    await expect(term).toHaveTitle("tab-second");
    // fixme: placeholder copy
    await until(() => pages.size("second") && pages.size("first") === pages.size("second"), "both tabs at one size");
    const wide = pages.size("second");

    await term.resize(70, 24);
    // fixme: placeholder copy
    await until(() => pages.size("second") !== wide && pages.size("first") === pages.size("second"), "the background tab at the new size");
    const narrow = pages.size("second");

    const before = pages.count("first");
    await term.press("ctrl+tab");
    await expect(term).toHaveTitle("tab-first");
    await term.waitForStable(500);
    expect(pages.count("first")).toBe(before);

    await term.press(DEVTOOLS_KEY);
    // fixme: placeholder copy
    await until(() => pages.size("first") !== narrow, "a smaller page above devtools");
    const docked = pages.size("first");
    expect(pages.size("second")).toBe(narrow);

    await term.resize(100, 30);
    // fixme: placeholder copy
    await until(() => pages.size("second") === wide, "the background tab at full size while devtools is open");
    expect(pages.size("first")).not.toBe(docked);
    expect(pages.size("first")).not.toBe(wide);

    await term.press(DEVTOOLS_KEY);
    // fixme: placeholder copy
    await until(() => pages.size("first") === wide, "the page at full size without devtools");
    await term.click({ col: 50, row: 15 }, { modifiers: [MAC ? "cmd" : "ctrl"] });
    // fixme: placeholder copy
    await until(() => pages.size("linked") === wide, "a tab opened in the background at the page's size");
    await expect(term).toHaveTitle("tab-first");

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    await box.cleanup();
    pages.close();
  }
});

test("a tab sleeps while it or its terminal is in the background", async ({ launch }) => {
  const box = sandbox();
  const pages = await serve();
  try {
    const term = box.open(launch, [pages.url("first")]);
    await expect(term).toHaveTitle("tab-first", { timeout: 60000 });
    await term.press("ctrl+t");
    await term.type(pages.url("second"));
    await term.press("Enter");
    await expect(term).toHaveTitle("tab-second");
    // fixme: placeholder copy
    await until(() => pages.sleeps("first"), "the background tab asleep");
    expect(await pages.runs("second")).toBe(true);

    await term.resize(70, 24);
    // fixme: placeholder copy
    await until(() => pages.size("first") === pages.size("second") && pages.count("first") > 1, "the sleeping tab at the new size");
    // fixme: placeholder copy
    await until(() => pages.sleeps("first"), "the background tab asleep after resizing");

    await term.press("ctrl+tab");
    await expect(term).toHaveTitle("tab-first");
    // fixme: placeholder copy
    await until(() => pages.runs("first"), "the shown tab awake");
    // fixme: placeholder copy
    await until(() => pages.sleeps("second"), "the tab that was left asleep");

    await term.setVisible(false);
    // fixme: placeholder copy
    await until(() => pages.sleeps("first"), "the active tab asleep while the terminal is hidden");
    await term.resize(100, 30);
    await term.setVisible(true);
    // fixme: placeholder copy
    await until(() => pages.runs("first"), "the active tab awake once the terminal is shown");
    // fixme: placeholder copy
    await until(() => pages.size("first") === pages.size("second"), "both tabs at the shown terminal's size");
    // fixme: placeholder copy
    await until(() => pages.sleeps("second"), "the background tab still asleep");
  } finally {
    await box.cleanup();
    pages.close();
  }
});

test("a click right after switching tabs shows at once, even after many tabs were opened", async ({ launch }) => {
  const box = sandbox();
  const pages = await serve();
  try {
    const term = box.open(launch, [pages.url("click-1")]);
    await expect(term).toHaveTitle("tab-click-1", { timeout: 60000 });
    for (let i = 2; i <= MORE_TABS_THAN_SAVED_FRAMES; i++) {
      await term.press("ctrl+t");
      await term.type(pages.url(`click-${i}`));
      await term.press("Enter");
      await expect(term).toHaveTitle(`tab-click-${i}`);
    }
    await term.waitForStable(2000);

    const { width, height } = await term.pixels();
    const middle = { x: Math.floor(width / 2), y: Math.floor(height / 2) };
    const delays = [];
    for (let i = 1; i <= MORE_TABS_THAN_SAVED_FRAMES; i++) {
      await term.press("ctrl+tab");
      await expect(term).toHaveTitle(`tab-click-${i}`);
      const clicked = Date.now();
      await term.click(middle);
      await expect(term).toHaveColorAt(middle, "#00ff00", { tolerance: 40 });
      delays.push(Date.now() - clicked);
    }
    expect(delays.filter((delay) => delay > SLOW_CLICK_MS).length).toBeLessThan(2);
  } finally {
    await box.cleanup();
    pages.close();
  }
});

// fixme: placeholder copy
const DRIVEN = "a tab in the background stays awake while an agent drives it";
// fixme: placeholder copy
const SKIPPED = `${DRIVEN} (skipped: no agent-browser; run scripts/agent-browser.sh or set TERMINAL_BROWSER_AGENT)`;

(AGENT ? test : test.skip)(AGENT ? DRIVEN : SKIPPED, async ({ launch }) => {
  const box = sandbox({ TERMINAL_BROWSER_AGENT_CONTROL_MS: String(AGENT_CONTROL_MS) });
  const pages = await serve();
  try {
    const term = box.open(launch, [pages.url("first")]);
    await expect(term).toHaveTitle("tab-first", { timeout: 60000 });
    const [{ key }] = await box.browsers();
    await term.press("ctrl+t");
    await term.type(pages.url("second"));
    await term.press("Enter");
    await expect(term).toHaveTitle("tab-second");
    // fixme: placeholder copy
    await until(() => pages.sleeps("first"), "the background tab asleep");

    const drawn = "new Promise((done) => requestAnimationFrame(() => done(document.title)))";
    const answer = await box.cli(["action", "--browser", key, "--tab", "1", "--", "eval", drawn], { TERMINAL_BROWSER_AGENT: AGENT });
    expect(answer).toContain("tab-first");
    await expect(term).toHaveTitle("tab-second");
    // fixme: placeholder copy
    await until(() => pages.sleeps("first"), "the background tab asleep once the agent is done");
  } finally {
    await box.cleanup();
    pages.close();
  }
});

test("a tab opened after a terminal font zoom gets the same zoom as the tabs before it", async ({ launch }) => {
  const box = sandbox();
  const pages = await serve();
  try {
    const term = box.open(launch, [pages.url("first")]);
    await expect(term).toHaveTitle("tab-first", { timeout: 60000 });
    // fixme: placeholder copy
    await until(() => pages.size("first"), "the first tab's size");
    const plain = pages.size("first");

    await term.setFontSize(16);
    // fixme: placeholder copy
    await until(() => pages.size("first") !== plain, "the first tab zoomed with the font");

    await term.press("ctrl+t");
    await term.type(pages.url("second"));
    await term.press("Enter");
    await expect(term).toHaveTitle("tab-second");
    // fixme: placeholder copy
    await until(() => pages.size("second"), "the second tab's size");
    await term.waitForStable(500);
    expect(pages.size("second")).toBe(pages.size("first"));

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    await box.cleanup();
    pages.close();
  }
});
