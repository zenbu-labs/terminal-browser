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
