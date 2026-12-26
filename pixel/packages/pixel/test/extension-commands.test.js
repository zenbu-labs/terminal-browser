const assert = require("node:assert/strict");
const { test } = require("node:test");

const { chromeShortcutText, commandsFor, parseChromeShortcut } = require("../dist/extensions/commands.js");
const { ExtensionController } = require("../dist/extensions/create.js");
const { extensionDir, fakeEngine, memoryState, snapshot } = require("./extension-kit.js");

const manifest = { commands: { "toggle-feature": { description: "Toggle" } } };
const record = (shortcut) => ({ shortcuts: { "toggle-feature": shortcut } });
const shortcutOn = (platform, recorded) => commandsFor(manifest, record(recorded), platform)[0].shortcut;

const press = (key, mods = {}) => ({ kind: "press", key, mods: { super: false, ctrl: false, alt: false, shift: false, ...mods } });

async function controllerWith(...commands) {
  const controller = new ExtensionController({ state: memoryState(), reservedShortcuts: ["cmd+r", "ctrl+r"] });
  const { engine, calls } = fakeEngine();
  controller.connect(engine);
  const ids = [];
  for (const entry of commands) ids.push((await controller.loadUnpacked(extensionDir({ commands: entry }))).id);
  controller.changed(snapshot(ids));
  calls.length = 0;
  return { controller, calls, ids };
}

test("shortcuts recorded on the shortcuts page keep their keys", () => {
  assert.equal(shortcutOn("darwin", "MacCtrl+Shift+Y"), "ctrl+shift+y");
  assert.equal(shortcutOn("darwin", "Command+Shift+Y"), "cmd+shift+y");
  assert.equal(shortcutOn("darwin", "Alt+Shift+Y"), "alt+shift+y");
  assert.equal(shortcutOn("darwin", "MacCtrl+Comma"), "ctrl+,");
  assert.equal(shortcutOn("linux", "Ctrl+Shift+Y"), "ctrl+shift+y");
  assert.equal(shortcutOn("darwin", ""), "");
});

test("manifest shortcuts follow Chrome's rules", () => {
  assert.equal(parseChromeShortcut("Shift+Y", "linux"), null);
  assert.equal(parseChromeShortcut("Ctrl+Alt+Y", "linux"), null);
  assert.deepEqual(parseChromeShortcut("Ctrl+Shift+Y", "darwin"), { key: "y", super: true, ctrl: false, alt: false, shift: true });
  assert.equal(chromeShortcutText({ key: "y", super: true, ctrl: false, alt: false, shift: true }, "darwin"), "⇧⌘Y");
  assert.equal(chromeShortcutText({ key: "y", super: false, ctrl: true, alt: false, shift: true }, "linux"), "Ctrl+Shift+Y");
  const many = Object.fromEntries(["a", "b", "c", "d", "e"].map((key) => [key, { suggested_key: `Alt+Shift+${key.toUpperCase()}` }]));
  const shortcuts = commandsFor({ commands: many }, { shortcuts: {} }, "linux").map((command) => command.shortcut);
  assert.deepEqual(shortcuts, ["alt+shift+a", "alt+shift+b", "alt+shift+c", "alt+shift+d", ""]);
});

test("a shortcut Chrome wouldn't accept can't be saved", async () => {
  const { controller, ids: [id] } = await controllerWith({ "toggle-feature": {} });
  assert.throws(() => controller.setShortcut(id, "toggle-feature", "Shift+Y"), /Invalid shortcut/);
  assert.throws(() => controller.setShortcut(id, "toggle-feature", "Hyper+Y"), /Invalid shortcut/);
  controller.setShortcut(id, "toggle-feature", "Ctrl+Shift+Y");
  assert.equal(controller.commands(id)[0].shortcut, process.platform === "darwin" ? "cmd+shift+y" : "ctrl+shift+y");
  controller.setShortcut(id, "toggle-feature", "");
  assert.equal(controller.commands(id)[0].shortcut, "");
});

test("a shortcut runs its command, and the app's own shortcuts win over suggested ones", async () => {
  const reload = process.platform === "darwin" ? "Command+R" : "Ctrl+R";
  const { controller, calls, ids: [first, second] } = await controllerWith(
    { paint: { suggested_key: "Alt+Shift+P" }, _execute_action: {}, reload: { suggested_key: reload } },
    { paint: { suggested_key: "Alt+Shift+P" } },
  );
  controller.setShortcut(first, "_execute_action", "Alt+Shift+U");
  calls.length = 0;

  assert.equal(controller.handleKey(press("p", { alt: true, shift: true }), "tab"), true);
  assert.equal(controller.handleKey(press("u", { alt: true, shift: true }), "tab"), true);
  assert.equal(controller.handleKey(press("r", process.platform === "darwin" ? { super: true } : { ctrl: true }), "tab"), false);
  assert.equal(controller.handleKey({ ...press("p", { alt: true, shift: true }), kind: "release" }, "tab"), false);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [
    ["runCommand", first, "paint", "tab"],
    ["runCommand", first, "_execute_action", "tab"],
  ]);

  const listed = controller.commands(first);
  assert.deepEqual(listed.map((command) => command.name), ["paint", "_execute_action", "reload"]);
  assert.equal(listed[2].shortcut, "");
  assert.equal(controller.commands(second)[0].shortcut, "");
});
