const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

const ID = "a".repeat(32);
const sources = new Map();
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request !== "shared") return load.call(this, request, ...rest);
  return {
    findImports: async (options) => options,
    findImportSource: (browser, profile, id) => sources.get(`${browser}/${profile}/${id}`) ?? null,
  };
};

const { CrxError, ExtensionError } = require("@zenbu-labs/pixel");
const { Importer } = require("../dist/extensions/import.js");

const GRANTED = { api: ["storage"], hosts: [], scriptableHosts: [] };

function setup(install) {
  sources.clear();
  const installs = [];
  const extensions = {
    get: (id) => (id === ID ? { id } : null),
    install: async (id, options) => {
      installs.push([id, options]);
      return install(options);
    },
    loadUnpacked: async (folder, options) => {
      installs.push([folder, options]);
      return install(options);
    },
  };
  return { importer: new Importer(extensions), installs };
}

function source(id, { enabled = true, status = "ready", folder = null } = {}) {
  sources.set(`chrome/Default/${id}`, { item: { id, name: "Dark Reader", enabled, icon: null, folder, status }, accepted: GRANTED });
}

const installed = (options) => ({ id: ID, name: "Dark Reader", version: "4.9", enabled: options.enabled });

test("an import installs from the store with what the source profile granted, on or off as it was there", async () => {
  const { importer, installs } = setup(installed);
  source(ID, { enabled: false });
  assert.deepEqual(await importer.install("chrome", "Default", ID), { id: ID, name: "Dark Reader", version: "4.9", enabled: false, needsApproval: false });
  source(ID);
  assert.deepEqual(await importer.install("chrome", "Default", ID), { id: ID, name: "Dark Reader", version: "4.9", enabled: true, needsApproval: false });
  assert.deepEqual(installs, [
    [ID, { acceptedPermissions: GRANTED, enabled: false }],
    [ID, { acceptedPermissions: GRANTED, enabled: true }],
  ]);
  assert.equal(importer.justImported(ID), true);
});

test("an unpacked extension is loaded from its folder, on or off as it was there", async () => {
  const { importer, installs } = setup(installed);
  const id = "b".repeat(32);
  source(id, { folder: "/code/tool", enabled: false });
  assert.equal((await importer.install("chrome", "Default", id)).needsApproval, false);
  assert.deepEqual(installs, [["/code/tool", { enabled: false }]]);
  source(ID, { folder: "/code/tool" });
  await assert.rejects(importer.install("chrome", "Default", ID), { message: "Already installed" });
  assert.equal(installs.length, 1);
});

test("an extension that was on but asks for more than the source profile granted waits for approval", async () => {
  const { importer } = setup((options) => ({ ...installed(options), enabled: false }));
  source(ID);
  assert.equal((await importer.install("chrome", "Default", ID)).needsApproval, true);
});

test("only ids the chosen profile really has are installed, whatever the page sends", async () => {
  const { importer, installs } = setup(installed);
  source(ID);
  const other = "b".repeat(32);
  source(other, { status: "unavailable" });
  for (const [browser, profile, id] of [["chrome", "Profile 1", ID], ["brave", "Default", ID], ["chrome", "Default", other], ["chrome", "Default", "c".repeat(32)]]) {
    await assert.rejects(importer.install(browser, profile, id), { message: "Not in this profile" });
  }
  await assert.rejects(importer.install("chrome", "Default", "not-an-id"), { message: "not-an-id is not an extension id" });
  assert.deepEqual(installs, []);
});

test("failures are explained in the import list's words", async () => {
  for (const [error, message] of [
    [new CrxError("bad_signature", "CRX signature is invalid"), "Signature check failed"],
    [new CrxError("not_found", "gone"), "Not on the Chrome Web Store"],
    [new ExtensionError("already_installed", "x"), "Already installed"],
  ]) {
    const { importer } = setup(() => Promise.reject(error));
    source(ID);
    await assert.rejects(importer.install("chrome", "Default", ID), { message });
  }
});

test("the list of other browsers knows what is already installed here", async () => {
  const { importer } = setup(installed);
  const options = await importer.find();
  assert.equal(options.installed(ID), true);
  assert.equal(options.installed("b".repeat(32)), false);
});
