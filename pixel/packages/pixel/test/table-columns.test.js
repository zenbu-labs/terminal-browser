const test = require("node:test");
const assert = require("node:assert/strict");

const { columnNeed, planColumns, tableChrome } = require("../dist/react/table-columns.js");

const total = (widths) => widths.reduce((sum, width) => sum + width, 0);
const prose = "Long test files start late and run alone for about two minutes on every push to a branch ".repeat(2).trim();

test("columns keep their full width when the table fits", () => {
  assert.deepEqual(planColumns([{ natural: 5, word: 5 }, { natural: 20, word: 8 }], 40), [5, 20]);
});

test("a short column keeps its words while long text wraps", () => {
  const needs = [columnNeed(["PR", "\uFFFC#536"]), columnNeed(["What it fixes", prose]), columnNeed(["Status", "In progress"])];
  const widths = planColumns(needs, 70);
  assert.equal(widths[0], 7);
  assert.ok(widths[2] > 10.99);
  assert.ok(total(widths) <= 70 && total(widths) > 69.9);
});

test("a column is at least as wide as its longest word", () => {
  const needs = [columnNeed(["pollIntervalSeconds is used"]), columnNeed([prose]), columnNeed([prose])];
  assert.ok(planColumns(needs, 50)[0] >= 19);
});

test("a very long word leaves room for the other columns", () => {
  const needs = [columnNeed(["x".repeat(200)]), columnNeed([prose])];
  assert.ok(planColumns(needs, 60)[1] >= 25);
});

test("the longest words shrink first when the words do not all fit", () => {
  const widths = planColumns([{ natural: 4, word: 4 }, { natural: 60, word: 20 }, { natural: 60, word: 20 }], 24);
  assert.equal(widths[0], 4);
  assert.ok(Math.abs(widths[1] - 10) < 0.01 && Math.abs(widths[2] - 10) < 0.01);
});

test("an emoji with a variation selector takes two columns", () => {
  assert.deepEqual(columnNeed(["\u2764\uFE0F".repeat(4)]), { natural: 8, word: 8 });
});

test("words that fit exactly in a grid of cells stay whole", () => {
  const chrome = tableChrome({ columns: 2, separator: 1, frame: 1, padding: 7.8, unit: 8 });
  assert.equal(chrome, 53);
  const widths = planColumns([{ natural: 7, word: 7 }, { natural: 40, word: 8 }], (176 - chrome) / 8);
  assert.equal(widths[0], 7);
  assert.ok(widths[1] >= 8);
});

test("spacing keeps its exact size when pixels are drawn", () => {
  assert.equal(tableChrome({ columns: 2, separator: 1, frame: 1, padding: 7.5, unit: 1 }), 32);
});
