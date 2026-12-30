const assert = require("node:assert/strict");
const { test } = require("node:test");

const electron = require("./fake-electron.js");
const { handleFrom, listenFrom, onContentsCreated } = require("../dist/extensions/engine/session-events.js");

test("messages and new pages only reach the engine of their own session", async () => {
  const [first, second, other] = ["first", "second", "other"].map((name) => new electron.FakeSession(name));
  const seen = [];
  for (const session of [first, second]) {
    handleFrom(session, "call", (_event, value) => `${session.name} ${value}`);
    listenFrom(session, "listen", () => seen.push(`listen ${session.name}`));
    onContentsCreated(session, () => seen.push(`page ${session.name}`));
  }
  const call = electron.invokeHandlers.get("call");
  assert.equal(await call({ sender: { session: first } }, 1), "first 1");
  assert.equal(await call({ sender: { session: second } }, 2), "second 2");
  assert.throws(() => call({ sender: { session: other } }, 3), /only available to extensions/);
  for (const session of [second, other]) {
    electron.ipcMain.emit("listen", { sender: { session } });
    electron.app.emit("web-contents-created", {}, { session });
  }
  assert.deepEqual(seen, ["listen second", "page second"]);
});
