const assert = require("node:assert/strict");
const { test } = require("node:test");

const { cancelable, isCancelable, propagate, propagatingEvent } = require("../dist/react/events.js");

const TARGET = 1;
const PARENT = 2;
const ROOT = 3;
const PATH = [TARGET, PARENT, ROOT];

function recorder(seen, name, extra = () => {}) {
  return (event) => {
    seen.push(name);
    extra(event);
  };
}

test("capture handlers run from the outside in, then bubble handlers from the target out", () => {
  const seen = [];
  const props = new Map([
    [TARGET, { onClick: recorder(seen, "target"), onClickCapture: recorder(seen, "target capture") }],
    [PARENT, { onClick: recorder(seen, "parent") }],
    [ROOT, { onClick: recorder(seen, "root"), onClickCapture: recorder(seen, "root capture") }],
  ]);
  propagate(props, PATH, "onClick", propagatingEvent({ x: 0, y: 0 }));
  assert.deepEqual(seen, ["root capture", "target capture", "target", "parent", "root"]);
});

test("stopPropagation in a bubble handler keeps the event from the ancestors", () => {
  const seen = [];
  const props = new Map([
    [TARGET, { onClick: recorder(seen, "target", (event) => event.stopPropagation()) }],
    [PARENT, { onClick: recorder(seen, "parent") }],
  ]);
  propagate(props, PATH, "onClick", propagatingEvent({ x: 0, y: 0 }));
  assert.deepEqual(seen, ["target"]);
});

test("stopPropagation in a capture handler keeps the event from the target", () => {
  const seen = [];
  const props = new Map([
    [TARGET, { onWheel: recorder(seen, "target") }],
    [ROOT, { onWheelCapture: recorder(seen, "root capture", (event) => event.stopPropagation()) }],
  ]);
  propagate(props, PATH, "onWheel", propagatingEvent({ x: 0, y: 0 }));
  assert.deepEqual(seen, ["root capture"]);
});

test("only a cancelable handler can prevent the default action", () => {
  const passive = propagate(
    new Map([[TARGET, { onWheel: (event) => event.preventDefault() }]]),
    PATH,
    "onWheel",
    propagatingEvent({}),
  );
  assert.equal(passive.defaultPrevented, false);

  const handler = cancelable((event) => event.preventDefault());
  assert.equal(isCancelable(handler), true);
  assert.equal(isCancelable(() => {}), false);
  const prevented = propagate(new Map([[PARENT, { onWheel: handler }]]), PATH, "onWheel", propagatingEvent({}));
  assert.equal(prevented.defaultPrevented, true);
});

test("each handler can see coordinates relative to its own node", () => {
  const seen = [];
  const origins = [[10, 10], [0, 5]];
  const event = propagatingEvent({ x: 30, y: 30 });
  const at = (name) => (e) => seen.push([name, e.x, e.y]);
  propagate(new Map([[TARGET, { onPointer: at("target") }], [PARENT, { onPointer: at("parent") }]]), [TARGET, PARENT], "onPointer", event, (index) => {
    event.x = 30 - origins[index][0];
    event.y = 30 - origins[index][1];
  });
  assert.deepEqual(seen, [["target", 20, 20], ["parent", 30, 25]]);
});
