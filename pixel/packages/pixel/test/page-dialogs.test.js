const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-dialogs-"));
const ipc = new EventEmitter();
const preloads = [];
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? { app: { getPath: () => userData }, ipcMain: ipc } : load.call(this, request, ...rest);
};

const { PageDialogs, enablePagePrompts } = require("../dist/web/dialogs.js");

enablePagePrompts({ registerPreloadScript: (script) => preloads.push(script) });

let nextId = 1;
function fakeContents(url = "https://example.com/page") {
  const contents = new EventEmitter();
  contents.id = nextId++;
  contents.getURL = () => url;
  contents.isDestroyed = () => false;
  contents.on("-run-dialog", () => assert.fail("electron's own dialog listener ran"));
  return contents;
}

function runDialog(contents, info) {
  return new Promise((resolve) =>
    contents.emit("-run-dialog", info, (success, text) => resolve({ success, text })),
  );
}

function prompt(contents, message, defaultText) {
  return new Promise((resolve) => {
    const event = {
      sender: contents,
      senderFrame: { origin: "https://example.com" },
      set returnValue(value) {
        resolve(value);
      },
    };
    ipc.emit("pixel:prompt", event, message, defaultText);
  });
}

test("the page gets a prompt that asks through a preload", () => {
  assert.equal(preloads.length, 1);
  assert.match(fs.readFileSync(preloads[0].filePath, "utf8"), /window\.prompt/);
});

test("confirm goes to the handler instead of electron's native message box", async () => {
  const seen = [];
  const dialogs = new PageDialogs(() => async (request) => (seen.push(request), { accepted: true }));
  const contents = fakeContents();
  dialogs.watch(contents);
  const answer = await runDialog(contents, {
    frame: { origin: "https://embedded.example.org" },
    dialogType: "confirm",
    messageText: "Delete everything?",
    defaultPromptText: "",
  });
  assert.deepEqual(answer, { success: true, text: "" });
  assert.equal(seen[0].type, "confirm");
  assert.equal(seen[0].message, "Delete everything?");
  assert.equal(seen[0].origin, "https://embedded.example.org");
  assert.equal(seen[0].embedder, "https://example.com");
});

test("prompt answers with the typed text, or null when cancelled", async () => {
  const answers = [{ accepted: true, text: "rob" }, { accepted: false }];
  const dialogs = new PageDialogs(() => async () => answers.shift());
  const contents = fakeContents();
  dialogs.watch(contents);
  assert.equal(await prompt(contents, "What is your name?", "anon"), "rob");
  assert.equal(await prompt(contents, "What is your name?", "anon"), null);
});

test("a prompt from a page nobody watches returns null at once", async () => {
  assert.equal(await prompt(fakeContents(), "Name?", ""), null);
});

test("without a handler dialogs are dismissed and leaving is allowed", async () => {
  const dialogs = new PageDialogs(() => null);
  const contents = fakeContents();
  dialogs.watch(contents);
  const confirmed = await runDialog(contents, {
    frame: null,
    dialogType: "confirm",
    messageText: "Sure?",
    defaultPromptText: "",
  });
  assert.equal(confirmed.success, false);
  const leave = await dialogs.ask(contents, { type: "beforeunload", message: "", defaultText: "", origin: "" });
  assert.equal(leave.accepted, true);
});

test("chromium cancelling the page's dialogs answers them and aborts the handler", async () => {
  let signal = null;
  const dialogs = new PageDialogs(() => (request) => {
    signal = request.signal;
    return new Promise(() => {});
  });
  const contents = fakeContents();
  dialogs.watch(contents);
  const pending = runDialog(contents, {
    frame: null,
    dialogType: "alert",
    messageText: "Hi",
    defaultPromptText: "",
  });
  contents.emit("-cancel-dialogs", { resetState: false });
  assert.equal((await pending).success, false);
  assert.equal(signal.aborted, true);
});
