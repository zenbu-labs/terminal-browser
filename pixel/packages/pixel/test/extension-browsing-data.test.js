const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./fake-electron.js");
const { installBrowsingData } = require("../dist/extensions/engine/api/browsingData.js");

function setup() {
  const handlers = new Map();
  const cleared = [];
  const service = {
    router: { handle: (method, run) => handlers.set(method, run) },
    records: { list: () => [] },
    session: { storagePath: null, clearData: async (options) => cleared.push(options) },
  };
  installBrowsingData(service);
  const call = (method, ...args) => handlers.get(`browsingData.${method}`)({ extension: { id: "x" } }, ...args);
  return { call, cleared };
}

test("site data is cleared through the session, keeping extensions' own data", async () => {
  const { call, cleared } = setup();
  await call("remove", {}, { cookies: true, localStorage: true, cacheStorage: true, cache: true });
  assert.equal(cleared.length, 1);
  assert.deepEqual(cleared[0].dataTypes.sort(), ["cache", "cookies", "localStorage"]);
});

test("origins are canonicalized and passed on", async () => {
  const { call, cleared } = setup();
  await call("removeCookies", { origins: ["https://Example.com:443"] });
  assert.deepEqual(cleared[0], { origins: ["https://example.com"], dataTypes: ["cookies"] });
});

test("a time range is refused for site data, which Electron can only clear whole", async () => {
  const { call, cleared } = setup();
  await assert.rejects(call("removeCookies", { since: Date.now() - 1000 }), /time range/);
  assert.equal(cleared.length, 0);
});

test("Chrome's argument errors", async () => {
  const { call } = setup();
  await assert.rejects(call("removePasswords", {}), /deprecated/);
  await assert.rejects(call("remove", { origins: ["https://a.com"], excludeOrigins: ["https://b.com"] }, { cookies: true }), /can't be used together/);
  await assert.rejects(call("removeHistory", { origins: ["https://a.com"] }), /filtering by origin/);
});
