const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { createExtensions } = require("../dist/extensions/index.js");
const { memoryState } = require("./extension-kit.js");

const CRX = path.join(__dirname, "extension-fixtures/json-formatter.crx");

test("the install prompt's icon is a private file that is gone once the user answers", async () => {
  let shown = null;
  const state = memoryState();
  const extensions = createExtensions({
    state,
    async prompt(request) {
      shown = request.icon;
      assert.equal(fs.lstatSync(shown).isFile(), true);
      assert.equal(fs.statSync(path.dirname(shown)).mode & 0o077, 0);
      return false;
    },
  });
  assert.equal(await extensions.install(CRX), null);
  assert.ok(shown);
  assert.equal(fs.existsSync(path.dirname(shown)), false);
  assert.deepEqual(state.list(), []);
});
