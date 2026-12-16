const assert = require("node:assert/strict");
const { test } = require("node:test");

const { evaluateGraphicsProbe } = require("../dist/terminal/graphics.js");

const DA1 = "\x1b[?62;22c";
const KITTY_OK = "\x1b_Gi=4207;OK\x1b\\";
const KITTY_ERROR = "\x1b_Gi=4207;EINVAL\x1b\\";

test("a direct DA1 reply without a graphics reply is unsupported", () => {
  assert.equal(evaluateGraphicsProbe(DA1, false), "unsupported");
});

test("tmux's own DA1 reply does not end a wrapped probe", () => {
  assert.equal(evaluateGraphicsProbe(DA1, true), null);
});

test("a kitty graphics reply decides the probe in either context", () => {
  assert.equal(evaluateGraphicsProbe(`${DA1}${KITTY_OK}`, true), "supported");
  assert.equal(evaluateGraphicsProbe(`${DA1}${KITTY_ERROR}`, true), "unsupported");
  assert.equal(evaluateGraphicsProbe(KITTY_OK, false), "supported");
  assert.equal(evaluateGraphicsProbe(KITTY_ERROR, false), "unsupported");
});

test("an empty buffer keeps waiting", () => {
  assert.equal(evaluateGraphicsProbe("", true), null);
  assert.equal(evaluateGraphicsProbe("", false), null);
});
