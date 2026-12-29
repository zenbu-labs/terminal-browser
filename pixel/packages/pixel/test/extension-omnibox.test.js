const assert = require("node:assert/strict");
const { test } = require("node:test");

const { ExtensionController } = require("../dist/extensions/create.js");
const { parseDescription } = require("../dist/extensions/omnibox-xml.js");
const { extensionDir, fakeEngine, memoryState, snapshot } = require("./extension-kit.js");

test("descriptions keep Chrome's match, dim and url styles", () => {
  assert.deepEqual(parseDescription("God: <match>hi</match> <dim>&amp; more</dim>"), [
    { text: "God: ", styles: [] },
    { text: "hi", styles: ["match"] },
    { text: " ", styles: [] },
    { text: "& more", styles: ["dim"] },
  ]);
  assert.deepEqual(parseDescription("<url><match>a</match>.com</url>"), [
    { text: "a", styles: ["url", "match"] },
    { text: ".com", styles: ["url"] },
  ]);
});

test("broken descriptions fail with Chrome's XML error", () => {
  assert.throws(
    () => parseDescription("<match>unclosed"),
    {
      message:
        "Invalid XML: bad content: Entity: line 1: parser error : Opening and ending tag mismatch: match line 1 and fragment\n<fragment><match>unclosed</fragment>",
    },
  );
  assert.throws(() => parseDescription("a & b"), /EntityRef: expecting ';'/);
});

async function start() {
  const controller = new ExtensionController({ state: memoryState() });
  const { engine, calls } = fakeEngine();
  controller.connect(engine);
  const { id } = await controller.loadUnpacked(extensionDir({ name: "God", omnibox: { keyword: "god" } }));
  assert.deepEqual(controller.keywords(), []);
  controller.changed(snapshot([id]));
  const sent = () => calls.filter(([method]) => method === "omnibox").map(([, , event, args]) => [event, ...args]);
  return { controller, id, sent, keyword: controller.keywords()[0] };
}

test("typing after a keyword sends the omnibox events in Chrome's order", async () => {
  const { controller, id, sent, keyword } = await start();
  assert.deepEqual([keyword.extensionId, keyword.keyword, keyword.name], [id, "god", "God"]);
  let changes = 0;
  const input = controller.startKeyword(keyword, () => changes++);
  input.change("hello");
  const requestId = sent().at(-1)[2];
  controller.omniboxRows(id, requestId, [{ content: "god-hello", description: [{ text: "God hello", styles: [] }], deletable: true }]);
  assert.equal(input.rows().length, 2);
  assert.ok(changes > 0);
  input.enter(1, "currentTab");
  input.cancel();
  assert.deepEqual(sent(), [
    ["omnibox.onInputStarted"],
    ["omnibox.onInputChanged", "hello", requestId],
    ["omnibox.onInputEntered", "god-hello", "currentTab"],
  ]);
});

test("suggestions for older text are ignored", async () => {
  const { controller, id, sent, keyword } = await start();
  const input = controller.startKeyword(keyword, () => {});
  input.change("a");
  const first = sent().at(-1)[2];
  input.change("ab");
  controller.omniboxRows(id, first, [{ content: "old", description: [], deletable: false }]);
  assert.deepEqual(input.rows().map((row) => row.content), ["ab"]);
  input.cancel();
  assert.deepEqual(sent().at(-1), ["omnibox.onInputCancelled"]);
});

test("the default suggestion fills in the typed text", async () => {
  const { controller, id, keyword } = await start();
  controller.omniboxDefault(id, "Search <match>%s</match>");
  const input = controller.startKeyword(keyword, () => {});
  input.change("<b>");
  assert.deepEqual(input.rows()[0].description, [
    { text: "Search ", styles: [] },
    { text: "<b>", styles: ["match"] },
  ]);
});
