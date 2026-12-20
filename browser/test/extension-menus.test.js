const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./fake-electron.js");
const { MenuStore } = require("../dist/extensions/menus.js");

const ID = "a".repeat(32);

function setup(manifest = { manifest_version: 3, background: { service_worker: "w.js" }, action: {} }) {
  const handlers = new Map();
  const dispatched = [];
  const extension = { id: ID, name: "Picker", path: "/x", manifest, noteUserGesture() {} };
  const service = {
    loaded: new Map([[ID, extension]]),
    get: (id) => (id === ID ? extension : null),
    onUnload: () => () => {},
    changed() {},
    router: { handle: (method, run) => handlers.set(method, run) },
    dispatch: (id, event, args) => dispatched.push([event, ...args]),
    tabInfo: () => ({ id: 3 }),
  };
  const store = new MenuStore(service);
  store.install(service);
  const caller = { extension };
  const call = (method, ...args) => handlers.get(`contextMenus.${method}`)(caller, ...args);
  const tab = { contentsId: 3, state: { url: "https://example.com/", title: "Example" } };
  const window = { host: { tabs: { active: tab } } };
  return { store, call, dispatched, window };
}

function params(extra = {}) {
  return {
    linkURL: "",
    selectionText: "",
    isEditable: false,
    mediaType: "none",
    srcURL: "",
    frameURL: "",
    pageURL: "https://example.com/",
    frame: null,
    ...extra,
  };
}

const titles = (items) => items.map((item) => (item.type === "separator" ? "-" : item.title));

test("items are grouped under the extension, with submenus and contexts", () => {
  const { store, call, window } = setup();
  call("create", { id: "paint", title: "Paint" });
  call("create", { id: "color", title: "Color" });
  call("create", { id: "red", parentId: "color", type: "radio", title: "Red" });
  call("create", { id: "blue", parentId: "color", type: "radio", title: "Blue" });
  call("create", { id: "link", title: "Link %s", contexts: ["link"], targetUrlPatterns: ["https://example.com/*"] });
  call("create", { id: "elsewhere", title: "Elsewhere", documentUrlPatterns: ["https://other.com/*"] });
  call("create", { id: "selected", title: "Look up “%s”", contexts: ["selection"] });
  call("create", { id: "action", title: "On the icon", contexts: ["action"] });

  const [group] = store.items(window, params(), "page");
  assert.equal(group.title, "Picker");
  assert.deepEqual(titles(group.children), ["Paint", "Color"]);
  const radios = group.children[1].children;
  assert.deepEqual(titles(radios), ["Red", "Blue"]);
  assert.deepEqual(radios.map((item) => item.checked), [true, false]);

  const [onLink] = store.items(window, params({ linkURL: "https://example.com/a" }), "page");
  assert.equal(onLink.title, "Link ");
  assert.deepEqual(store.items(window, params({ linkURL: "https://nope.com/a" }), "page"), []);
  const [onSelection] = store.items(window, params({ selectionText: "words" }), "page");
  assert.equal(onSelection.title, "Look up “words”");
  assert.deepEqual(titles(store.items(window, null, "action", ID)), ["On the icon"]);
});

test("clicks flip checkboxes, move the radio choice and reach onClicked", () => {
  const { store, call, dispatched, window } = setup();
  call("create", { id: "bold", type: "checkbox", title: "Bold" });
  call("create", { id: "a", type: "radio", title: "A" });
  call("create", { id: "b", type: "radio", title: "B" });
  const key = (id) => `${ID}/s:${id}`;
  store.click(window, key("bold"), params());
  store.click(window, key("b"), params());
  const [group] = store.items(window, params(), "page");
  assert.deepEqual(titles(group.children), ["Bold", "-", "A", "B"]);
  assert.deepEqual(group.children.map((item) => item.checked), [true, false, false, true]);
  const clicked = dispatched.filter(([event]) => event === "contextMenus.onClicked").map(([, info]) => info);
  assert.deepEqual(clicked.map((info) => [info.menuItemId, info.wasChecked, info.checked]), [["bold", false, true], ["b", false, true]]);
  assert.equal(clicked[0].pageUrl, "https://example.com/");
});

test("Chrome's errors for bad calls", () => {
  const { call } = setup();
  assert.throws(() => call("create", { title: "No id", generatedId: 1 }), /must pass an id parameter/);
  call("create", { id: "x", title: "X" });
  assert.throws(() => call("create", { id: "x", title: "X" }), /duplicate id x/);
  assert.throws(() => call("create", { id: "y" }), /must have a title/);
  assert.throws(() => call("create", { id: "z", title: "Z", parentId: "nope" }), /Cannot find menu item with id nope/);
  assert.throws(() => call("update", "x", { parentId: "x" }), /Cannot update menu item/);
  assert.throws(() => call("create", { id: "w", title: "W", documentUrlPatterns: ["nonsense"] }), /Invalid url pattern/);
  call("remove", "x");
  assert.throws(() => call("remove", "x"), /Cannot find menu item/);
});

test("the action menu shows at most six top-level items", () => {
  const { store, call, window } = setup();
  for (let i = 0; i < 8; i++) call("create", { id: `i${i}`, title: `Item ${i}`, contexts: ["action"] });
  assert.equal(store.items(window, null, "action", ID).length, 6);
});
