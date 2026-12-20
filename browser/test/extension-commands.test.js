const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.XDG_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tb-commands-data-"));
process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tb-commands-config-"));
require("./fake-electron.js");

const shared = require("shared");
const { CommandStore, chromeShortcutText, commandsFor, parseChromeShortcut } = require("../dist/extensions/commands.js");

const manifest = { commands: { "toggle-feature": { description: "Toggle" } } };
const record = (shortcut) => ({ shortcuts: { "toggle-feature": shortcut } });
const shortcutOn = (platform, recorded) => commandsFor(manifest, record(recorded), platform)[0].shortcut;

function fakeService(extensions = []) {
  const handlers = new Map();
  const dispatched = [];
  const activated = [];
  const loaded = new Map(extensions.map((extension) => [extension.id, extension]));
  return {
    loaded,
    handlers,
    dispatched,
    activated,
    get: (id) => loaded.get(id) ?? null,
    changed() {},
    router: { handle: (method, run) => handlers.set(method, run) },
    dispatch: (id, event, args) => dispatched.push([id, event, ...args]),
    actions: { activate: (_window, id) => activated.push(id) },
    tabInfo: (_extension, { tab }) => ({ id: tab.contentsId }),
  };
}

function extension(id, commands, shortcuts = {}) {
  return { id, manifest: { commands }, record: { id, shortcuts }, noteUserGesture() {} };
}

const press = (key, mods = {}) => ({ kind: "press", key, mods: { super: false, ctrl: false, alt: false, shift: false, ...mods } });

// The shortcuts page records what Chrome's does: on a Mac, Command is "Command" and Control is "MacCtrl".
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

test("the shortcuts page can't save a shortcut Chrome wouldn't accept", () => {
  const id = "e".repeat(32);
  shared.saveExtension({
    id, path: "/x", version: "1", name: "X", source: "unpacked", enabled: true, disabledReason: null, pinned: false,
    grantedPermissions: [], grantedOrigins: [], shortcuts: {}, installedAt: 0, updatedAt: 0, lastUpdateCheck: null,
  });
  const store = new CommandStore(fakeService());
  assert.throws(() => store.setShortcut(id, "toggle-feature", "Shift+Y"), /Invalid shortcut/);
  assert.throws(() => store.setShortcut(id, "toggle-feature", "Hyper+Y"), /Invalid shortcut/);
  store.setShortcut(id, "toggle-feature", process.platform === "darwin" ? "MacCtrl+Shift+Y" : "Ctrl+Shift+Y");
  assert.equal(shared.getExtension(id).shortcuts["toggle-feature"], process.platform === "darwin" ? "MacCtrl+Shift+Y" : "Ctrl+Shift+Y");
  store.setShortcut(id, "toggle-feature", "");
  assert.equal(shared.getExtension(id).shortcuts["toggle-feature"], "");
});

test("a shortcut runs its command, and browser shortcuts win over suggested ones", () => {
  const reload = process.platform === "darwin" ? "Command+R" : "Ctrl+R";
  const first = extension("a".repeat(32), {
    paint: { suggested_key: "Alt+Shift+P" },
    _execute_action: {},
    reload: { suggested_key: reload },
  }, { _execute_action: "Alt+Shift+U" });
  const second = extension("b".repeat(32), { paint: { suggested_key: "Alt+Shift+P" } });
  const service = fakeService([first, second]);
  const store = new CommandStore(service);
  store.install(service);
  const tab = { contentsId: 9 };
  const window = { host: { tabs: { active: tab } } };

  assert.equal(store.handleKey(window, press("p", { alt: true, shift: true })), true);
  assert.deepEqual(service.dispatched, [[first.id, "commands.onCommand", "paint", { id: 9 }]]);
  assert.equal(store.handleKey(window, press("u", { alt: true, shift: true })), true);
  assert.deepEqual(service.activated, [first.id]);
  assert.equal(store.handleKey(window, press("r", process.platform === "darwin" ? { super: true } : { ctrl: true })), false);
  assert.equal(store.handleKey(window, { ...press("p", { alt: true, shift: true }), kind: "release" }), false);

  const listed = service.handlers.get("commands.getAll")({ extension: first });
  assert.deepEqual(listed.map((command) => command.name), ["paint", "_execute_action", "reload"]);
  assert.equal(listed[2].shortcut, "");
  assert.equal(service.handlers.get("commands.getAll")({ extension: second })[0].shortcut, "");
});
