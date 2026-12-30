const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-select-preload-"));
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? { app: { getPath: () => userData } } : load.call(this, request, ...rest);
};

const { configureBrowserSession } = require("../dist/web/browser-session.js");

function selectPreloadSource() {
  const preloads = [];
  configureBrowserSession({
    registerPreloadScript: (script) => preloads.push(script.filePath),
    setPermissionRequestHandler: () => {},
    setPermissionCheckHandler: () => {},
    webRequest: { onBeforeRequest: () => {} },
    protocol: { handle: () => {} },
    on: () => {},
  });
  assert.equal(preloads.length, 1);
  return fs.readFileSync(preloads[0], "utf8");
}

test("select preload does not blanket-force appearance base-select on select", () => {
  const source = selectPreloadSource();
  assert.doesNotMatch(
    source,
    /select\s*,\s*::picker\(select\)\s*\{\s*appearance:\s*base-select\s*!important/,
  );
  assert.match(source, /::picker\(select\)\s*\{\s*appearance:\s*base-select\s*!important/);
  assert.match(source, /getComputedStyle\(select\)\.appearance\s*===\s*"none"/);
});