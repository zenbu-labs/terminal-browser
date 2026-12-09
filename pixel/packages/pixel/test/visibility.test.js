const assert = require("node:assert/strict");
const { test } = require("node:test");

const { onTerminalVisibleChange, publishTerminalVisible, terminalVisible } = require("../dist/react/visibility.js");

test("visibility starts visible and only notifies when it changes", () => {
  assert.equal(terminalVisible(), true);
  const seen = [];
  const stop = onTerminalVisibleChange(() => seen.push(terminalVisible()));
  publishTerminalVisible(true);
  publishTerminalVisible(false);
  publishTerminalVisible(false);
  publishTerminalVisible(true);
  stop();
  publishTerminalVisible(false);
  assert.deepEqual(seen, [false, true]);
  assert.equal(terminalVisible(), false);
});
