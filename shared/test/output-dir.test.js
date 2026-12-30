const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { outputDir } = require("../dist/index.js");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "tb-output-"));
const mode = (file) => fs.statSync(file).mode & 0o777;

test("recordings and screenshots go in a folder only this user can open", () => {
  const root = path.join(base, "new");
  assert.equal(outputDir("recordings", root), path.join(root, "recordings"));
  assert.equal(outputDir("screenshots", root), path.join(root, "screenshots"));
  assert.equal(mode(root), 0o700);
});

test("a folder that others can open is closed to them, and a link is refused", () => {
  const open = path.join(base, "open");
  fs.mkdirSync(open);
  fs.chmodSync(open, 0o777);
  outputDir("recordings", open);
  assert.equal(mode(open), 0o700);
  const link = path.join(base, "link");
  fs.symlinkSync(open, link);
  assert.throws(() => outputDir("recordings", link), /another user/);
});
