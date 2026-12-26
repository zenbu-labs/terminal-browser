const assert = require("node:assert/strict");
const { test } = require("node:test");

const { AddressKeyword } = require("../dist/session/address-keyword.js");

const press = (key) => ({ kind: "press", key, mods: { super: false, ctrl: false, alt: false, shift: false } });

function setup() {
  const calls = [];
  const keyword = { extensionId: "x", keyword: "god", name: "God", icon: null };
  let rows = [];
  const extensions = {
    keywords: () => [keyword],
    startKeyword: (started) => ({
      keyword: started,
      rows: () => rows,
      change: (text) => calls.push(["change", text]),
      enter: (index, disposition) => calls.push(["enter", index, disposition]),
      delete: (index) => calls.push(["delete", index]),
      cancel: () => calls.push(["cancel"]),
    }),
  };
  const address = new AddressKeyword(() => extensions, () => {});
  const suggest = (...contents) => (rows = contents.map((content) => ({ content, description: [{ text: content, styles: [] }], deletable: false })));
  return { address, calls, suggest };
}

test("a keyword and a space turn the address bar over to the extension", () => {
  const { address, calls, suggest } = setup();
  assert.equal(address.type("go"), "go");
  assert.equal(address.active, false);
  assert.equal(address.type("god "), "");
  assert.equal(address.active, true);
  assert.equal(address.view().name, "God");
  address.type("hello");
  suggest("hello", "god-hello");
  assert.equal(address.view().rows.length, 2);
  address.key(press("down"), "currentTab");
  assert.equal(address.view().index, 1);
  assert.deepEqual(address.key(press("enter"), "currentTab"), { text: "", done: true });
  assert.deepEqual(calls, [["change", ""], ["change", "hello"], ["enter", 1, "currentTab"]]);
  assert.equal(address.active, false);
});

test("tab starts a typed keyword, and backspace on an empty field gives the word back", () => {
  const { address, calls } = setup();
  address.type("god");
  assert.deepEqual(address.captureKeys(), ["tab"]);
  assert.deepEqual(address.key(press("tab"), "currentTab"), { text: "", done: false });
  assert.equal(address.captureKeys().includes("backspace"), true);
  assert.deepEqual(address.key(press("backspace"), "currentTab"), { text: "god", done: false });
  assert.equal(address.active, false);
  assert.deepEqual(calls.at(-1), ["cancel"]);
  assert.deepEqual(address.captureKeys(), ["tab"]);
});
