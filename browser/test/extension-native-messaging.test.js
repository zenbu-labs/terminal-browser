const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

require("./fake-electron.js");
const { NATIVE_ERRORS, NativeMessaging, encodeNativeMessage, findNativeHost, isValidHostName, nativeHostDirs } = require(
  "../dist/extensions/native-messaging.js",
);

const ID = "a".repeat(32);
const ECHO = path.resolve(__dirname, "e2e/extensions/echo-host/host.mjs");

function hostsDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-native-test-"));
  process.env.TERMINAL_BROWSER_NATIVE_MESSAGING_HOSTS = dir;
  return dir;
}

function register(dir, name, overrides = {}) {
  const launcher = path.join(dir, `${name}.sh`);
  fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${ECHO}" "$@"\n`, { mode: 0o755 });
  const manifest = { name, description: "echo", path: launcher, type: "stdio", allowed_origins: [`chrome-extension://${ID}/`], ...overrides };
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(manifest));
  return launcher;
}

function fakeService() {
  const sent = [];
  return {
    sent,
    session: { serviceWorkers: new EventEmitter() },
    onUnload() {},
    events: {
      sendToWorker: (_worker, event, args) => sent.push({ event, args }),
      sendToFrame: (_frame, event, args) => sent.push({ event, args }),
    },
  };
}

const workerCaller = () => ({ kind: "worker", extension: { id: ID }, worker: { versionId: 1, startTask: () => ({ end() {} }) } });

test("host names follow Chrome's rules", () => {
  assert.ok(isValidHostName("com.example.host_1"));
  for (const name of ["Com.Example", "com..example", ".com", "com-example", ""]) assert.equal(isValidHostName(name), false, name);
});

test("the host folders can be replaced for tests", () => {
  const dir = hostsDir();
  assert.deepEqual(nativeHostDirs(), [dir]);
});

test("a host is found only with a valid manifest that allows the extension", () => {
  const dir = hostsDir();
  const launcher = register(dir, "com.tb.echo");
  assert.deepEqual(findNativeHost("com.tb.echo", ID), { path: launcher });
  assert.throws(() => findNativeHost("Bad Name", ID), { message: NATIVE_ERRORS.invalidName });
  assert.throws(() => findNativeHost("com.tb.missing", ID), { message: NATIVE_ERRORS.notFound });
  assert.throws(() => findNativeHost("com.tb.echo", "b".repeat(32)), { message: NATIVE_ERRORS.forbidden });
  register(dir, "com.tb.relative", { path: "relative/host" });
  assert.throws(() => findNativeHost("com.tb.relative", ID), { message: NATIVE_ERRORS.notFound });
  register(dir, "com.tb.wrong", { type: "socket" });
  assert.throws(() => findNativeHost("com.tb.wrong", ID), { message: NATIVE_ERRORS.notFound });
});

test("messages are JSON behind a native-endian 32-bit length", () => {
  const encoded = encodeNativeMessage({ a: 1 });
  assert.equal(encoded.readUInt32LE(0), 7);
  assert.equal(encoded.subarray(4).toString(), '{"a":1}');
});

test("sendNativeMessage starts the host with the extension's origin and resolves with its reply", async () => {
  const dir = hostsDir();
  register(dir, "com.tb.echo");
  const native = new NativeMessaging(fakeService());
  const reply = await native.sendOnce(workerCaller(), "com.tb.echo", { text: "hi" });
  assert.deepEqual(reply, { echo: "hi", n: 1, origin: `chrome-extension://${ID}/` });
});

test("a port delivers every reply to the context that opened it, then closes", async () => {
  const dir = hostsDir();
  register(dir, "com.tb.echo");
  const service = fakeService();
  const native = new NativeMessaging(service);
  const caller = workerCaller();
  native.connect(caller, 5, "com.tb.echo");
  native.post(caller, 5, { text: "one" });
  native.post(caller, 5, { text: "two" });
  const deadline = Date.now() + 5000;
  while (service.sent.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(
    service.sent.map(({ event, args }) => [event, args[0], args[1].echo]),
    [
      ["runtime.nativeMessage", 5, "one"],
      ["runtime.nativeMessage", 5, "two"],
    ],
  );
  native.disconnect(caller, 5);
  assert.throws(() => native.connect({ ...caller, extension: { id: ID } }, "not a number", "com.tb.echo"), { message: NATIVE_ERRORS.io });
});
