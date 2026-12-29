const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");

const { pageMenuGroups } = require("../dist/session/page-menu.js");

const platform = Object.getOwnPropertyDescriptor(process, "platform");
afterEach(() => Object.defineProperty(process, "platform", platform));

function copyShortcut(os) {
  Object.defineProperty(process, "platform", { ...platform, value: os });
  const params = { linkURL: "", mediaType: "none", srcURL: "", isEditable: false, editFlags: {}, selectionText: "text" };
  const groups = pageMenuGroups(params, { searchEngine: null, canCopyImage: false, canGoBack: false, canGoForward: false, shortcut: () => "" });
  return groups.flat().find((item) => item.id === "copy").shortcut;
}

test("the page menu shows the copy shortcut of the platform", () => {
  assert.equal(copyShortcut("darwin"), "cmd+c");
  assert.equal(copyShortcut("linux"), "alt+c");
});
