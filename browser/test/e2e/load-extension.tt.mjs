import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, expect } from "testingterm";
import { MAC, alive, page, sandbox, until } from "./harness.mjs";
import { colorBox } from "./color-box.mjs";
import { openHeadless } from "./headless.mjs";

const STAMP = path.resolve(import.meta.dirname, "extensions/stamp");
const COUNTER = path.resolve(import.meta.dirname, "extensions/counter");
const PAGE_COLOR = "#ff00ff";
const STAMPED = "#00c853";

const shows = (term, color) => until(() => colorBox(term, color), `${color} on screen`, 15000);

async function neverStamped(term) {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) expect(await colorBox(term, STAMPED)).toBe(null);
}

async function site() {
  const visits = [];
  const server = http.createServer((request, response) => {
    visits.push({ url: request.url, cookie: request.headers.cookie ?? "" });
    if (request.url === "/login") response.setHeader("set-cookie", "user=rob; Max-Age=3600; HttpOnly");
    response.setHeader("content-type", "text/html");
    response.end(`<title>${request.url}</title><body style="background:${PAGE_COLOR}">`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { visits, url: (name) => `http://127.0.0.1:${server.address().port}${name}`, close: () => server.close() };
}

function partitions(dir) {
  const appdata = path.join(dir, "appdata");
  return fs.readdirSync(appdata).flatMap((name) => {
    const profiles = path.join(appdata, name, "Partitions");
    return fs.existsSync(profiles) ? fs.readdirSync(profiles).filter((profile) => profile.startsWith("pane-")) : [];
  });
}

function copiedCookies(dir) {
  const found = fs.readdirSync(dir, { recursive: true }).map(String);
  return found.filter((name) => /Partitions\/pane-[^/]+\/(Network\/)?Cookies$/.test(name));
}

test("--load-extension only changes the browser it was passed to", async ({ launch }) => {
  const box = sandbox();
  const web = await site();
  try {
    const normal = box.open(launch, [web.url("/login")]);
    await shows(normal, PAGE_COLOR);
    const custom = box.open(launch, [web.url("/custom"), "--load-extension", STAMP]);
    await shows(custom, STAMPED);
    await custom.screenshot();
    expect(web.visits.find((visit) => visit.url === "/custom").cookie).toBe("user=rob");
    expect(await box.cli(["extensions", "list"])).toContain("no extensions installed");

    await custom.press(MAC ? "cmd+t" : "ctrl+t");
    await custom.type(web.url("/tab"));
    await custom.press("Enter");
    await expect(custom).toHaveTitle("/tab");
    await shows(custom, STAMPED);

    const before = web.visits.length;
    await normal.press("ctrl+r");
    await until(() => web.visits.length > before, "the reload");
    await neverStamped(normal);
    await normal.screenshot();

    const browsers = await box.browsers();
    expect(new Set(browsers.map((browser) => browser.pid)).size).toBe(1);
    expect(partitions(box.dir).length).toBe(1);
    await custom.press("ctrl+q");
    await expect(custom).toHaveExited({ code: 0 });
    await until(() => partitions(box.dir).length === 0, "the temporary profile to be deleted");
    const later = box.open(launch, [web.url("/later")]);
    await shows(later, PAGE_COLOR);
    await neverStamped(later);
  } finally {
    web.close();
    await box.cleanup();
  }
});

test("--load-extension leaves out embedded sites' own cookies, and shutdown deletes the copies", async ({ launch }) => {
  const box = sandbox();
  const web = await site();
  try {
    const normal = await openHeadless(launch, box, [web.url("/login")]);
    await normal.evaluate(`cookieStore.set({ name: "embedded", value: "1", partitioned: true, sameSite: "none", path: "/" }).then(() => 1)`);
    await normal.evaluate(`cookieStore.set({ name: "plain", value: "1", path: "/" }).then(() => 1)`);
    expect(await normal.evaluate("document.cookie")).toContain("embedded=1");
    const custom = box.open(launch, [web.url("/custom"), "--load-extension", STAMP]);
    await shows(custom, STAMPED);
    const { cookie } = web.visits.find((visit) => visit.url === "/custom");
    expect(cookie.split("; ").sort().join()).toBe("plain=1,user=rob");

    await custom.press("ctrl+l");
    await custom.type("chrome://extensions");
    await custom.press("Enter");
    await expect(custom).toHaveTitle(/not found/i);
    const [{ pid }] = await box.browsers();
    expect(copiedCookies(box.dir).length).toBe(1);
    await box.cli(["shutdown"]);
    await until(() => !alive(pid), "the daemon to exit");
    expect(copiedCookies(box.dir).length).toBe(0);
  } finally {
    web.close();
    await box.cleanup();
  }
});

test("--load-extension keeps its extension and sign-ins through a reload", async ({ launch }) => {
  const box = sandbox();
  const web = await site();
  try {
    const custom = box.open(launch, [web.url("/login"), "--load-extension", STAMP]);
    await shows(custom, STAMPED);
    const [profile] = partitions(box.dir);
    const before = web.visits.length;
    await box.cli(["reload"]);
    await until(() => web.visits.length > before, "the page to load again");
    await shows(custom, STAMPED);
    expect(web.visits.at(-1).cookie).toBe("user=rob");
    expect(partitions(box.dir)).toEqual([profile]);
    await custom.press("ctrl+q");
    await expect(custom).toHaveExited({ code: 0 });
    await until(() => partitions(box.dir).length === 0, "the profile to be deleted");
  } finally {
    web.close();
    await box.cleanup();
  }
});

test("--load-extension can be repeated and works without a terminal", async ({ launch }) => {
  const box = sandbox();
  try {
    const browser = await openHeadless(launch, box, [page("first.html"), "--load-extension", STAMP, `--load-extension=${COUNTER}`]);
    await until(() => browser.evaluate("!!document.getElementById('stamped')"), "the stamp");
  } finally {
    await box.cleanup();
  }
});

test("--load-extension reports a folder it cannot load", async ({ launch }) => {
  const box = sandbox();
  const broken = path.join(box.dir, "broken");
  fs.mkdirSync(broken);
  try {
    const missing = box.open(launch, [page("first.html"), "--load-extension", broken]);
    await expect(missing).toHaveText("no manifest.json in");
    fs.writeFileSync(path.join(broken, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Broken" }));
    const invalid = box.open(launch, [page("first.html"), "--load-extension", broken], { cols: 200 });
    await expect(invalid).toHaveText(/could not start the browser: .*invalid "version"/);
    const ssh = box.open(launch, ["localhost:3000", "--ssh", "someone@example", "--load-extension", STAMP]);
    await expect(ssh).toHaveText("--load-extension cannot be used with --ssh");
  } finally {
    await box.cleanup();
  }
});
