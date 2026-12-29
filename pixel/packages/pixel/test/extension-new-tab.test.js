const assert = require("node:assert/strict");
const { test } = require("node:test");

const { ExtensionController } = require("../dist/extensions/create.js");
const { extensionDir, fakeEngine, memoryState, snapshot } = require("./extension-kit.js");

test("the app opens chrome://newtab/ only while a running extension replaces the new tab page", async () => {
  const controller = new ExtensionController({ state: memoryState() });
  controller.connect(fakeEngine().engine);
  const plain = await controller.loadUnpacked(extensionDir());
  const replaces = await controller.loadUnpacked(extensionDir({ chrome_url_overrides: { newtab: "tab.html" } }));
  controller.changed(snapshot([plain.id]));
  assert.equal(controller.newTabUrl(), null);
  controller.changed(snapshot([plain.id, replaces.id], { addresses: [["tab", "chrome://newtab/"]] }));
  assert.equal(controller.newTabUrl(), "chrome://newtab/");
  assert.equal(controller.addressOf("tab"), "chrome://newtab/");
  assert.equal(controller.addressOf("another"), null);
});
