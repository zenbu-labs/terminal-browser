const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { directoryDisplayName, readManifestFile } = require("../dist/extensions/records.js");

function extension(manifest, messages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-manifest-text-"));
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  if (messages) {
    fs.mkdirSync(path.join(dir, "_locales", "en"), { recursive: true });
    fs.writeFileSync(path.join(dir, "_locales", "en", "messages.json"), JSON.stringify(messages));
  }
  return dir;
}

test("a manifest reads its text from the extension's messages", () => {
  const dir = extension(
    {
      name: "__MSG_extName__ BETA",
      description: "__MSG_ExtDescription__",
      default_locale: "en",
      commands: { go: { description: "__MSG_go__" } },
      icons: { 16: "icon.png" },
      permissions: ["storage"],
    },
    { extName: { message: "Monkey" }, extDescription: { message: "Runs scripts" }, go: { message: "Go $1" } },
  );
  const manifest = readManifestFile(dir);
  assert.equal(manifest.name, "Monkey BETA");
  assert.equal(manifest.description, "Runs scripts");
  assert.equal(manifest.commands.go.description, "Go $1");
  assert.deepEqual(manifest.icons, { 16: "icon.png" });
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.equal(directoryDisplayName(dir, manifest), "Monkey BETA");
});

test("a manifest keeps placeholders that have no message", () => {
  const manifest = { name: "__MSG_missing__", default_locale: "en" };
  assert.equal(readManifestFile(extension(manifest, {})).name, "__MSG_missing__");
  assert.equal(readManifestFile(extension(manifest)).name, "__MSG_missing__");
});
