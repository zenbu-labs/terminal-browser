const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const { test } = require("node:test");

let dialogResult;
let dialogCalls;
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "../react") return {};
  return request === "electron" ? {
    app: { focus: (options) => dialogCalls.push(["focus", options]) },
    dialog: { showOpenDialog: async (...args) => {
      dialogCalls.push(["dialog", ...args]);
      return dialogResult;
    } },
  } : load.call(this, request, ...rest);
};

const { PageHost } = require("../dist/web/host.js");
const { PopupWindow } = require("../dist/web/popup.js");
const { PageInput } = require("../dist/web/input.js");
const settle = () => new Promise((resolve) => setImmediate(resolve));
const mods = { shift: false, alt: false, ctrl: false, super: false };

function page(Type, attributes = ["type", "file"]) {
  const calls = [];
  const debug = new EventEmitter();
  debug.attach = (version) => calls.push(["attach", version]);
  debug.sendCommand = async (method, params) => {
    calls.push([method, params]);
    return method === "DOM.describeNode" ? { node: { attributes } } : {};
  };
  const contents = new EventEmitter();
  Object.assign(contents, {
    debugger: debug,
    getURL: () => "https://example.com/upload",
    focus: () => {},
    setWindowOpenHandler: () => {},
    sendInputEvent: (event) => calls.push(["input", event]),
  });
  const window = new EventEmitter();
  Object.assign(window, { webContents: contents, focus: () => {} });
  dialogCalls = [];
  dialogResult = { canceled: false, filePaths: ["/test/one.txt"] };
  const instance = Object.assign(Object.create(Type.prototype), {
    window, cdpAttached: false, cdpReady: null, cdpEventHandlers: new Map(), background: "#ffffff",
  });
  return { instance, calls, debug, window };
}

for (const Type of [PageHost, PopupWindow]) {
  for (const [name, mode, attributes, properties, files] of [
    ["single file", "selectSingle", ["type", "file"], ["openFile"], ["/test/one.txt"]],
    ["multiple files", "selectMultiple", ["type", "file", "multiple", ""], ["openFile", "multiSelections"], ["/test/one.txt", "/test/two.txt"]],
    ["directory", "selectMultiple", ["type", "file", "webkitdirectory", ""], ["openDirectory"], ["/test/folder"]],
    ["attribute value named webkitdirectory", "selectSingle", ["id", "webkitdirectory", "type", "file"], ["openFile"], ["/test/one.txt"]],
  ]) {
    test(`${Type.name} uses a parentless chooser for ${name}`, async () => {
      const { instance, calls, debug } = page(Type, attributes);
      dialogResult.filePaths = files;
      await instance.attachCdp();
      assert.ok(calls.some(([method, params]) => method === "Page.setInterceptFileChooserDialog" && params.enabled));
      debug.emit("message", {}, "Page.fileChooserOpened", { mode, backendNodeId: 42 });
      await settle();
      assert.deepEqual(dialogCalls, [["focus", { steal: true }], ["dialog", { properties }]]);
      assert.deepEqual(calls.at(-1), ["DOM.setFileInputFiles", { files, backendNodeId: 42 }]);
    });
  }

  test(`${Type.name} leaves the input unchanged on Cancel`, async () => {
    const { instance, calls, debug } = page(Type);
    await instance.attachCdp();
    dialogResult = { canceled: true, filePaths: [] };
    debug.emit("message", {}, "Page.fileChooserOpened", { mode: "selectSingle", backendNodeId: 42 });
    await settle();
    assert.equal(dialogCalls.length, 2);
    assert.equal(calls.some(([method]) => method === "DOM.setFileInputFiles"), false);
  });

  test(`${Type.name} tolerates the input disappearing while a chooser is open`, async () => {
    const { instance, calls, debug } = page(Type);
    await instance.attachCdp();
    const send = debug.sendCommand;
    debug.sendCommand = (method, params) => method === "DOM.setFileInputFiles"
      ? Promise.reject(new Error("Node no longer exists")) : send(method, params);
    debug.emit("message", {}, "Page.fileChooserOpened", { mode: "selectSingle", backendNodeId: 42 });
    await settle();
    assert.equal(dialogCalls.length, 2);
    assert.equal(calls.some(([method]) => method === "DOM.describeNode"), true);
  });
}

test("the main page's first pointer event waits for chooser interception", async () => {
  const { instance, calls, debug, window } = page(PageHost);
  let ready;
  const send = debug.sendCommand;
  debug.sendCommand = (method, params) => method === "Page.setInterceptFileChooserDialog"
    ? new Promise((resolve) => { ready = resolve; }) : send(method, params);
  const input = new PageInput({
    contents: () => window.webContents,
    scale: () => 1,
    focus: () => instance.focusContent(),
  });
  input.pointer({ kind: "down", button: "left", x: 10, y: 20, mods });
  await settle();
  assert.equal(calls.some(([method]) => method === "input"), false);
  ready({});
  await settle();
  assert.equal(calls.at(-1)[0], "input");
});

test("a popup's first pointer event waits for chooser interception", async () => {
  const { calls, debug, window } = page(PopupWindow);
  let ready;
  const send = debug.sendCommand;
  debug.sendCommand = (method, params) => method === "Page.setInterceptFileChooserDialog"
    ? new Promise((resolve) => { ready = resolve; }) : send(method, params);
  const popup = new PopupWindow(window, {}, { width: 600, height: 400 }, 1, () => 1, () => {}, () => {});
  popup.input.pointer({ kind: "down", button: "left", x: 10, y: 20, mods });
  await settle();
  assert.equal(calls.some(([method]) => method === "input"), false);
  ready({});
  await settle();
  assert.equal(calls.at(-1)[0], "input");
});
