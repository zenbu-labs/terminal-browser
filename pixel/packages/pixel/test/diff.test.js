const test = require("node:test");
const assert = require("node:assert/strict");

require("../dist/react/node-binding.js");
const { diff } = require("../dist/core.js");

test("diff treats a lone carriage return as the end of a line", () => {
  const rows = diff("a\rb\rc\n", "a\rB\rc\n");
  assert.deepEqual(
    rows.map(({ kind, text, oldLine, newLine }) => [kind, text, oldLine, newLine]),
    [
      ["context", "a", 1, 1],
      ["del", "b", 2, undefined],
      ["add", "B", undefined, 2],
      ["context", "c", 3, 3],
    ],
  );
});
