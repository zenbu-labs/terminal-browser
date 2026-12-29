import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { test, expect } from "testingterm";
import { readPng, waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { CLI, MAC, alive, sandbox, until } from "./harness.mjs";
import { colorBox } from "./color-box.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const MAGENTA = "#ff00ff";
const MORE_BUTTON = { col: 138, row: 0 };
const MORE_BUTTON_UNDER_TABS = { col: 138, row: 2 };
const PALETTE_KEY = MAC ? "cmd+p" : "ctrl+k";
const PAUSE_MS = Number(process.env.EXTENSIONS_PAUSE_MS ?? 900);

const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));

function waitForColorBox(term, color, what, check = () => true, timeout = 15000) {
  return until(async () => {
    const box = await colorBox(term, color);
    return box && check(box) ? box : null;
  }, what, timeout);
}

function waitForNoColor(term, color, what, timeout = 15000) {
  return until(async () => !(await colorBox(term, color)), what, timeout);
}

async function cdpTargets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return response.json();
}

async function evaluate(port, urlPrefix, expression) {
  const target = await until(
    async () => (await cdpTargets(port)).find((entry) => entry.url.startsWith(urlPrefix) && entry.webSocketDebuggerUrl),
    `a page at ${urlPrefix}`,
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  try {
    const reply = await new Promise((resolve) => {
      socket.onmessage = (event) => resolve(JSON.parse(event.data));
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
    });
    return reply.result?.result?.value;
  } finally {
    socket.close();
  }
}

function rectByText(text) {
  const aria = text.startsWith("aria:");
  return `(() => {
    const wanted = ${JSON.stringify(aria ? text.slice(5) : text)};
    const all = [...document.querySelectorAll("body *")].filter((element) => {
      const own = (${aria ? 'element.getAttribute("aria-label")' : "element.textContent"} || "").trim();
      const box = element.getBoundingClientRect();
      return own === wanted && box.width > 0 && box.height > 0;
    });
    const smallest = all.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height)[0];
    if (!smallest) return null;
    smallest.scrollIntoView({ block: "nearest" });
    const box = smallest.getBoundingClientRect();
    return { x: box.x, y: box.y, w: box.width, h: box.height, dpr: devicePixelRatio, viewport: innerHeight };
  })()`;
}

class Browser {
  constructor(launch, args = [FIRST], size = {}) {
    this.box = sandbox();
    this.socket = screenSocketPath();
    this.term = this.box.open(launch, args, { ...size, env: { PIXEL_SCREEN_SOCKET: this.socket } });
    this.screen = new Screen(this.socket);
  }

  async ready() {
    await expect(this.term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(this.term, { x: 0.5, y: 0.3 }, MAGENTA);
    const { padding } = await this.term.info();
    this.padding = padding;
    const magenta = await colorBox(this.term, MAGENTA);
    this.page = { x: magenta.x0, y: magenta.y0 };
    this.cdpPort = (await this.box.browsers())[0].cdpPort;
    this.page.bottom = this.page.y + (await evaluate(this.cdpPort, "file://", "innerHeight * devicePixelRatio"));
  }

  cli(args) {
    return this.box.cli(["extensions", ...args]);
  }

  async clickNode(text) {
    const node = await this.screen.settledNode(text);
    await this.term.click({ x: this.padding + node.x + node.w / 2, y: this.padding + node.y + node.h / 2 });
    return node;
  }

  async hoverNode(text) {
    const node = await this.screen.settledNode(text);
    await this.term.move({ x: this.padding + node.x + node.w / 2, y: this.padding + node.y + node.h / 2 });
  }

  async clickInPage(urlPrefix, text, origin = this.page, button = "left") {
    const rect = await until(() => evaluate(this.cdpPort, urlPrefix, rectByText(text)), `${JSON.stringify(text)} in ${urlPrefix}`);
    await this.term.click({ x: origin.x + (rect.x + rect.w / 2) * rect.dpr, y: (origin.bottom ? origin.bottom - rect.viewport * rect.dpr : origin.y) + (rect.y + rect.h / 2) * rect.dpr }, { button });
  }

  pageText(urlPrefix) {
    return evaluate(this.cdpPort, urlPrefix, "document.body.innerText").then((text) => text ?? "");
  }

  waitForPageText(urlPrefix, wanted, timeout = 15000) {
    return until(async () => {
      const text = await this.pageText(urlPrefix).catch(() => "");
      return (typeof wanted === "string" ? text.includes(wanted) : wanted.test(text)) && text;
    }, `${JSON.stringify(String(wanted))} on ${urlPrefix}`, timeout);
  }

  async hoverExtensionsRow() {
    const row = await until(() => this.screen.latest.nodes.filter((node) => node.text === "Extensions" && node.y > 30).sort((a, b) => b.y - a.y)[0], "the Extensions menu row");
    await this.term.move({ x: this.padding + row.x + row.w / 2, y: this.padding + row.y + row.h / 2 });
  }

  async openMoreMenu(button = MORE_BUTTON) {
    await this.term.click(button);
    await this.screen.node("Extensions");
    await pause(400);
  }

  async close() {
    this.screen.close();
    await this.box.cleanup();
    fs.rmSync(path.dirname(this.socket), { recursive: true, force: true });
  }
}


const STORE = "https://chromewebstore.google.com";
const STORE_DETAIL = "https://chromewebstore.google.com/detail/dark-reader/eimadpbcbfnmbkopoojfekhnkhdbieeh";

const require = createRequire(import.meta.url);
const PIXEL = "../../../pixel/packages/pixel";
const { readZipFile } = require(`${PIXEL}/dist/extensions/crx.js`);
const { asManifest, grantedByInstall, pickIcon } = require(`${PIXEL}/dist/extensions/manifest.js`);
const { fetchStorePackage } = require(`${PIXEL}/dist/extensions/package.js`);
const { extensionIdForDirectory } = require(`${PIXEL}/dist/extensions/records.js`);

const DARK_READER = "eimadpbcbfnmbkopoojfekhnkhdbieeh";
const REACT_TOOLS = "fmkadmapgofadopljbjfkapdkoienihi";
const TRANSLATE = "aapbdbdomjkkjkaonfhkkikfgjllcleb";
const REMOVED_FROM_STORE = "bcjindcccaagfpapjjmafapmmgkkhgoa";
const OLD_CRX = path.resolve(import.meta.dirname, PIXEL, "test/extension-fixtures/json-formatter.crx");
const EXTENSIONS_PAGE = "terminal-browser://extensions";

function databaseOf(home) {
  const data = path.join(home, ".local", "share");
  const dir = fs.readdirSync(data).find((name) => name.startsWith("terminal-browser") && fs.existsSync(path.join(data, name, "terminal-browser.db")));
  return path.join(data, dir, "terminal-browser.db");
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2));
}

function grantsFor(pkg) {
  const granted = grantedByInstall(asManifest(pkg.manifest));
  return { api: granted.api, explicit_host: granted.hosts, scriptable_host: granted.scriptableHosts };
}

async function fakeChrome(home) {
  fakeApp(home, "Google Chrome", "google-chrome");
  const root = MAC ? path.join(home, "Library/Application Support/Google/Chrome") : path.join(home, ".config/google-chrome");
  write(path.join(root, "Local State"), { profile: { info_cache: { Default: { name: "Personal" } }, profiles_order: ["Default"] } });
  const settings = {};
  const add = async (id, { enabled = true, granted = null, name = null } = {}) => {
    const pkg = name ? null : await fetchStorePackage(id);
    const manifest = pkg ? { name: pkg.name, version: pkg.version, manifest_version: 3, icons: pkg.manifest.icons } : { name, version: "1.0", manifest_version: 3 };
    const dir = path.join(root, "Default", "Extensions", id, `${manifest.version}_0`);
    write(path.join(dir, "manifest.json"), manifest);
    const icon = pkg && pickIcon(pkg.manifest.icons, 48);
    if (icon) write(path.join(dir, icon.replace(/^\//, "")), readZipFile(pkg.archive, icon.replace(/^\//, "")));
    settings[id] = {
      location: 1,
      from_webstore: true,
      was_installed_by_default: false,
      disable_reasons: enabled ? [] : [1],
      path: `${id}/${manifest.version}_0`,
      granted_permissions: granted ?? (pkg ? grantsFor(pkg) : {}),
    };
  };
  await add(DARK_READER);
  await add(REACT_TOOLS, { granted: { api: ["storage"], explicit_host: [], scriptable_host: [] } });
  await add(TRANSLATE, { enabled: false });
  await add(REMOVED_FROM_STORE, { name: "JSON Formatter" });
  const unpacked = path.join(home, "code", "my-tool");
  write(path.join(unpacked, "manifest.json"), { name: "My Tool", version: "0.1", manifest_version: 3 });
  settings[extensionIdForDirectory(fs.realpathSync(unpacked), {})] = { location: 4, path: unpacked, disable_reasons: [] };
  write(path.join(root, "Default", "Secure Preferences"), { extensions: { settings } });
  write(path.join(root, "Default", "Preferences"), { extensions: { settings: {} } });
}

function cookiesFile(home) {
  return path.join(home, MAC ? "Library/Application Support/Google/Chrome" : ".config/google-chrome", "Default", "Cookies");
}

function fakeCookies(home, hosts) {
  const db = new DatabaseSync(cookiesFile(home));
  db.exec(`CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
    INSERT INTO meta VALUES ('version', '24');
    CREATE TABLE cookies(creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL,
      name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL,
      expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL, is_httponly INTEGER NOT NULL,
      last_access_utc INTEGER NOT NULL, has_expires INTEGER NOT NULL, is_persistent INTEGER NOT NULL,
      priority INTEGER NOT NULL, samesite INTEGER NOT NULL, source_scheme INTEGER NOT NULL)`);
  const insert = db.prepare("INSERT INTO cookies VALUES (?, ?, '', 'session', 'yes', x'', '/', ?, 1, 1, ?, 1, 1, 1, 1, 2)");
  const chromeTime = (seconds) => BigInt(Math.round(Date.now() / 1000) + seconds + 11644473600) * 1000000n;
  for (const host of hosts) insert.run(chromeTime(-100), host, chromeTime(86400), chromeTime(-10));
  db.close();
}

function fakeApp(home, macName, desktopId) {
  if (MAC) fs.mkdirSync(path.join(home, "Applications", `${macName}.app`), { recursive: true });
  else write(path.join(home, ".local/share/applications", `${desktopId}.desktop`), `[Desktop Entry]\nType=Application\nName=${macName}\n`);
}

function fakeFirefox(home) {
  fakeApp(home, "Firefox", "firefox");
  write(path.join(home, MAC ? "Library/Application Support/Firefox" : ".mozilla/firefox", "Profiles", "a1.default", "cookies.sqlite"), "");
}

async function dismissChromePromo(browser) {
  const find = `(() => {
    const frames = [[document, 0, 0], ...[...document.querySelectorAll("iframe")].flatMap((frame) => {
      try {
        const box = frame.getBoundingClientRect();
        return frame.contentDocument ? [[frame.contentDocument, box.x, box.y]] : [];
      } catch {
        return [];
      }
    })];
    for (const [doc, dx, dy] of frames) {
      const shown = [...doc.querySelectorAll("body *")].filter((element) => {
        const box = element.getBoundingClientRect();
        return /^Don.t\\s+use\\s+Chrome$/.test((element.textContent || "").trim()) && box.width > 0 && box.height > 0;
      });
      const box = shown.pop()?.getBoundingClientRect();
      if (box) return { x: box.x + dx, y: box.y + dy, w: box.width, h: box.height, dpr: devicePixelRatio, viewport: innerHeight };
    }
    return null;
  })()`;
  const rect = await evaluate(browser.cdpPort, STORE, find);
  if (!rect) return;
  await browser.term.click({ x: browser.page.x + (rect.x + rect.w / 2) * rect.dpr, y: browser.page.bottom + (rect.y + rect.h / 2 - rect.viewport) * rect.dpr });
  await until(async () => !(await evaluate(browser.cdpPort, STORE, find)), "the store's Chrome card to close");
  await pause();
}

const VISIBLE_ADD_BUTTON = `(() => {
  const button = [...document.querySelectorAll("button")].find((element) => element.innerText.trim() === "Add to terminal-browser");
  if (!button) return null;
  const box = button.getBoundingClientRect();
  for (const fy of [0.5, 0.8, 0.2, 0.95]) {
    for (const fx of [0.5, 0.2, 0.8, 0.05, 0.95]) {
      const x = box.x + box.width * fx;
      const y = box.y + box.height * fy;
      if (button.contains(document.elementFromPoint(x, y))) return { x, y, dpr: devicePixelRatio, viewport: innerHeight };
    }
  }
  return null;
})()`;

async function addFromStore(browser) {
  await dismissChromePromo(browser);
  const point = await until(() => evaluate(browser.cdpPort, STORE, VISIBLE_ADD_BUTTON), "a visible part of the Add button");
  await browser.term.click({ x: browser.page.x + point.x * point.dpr, y: browser.page.bottom + (point.y - point.viewport) * point.dpr });
  if (await browser.screen.node('Add "Dark Reader"?', 8000).catch(() => null)) return;
  await dismissChromePromo(browser);
  await browser.screen.node('Add "Dark Reader"?', 60000);
}

async function openExtensionsPage(browser) {
  await browser.term.press(PALETTE_KEY);
  await browser.term.type("Extens");
  await pause();
  await browser.term.press("Enter");
  await expect(browser.term).toHaveTitle(/^Extensions$/);
}

test("the Chrome Web Store installs Dark Reader after the user accepts our prompt", async ({ launch }) => {
  const browser = new Browser(launch, [FIRST], { cols: 140, rows: 40 });
  const { term, screen } = browser;
  try {
    await browser.ready();
    await pause();
    await term.press("ctrl+t");
    await term.type(STORE_DETAIL);
    await pause();
    await term.press("Enter");
    await browser.waitForPageText(STORE, "Add to terminal-browser", 30000);
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(STORE, "Add to terminal-browser");
    await screen.node('Add "Dark Reader"?', 60000);
    await screen.node("Read and change all your data on all websites");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Cancel");
    await screen.nodeGone('Add "Dark Reader"?');
    await pause();
    expect(await browser.cli(["list"])).toContain("no extensions installed");
    await browser.waitForPageText(STORE, "Add to terminal-browser");
    await pause(PAUSE_MS * 2);

    await addFromStore(browser);
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Add extension");
    await screen.nodeGone('Add "Dark Reader"?');
    await until(async () => (await browser.cli(["list", "--json"])).includes('"name": "Dark Reader"'), "Dark Reader installed", 30000);
    expect(await browser.cli(["list"])).toMatch(/Dark Reader\s+4\.\d+\.\d+\s+enabled\s+yes\s+store/);
    await pause(PAUSE_MS * 3);

    await term.press("ctrl+t");
    await term.type("https://example.com");
    await pause();
    await term.press("Enter");
    await expect(term).toHaveTitle(/Example Domain/, { timeout: 30000 });
    await until(async () => {
      const shot = readPng((await term.screenshot({ name: "example" })).path);
      const [r, g, b] = [1, 3, 5].map((at) => parseInt(shot.hexAt(Math.round(shot.width * 0.1), Math.round(shot.height * 0.8)).slice(at, at + 2), 16));
      return r + g + b < 200;
    }, "Dark Reader to darken example.com", 20000);
    await pause(PAUSE_MS * 3);
    await browser.clickNode("Dark Reader - Chrome Web Store");
    await browser.waitForPageText(STORE, "Remove from terminal-browser", 30000);
    await pause(PAUSE_MS * 3);
  } finally {
    await browser.close();
  }
});

test("an update that asks for more turns the extension off until the user approves it", async ({ launch }) => {
  const browser = new Browser(launch, [FIRST], { cols: 140, rows: 40 });
  const { term, screen } = browser;
  try {
    await browser.ready();
    const pkg = await fetchStorePackage(DARK_READER);
    const older = path.join(browser.box.dir, "dark-reader-4.9.0");
    write(path.join(older, "manifest.json"), {
      manifest_version: 3,
      name: "Dark Reader",
      version: "4.9.0",
      permissions: ["storage"],
      key: pkg.publicKey.toString("base64"),
    });
    await browser.cli(["load", older]);
    const db = new DatabaseSync(databaseOf(browser.term.home));
    db.prepare("UPDATE extensions SET record = json_set(record, '$.source', 'store') WHERE id = ?").run(DARK_READER);
    db.close();

    await openExtensionsPage(browser);
    await browser.waitForPageText(EXTENSIONS_PAGE, "4.9.0");
    await pause(PAUSE_MS * 2);
    await browser.clickInPage(EXTENSIONS_PAGE, "aria:Developer mode");
    await browser.waitForPageText(EXTENSIONS_PAGE, "Update");
    await pause();
    await browser.clickInPage(EXTENSIONS_PAGE, "Update");
    await browser.waitForPageText(EXTENSIONS_PAGE, "Needs approval", 60000);
    await pause(PAUSE_MS * 3);
    const listed = await browser.cli(["list"]);
    expect(listed).toMatch(/Dark Reader\s+4\.9\.1\d\d\s+disabled \(needs new permissions\)/);

    await browser.openMoreMenu(MORE_BUTTON_UNDER_TABS);
    await browser.hoverExtensionsRow();
    await screen.node(/Needs approval/);
    await pause(PAUSE_MS * 3);
    await term.press("Escape");
    await screen.nodeGone(/Needs approval/);
    await pause();

    await browser.openMoreMenu(MORE_BUTTON_UNDER_TABS);
    for (const key of ["Up", "Up", "Right"]) {
      await term.press(key);
      await pause(PAUSE_MS / 2);
    }
    await screen.node(/Needs approval/);
    await pause();
    await term.press("Enter");
    await screen.node(/needs new permissions$/, 20000);
    await screen.node("Read and change all your data on all websites");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Cancel");
    await screen.nodeGone(/needs new permissions$/);
    expect(await browser.cli(["list"])).toContain("needs new permissions");
    await pause();

    await browser.clickInPage(EXTENSIONS_PAGE, "Needs approval");
    await screen.node(/needs new permissions$/, 20000);
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Allow");
    await until(async () => /Dark Reader\s+4\.9\.1\d\d\s+enabled/.test(await browser.cli(["list"])), "Dark Reader approved and on", 20000);
    await until(async () => !(await browser.pageText(EXTENSIONS_PAGE)).includes("Needs approval"), "the page without Needs approval");
    await pause(PAUSE_MS * 3);
  } finally {
    await browser.close();
  }
});

async function chooseCount(browser, count) {
  await browser.clickNode(count);
  await browser.screen.node("Not on the Chrome Web Store", 30000);
  await pause(PAUSE_MS * 2);
}

const listedExtensions = async (browser) => JSON.parse(await browser.cli(["list", "--json"]));

test("Import from browser brings over logins and extensions, and asks before new permissions", async ({ launch }) => {
  const browser = new Browser(launch, [FIRST], { cols: 140, rows: 40 });
  const { term, screen } = browser;
  try {
    await browser.ready();
    await fakeChrome(term.home);
    fakeCookies(term.home, ["one.test", "two.test"]);
    fakeFirefox(term.home);
    await pause();
    await browser.openMoreMenu();
    await pause();
    await browser.clickNode("Import from browser");
    await screen.node("Logins");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Google Chrome");
    await browser.clickNode("Firefox");
    await screen.node("Not available from Firefox");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Firefox");
    await browser.clickNode("Google Chrome");
    await chooseCount(browser, "5");
    await screen.node("Off in Chrome");
    await screen.node("Unpacked");
    await screen.node("4");

    await browser.clickNode("Import");
    await screen.node("2 sites", 30000);
    await screen.node("Stop");
    await screen.node("Done", 120000);
    await screen.node("Installed");
    await screen.node("Installed, off");
    await pause(PAUSE_MS * 3);
    const states = await listedExtensions(browser);
    const state = (id) => states.find((entry) => entry.id === id);
    expect(state(DARK_READER).enabled).toBe(true);
    expect(state(TRANSLATE).disabledReason).toBe("user");
    expect(state(REACT_TOOLS).disabledReason).toBe("permissions");
    expect(state(REMOVED_FROM_STORE)).toBe(undefined);
    const tool = states.find((entry) => entry.name === "My Tool");
    expect([tool.source, tool.enabled, tool.path]).toEqual(["unpacked", true, fs.realpathSync(path.join(term.home, "code", "my-tool"))]);

    await browser.clickNode("Needs approval");
    await screen.node(/needs new permissions$/, 20000);
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Allow");
    await screen.node("Imported logins for 2 sites and 4 extensions from Google Chrome", 20000);
    await screen.nodeGone("Logins");
    expect((await listedExtensions(browser)).find((entry) => entry.id === REACT_TOOLS).enabled).toBe(true);
    await pause(PAUSE_MS * 3);
  } finally {
    await browser.close();
  }
});

test("extensions still import when logins can't be read, and the logins can be tried again", async ({ launch }) => {
  const browser = new Browser(launch, [FIRST], { cols: 140, rows: 40 });
  const { term, screen } = browser;
  try {
    await browser.ready();
    await term.press("ctrl+shift+o");
    await screen.node("No other browsers were found.");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Close");
    await screen.nodeGone("No other browsers were found.");

    await fakeChrome(term.home);
    write(cookiesFile(term.home), "not a database".repeat(400));
    await term.press("ctrl+shift+o");
    await chooseCount(browser, "5");
    await browser.clickNode("React Developer Tools");
    await browser.clickNode("Google Translate");
    await screen.node("2 of 4");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Import");
    await screen.node("Not imported", 30000);
    await screen.node("Installed", 60000);
    await screen.node("Try again");
    await pause(PAUSE_MS * 3);

    fs.rmSync(cookiesFile(term.home));
    fakeCookies(term.home, ["one.test"]);
    await browser.clickNode("Try again");
    await screen.node("Imported logins for 1 site and 2 extensions from Google Chrome", 20000);
    await pause(PAUSE_MS * 3);
    expect((await listedExtensions(browser)).map((entry) => entry.name).sort()).toEqual(["Dark Reader", "My Tool"]);
  } finally {
    await browser.close();
  }
});

test("Import on the extensions page only imports extensions, and keeps going while hidden", async ({ launch }) => {
  const browser = new Browser(launch, [FIRST], { cols: 140, rows: 40 });
  const { screen } = browser;
  try {
    await browser.ready();
    await fakeChrome(browser.term.home);
    fakeCookies(browser.term.home, ["one.test"]);
    await openExtensionsPage(browser);
    await browser.waitForPageText(EXTENSIONS_PAGE, "Import");
    await pause();
    await browser.clickInPage(EXTENSIONS_PAGE, "Import");
    await screen.node("Dark Reader");
    await screen.node("Not on the Chrome Web Store", 30000);
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Import");
    await screen.node("Stop");
    await browser.term.press("Escape");
    await screen.node("Importing from Google Chrome…");
    await screen.nodeGone("Import from browser");
    await screen.node("1 extension needs approval", 120000);
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Review");
    await screen.node("Needs approval");
    await screen.nodeGone("Logins");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Done");
    await screen.node("Imported 3 extensions from Google Chrome");
    await browser.waitForPageText(EXTENSIONS_PAGE, "Google Translate");
    await pause(PAUSE_MS * 3);
  } finally {
    await browser.close();
  }
});

test("Import from browser only offers logins with --ssh", async ({ launch }) => {
  const box = sandbox();
  const bin = path.join(box.dir, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(path.resolve(import.meta.dirname, "fake-ssh.mjs"), path.join(bin, "ssh"));
  const socket = screenSocketPath();
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_SSH_LOG: path.join(box.dir, "ssh.log"), PIXEL_SCREEN_SOCKET: socket };
  const term = box.open(launch, ["--ssh", "dev@box.test", "http://box.test/first"], { cols: 140, rows: 40, env });
  const screen = new Screen(socket);
  try {
    await expect(term).toHaveTitle("over ssh: /first", { timeout: 60000 });
    await fakeChrome(term.home);
    fakeCookies(term.home, ["one.test"]);
    await term.press("ctrl+shift+o");
    const drawn = await screen.waitForText("Logins");
    expect(drawn.nodes.some((node) => node.text === "Extensions")).toBe(false);
    await pause(PAUSE_MS * 2);
    await term.press("Enter");
    await screen.node("Imported logins for 1 site from Google Chrome", 30000);
    await pause(PAUSE_MS * 2);
  } finally {
    screen.close();
    await box.cleanup(() => until(() => !alive(Number(fs.readFileSync(env.FAKE_SSH_LOG, "utf8"))), "the tunnel to close"));
    fs.rmSync(path.dirname(socket), { recursive: true, force: true });
  }
});

test("terminal-browser extensions install, update and import", async ({ launch }) => {
  const box = sandbox();
  const bin = path.join(box.dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "terminal-browser"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`, { mode: 0o755 });
  fs.copyFileSync(OLD_CRX, path.join(box.dir, "json-formatter.crx"));
  const shell = box.run(launch, ["bash", "--norc", "--noprofile"], {
    cols: 130,
    rows: 40,
    env: { PATH: `${bin}:${process.env.PATH}`, PS1: "$ ", TERM: "xterm-256color", BASH_SILENCE_DEPRECATION_WARNING: "1" },
  });
  const run = async (command, wanted, timeout = 60000) => {
    await shell.type(command);
    await pause(400);
    await shell.press("Enter");
    if (wanted) await expect(shell).toHaveText(wanted, { timeout });
    await pause();
  };
  try {
    await expect(shell).toHaveText("$", { timeout: 20000 });
    await run(`cd ${box.dir} && clear`);
    await run(`terminal-browser extensions install ${STORE_DETAIL}`, "Install Dark Reader? [y/N]");
    await pause(PAUSE_MS);
    await run("y", /installed Dark Reader 4\.\d+\.\d+ \(eimadpbcbfnmbkopoojfekhnkhdbieeh\)/);
    await run(`terminal-browser extensions install ${DARK_READER}`, "Dark Reader is already installed");
    await run("terminal-browser extensions install ./json-formatter.crx", "Install JSON Formatter? [y/N]");
    await run("n", "cancelled");
    await run("terminal-browser extensions install aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "is not on the Chrome Web Store");
    await run("clear");
    await run("terminal-browser extensions install ./json-formatter.crx --yes", /installed JSON Formatter/);
    await run("terminal-browser extensions update", "everything is up to date");
    await run("terminal-browser extensions list", /JSON Formatter\s+\S+\s+enabled/);
    await pause(PAUSE_MS * 2);
    await run("clear");
    await fakeChrome(shell.home);
    await run("terminal-browser extensions import", "Install 3 extensions? [y/N]");
    await pause(PAUSE_MS * 2);
    await run("y", /installed React Developer Tools [\d.]+ \(needs approval/);
    await expect(shell).toHaveText(/installed Google Translate [\d.]+ \(off\)/);
    await expect(shell).toHaveText("installed My Tool 0.1");
    await pause(PAUSE_MS * 2);
    await run(`terminal-browser extensions enable ${REACT_TOOLS}`, "Enable React Developer Tools? [y/N]");
    await run("y", "enabled React Developer Tools");
    await run("terminal-browser extensions list", /React Developer Tools\s+\S+\s+enabled/);
    await pause(PAUSE_MS * 3);
  } finally {
    await box.cleanup();
  }
});


