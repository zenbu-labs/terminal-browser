const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { ExtensionController } = require("../dist/extensions/create.js");
const { readCrxFile } = require("../dist/extensions/package.js");
const { newRecord } = require("../dist/extensions/install.js");
const { extensionDir, fakeEngine, memoryState } = require("./extension-kit.js");

const CRX = path.join(__dirname, "extension-fixtures/json-formatter.crx");
const STORE_PACKAGE = "https://clients2.googleusercontent.com/crx/blobs/json-formatter.crx";

function serveStore(pkg) {
  const bytes = fs.readFileSync(CRX);
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes("response=updatecheck")) {
      return new Response(`<gupdate><app appid="${pkg.id}"><updatecheck status="ok" codebase="${STORE_PACKAGE}" version="${pkg.version}"/></app></gupdate>`);
    }
    if (href === STORE_PACKAGE) return new Response(bytes);
    throw new Error(`unexpected fetch ${href}`);
  };
}

function setup(state = memoryState()) {
  const prompts = [];
  const controller = new ExtensionController({
    state,
    async prompt(request) {
      prompts.push(request);
      return true;
    },
  });
  const { engine, calls } = fakeEngine();
  controller.connect(engine);
  return { controller, prompts, calls, state };
}

test("an update that asks for more turns the extension off without a prompt, and only the user's click asks", async () => {
  const pkg = readCrxFile(CRX);
  serveStore(pkg);
  const { controller, prompts, calls } = setup();
  const older = extensionDir({ name: pkg.name, version: "0.10.1", permissions: ["storage"] });
  controller.records.save({ ...newRecord(pkg.id, older, Date.now()), version: "0.10.1", name: pkg.name, source: "store" });

  const results = await controller.update();
  assert.deepEqual(results.map((result) => result.status), ["needs_permission"]);
  assert.equal(prompts.length, 0);
  assert.equal(controller.get(pkg.id).enabled, false);
  assert.equal(controller.get(pkg.id).disabledReason, "permissions");
  assert.equal(calls.some(([method]) => method === "load"), false);

  assert.equal(await controller.setEnabled(pkg.id, true, { windowId: "main" }), true);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].kind, "update");
  assert.equal(prompts[0].windowId, "main");
  assert.deepEqual(prompts[0].warnings, ["Read and change all your data on all websites"]);
  assert.equal(controller.get(pkg.id).enabled, true);
  assert.equal(controller.get(pkg.id).disabledReason, null);
});

async function changeDuringDownload(change) {
  const pkg = readCrxFile(CRX);
  serveStore(pkg);
  const { controller, calls } = setup();
  const older = extensionDir({ name: pkg.name, version: "0.10.1", permissions: ["storage"], host_permissions: ["<all_urls>"] });
  controller.records.save({ ...newRecord(pkg.id, older, Date.now()), version: "0.10.1", name: pkg.name, source: "store" });
  const serve = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const response = await serve(url);
    if (String(url) === STORE_PACKAGE) await change(controller, pkg.id);
    return response;
  };
  const results = await controller.update();
  return { controller, calls, results, id: pkg.id, version: pkg.version };
}

test("an extension turned off while its update downloads stays off", async () => {
  const { controller, calls, results, id, version } = await changeDuringDownload((controller, id) => controller.setEnabled(id, false));
  assert.deepEqual(results.map((result) => result.status), ["updated"]);
  assert.equal(controller.get(id).version, version);
  assert.equal(controller.get(id).enabled, false);
  assert.equal(calls.some(([method]) => method === "load"), false);
});

test("an extension removed while its update downloads stays removed", async () => {
  const { controller, results, id } = await changeDuringDownload((controller, id) => controller.remove(id));
  assert.deepEqual(results, []);
  assert.equal(controller.get(id), null);
});

test("an install that was already approved elsewhere skips the prompt, unless the package asks for more", async () => {
  const pkg = readCrxFile(CRX);
  const everything = { api: ["storage"], hosts: ["<all_urls>"], scriptableHosts: ["<all_urls>"] };
  const approved = setup();
  assert.equal((await approved.controller.install(CRX, { acceptedPermissions: everything })).enabled, true);
  assert.equal(approved.prompts.length, 0);

  const off = setup();
  assert.equal((await off.controller.install(CRX, { acceptedPermissions: everything, enabled: false })).enabled, false);
  assert.equal(off.controller.get(pkg.id).disabledReason, "user");

  const more = setup();
  const accepted = { api: ["storage"], hosts: [], scriptableHosts: [] };
  assert.equal((await more.controller.install(CRX, { acceptedPermissions: accepted })).enabled, false);
  assert.equal(more.controller.get(pkg.id).disabledReason, "permissions");
  await more.controller.setEnabled(pkg.id, true);
  assert.deepEqual(more.prompts.map((prompt) => prompt.warnings), [["Read and change all your data on all websites"]]);
});

test("an install that fails to load leaves nothing behind", async () => {
  const { controller, state } = setup();
  await assert.rejects(controller.install(CRX, { verify: () => Promise.reject(new Error("did not load")) }), /did not load/);
  assert.deepEqual(state.list(), []);
  assert.deepEqual(fs.readdirSync(state.root).flatMap((id) => fs.readdirSync(path.join(state.root, id))), []);
});

test("turning off an extension that waits for approval keeps the approval", async () => {
  const pkg = readCrxFile(CRX);
  const { controller, prompts } = setup();
  await controller.install(CRX, { acceptedPermissions: { api: ["storage"], hosts: [], scriptableHosts: [] } });
  await controller.setEnabled(pkg.id, false);
  assert.equal(controller.get(pkg.id).disabledReason, "permissions");
  await controller.setEnabled(pkg.id, true);
  assert.equal(prompts.length, 1);
});

test("a version that arrives while the user reads the prompt is asked about again", async () => {
  const id = "a".repeat(32);
  const older = extensionDir({ version: "1.0", permissions: ["bookmarks"] });
  const newer = extensionDir({ version: "2.0", permissions: ["bookmarks"], host_permissions: ["<all_urls>"] });
  const prompts = [];
  const controller = new ExtensionController({
    state: memoryState(),
    async prompt(request) {
      prompts.push(request.version);
      if (prompts.length === 1) controller.records.update(id, { version: "2.0", path: newer });
      return prompts.length === 1;
    },
  });
  controller.records.save({ ...newRecord(id, older, 0), version: "1.0", source: "store", enabled: false, disabledReason: "permissions" });
  assert.equal(await controller.setEnabled(id, true), false);
  assert.deepEqual(prompts, ["1.0", "2.0"]);
  assert.equal(controller.get(id).enabled, false);
});

test("an unpacked folder that fails to load leaves the working one in place", async () => {
  const key = Buffer.from("same key").toString("base64");
  const working = extensionDir({ key });
  const broken = extensionDir({ key, version: "2.0" });
  const loads = [];
  const controller = new ExtensionController({ state: memoryState() });
  const { engine } = fakeEngine({
    async load(id) {
      const { path: dir } = controller.records.get(id);
      loads.push(dir);
      if (dir === broken) throw new Error("bad content script");
    },
  });
  controller.connect(engine);
  const { id } = await controller.loadUnpacked(working);
  await assert.rejects(controller.loadUnpacked(broken), /bad content script/);
  assert.deepEqual(loads, [working, broken, working]);
  assert.equal(controller.get(id).path, working);
  assert.equal(controller.get(id).version, "1.0");
});

test("an unpacked extension can be added turned off, without starting it", async () => {
  const loads = [];
  const controller = new ExtensionController({ state: memoryState() });
  controller.connect(fakeEngine({ load: async (id) => void loads.push(id) }).engine);
  const { id, enabled } = await controller.loadUnpacked(extensionDir(), { enabled: false });
  assert.equal(enabled, false);
  assert.deepEqual([controller.get(id).enabled, controller.get(id).disabledReason], [false, "user"]);
  assert.deepEqual(loads, []);
  await controller.setEnabled(id, true);
  assert.equal(controller.get(id).enabled, true);
});
