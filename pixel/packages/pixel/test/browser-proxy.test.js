const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron"
    ? { app: { on: () => {} } }
    : load.call(this, request, ...rest);
};

const { routeThroughProxy } = require("../dist/web/browser-session.js");

test("routeThroughProxy forwards fixed rules with <-loopback> bypass", async () => {
  let received = null;
  await routeThroughProxy(
    { setProxy: async (cfg) => { received = cfg; } },
    "socks5://127.0.0.1:1080",
  );
  assert.deepEqual(received, {
    proxyRules: "socks5://127.0.0.1:1080",
    proxyBypassRules: "<-loopback>",
  });
});

test("routeThroughProxy configures pac_script mode with <-loopback> and optional bypass rules", async () => {
  const pacScript = "data:application/x-ns-proxy-autoconfig;base64,QUJD";
  let received = null;
  await routeThroughProxy(
    { setProxy: async (cfg) => { received = cfg; } },
    { pacScript },
  );
  assert.deepEqual(received, {
    mode: "pac_script",
    pacScript,
    proxyBypassRules: "<-loopback>",
  });

  await routeThroughProxy(
    { setProxy: async (cfg) => { received = cfg; } },
    { pacScript, bypass: ["*.local"] },
  );
  assert.deepEqual(received, {
    mode: "pac_script",
    pacScript,
    proxyBypassRules: "<-loopback>,*.local",
  });
});
