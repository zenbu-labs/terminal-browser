const assert = require("node:assert/strict");
const { test } = require("node:test");

const { CdpHub } = require("../dist/cdp/hub.js");
const { splitMessages } = require("../dist/cdp/pipe.js");

function setup() {
  const sent = [];
  let deliver;
  const hub = new CdpHub({ send: (message) => sent.push(message), onMessage: (listener) => (deliver = listener) });
  const client = () => {
    const received = [];
    return { received, ended: 0, receive: (message) => received.push(JSON.parse(JSON.stringify(message))), closed() { this.ended++; } };
  };
  const connect = async (who, session, target = null) => {
    const connecting = hub.connect(who, target);
    deliver({ id: sent.at(-1).id, result: { sessionId: session } });
    return connecting;
  };
  return { hub, sent, client, connect, deliver: (message) => deliver(message) };
}

test("messages split across chunks, and several in one chunk, arrive whole", () => {
  const texts = [];
  const push = splitMessages((text) => texts.push(text));
  const bytes = Buffer.from('{"a":"é"}\0{"b":1}\0{"c"');
  push(bytes.subarray(0, 7));
  push(bytes.subarray(7));
  push(Buffer.from(":2}\0"));
  assert.deepEqual(texts, ['{"a":"é"}', '{"b":1}', '{"c":2}']);
});

test("two clients with the same message ids each get their own answers", async () => {
  const { sent, client, connect, deliver } = setup();
  const [a, b] = [client(), client()];
  const [toA, toB] = [await connect(a, "root-a"), await connect(b, "root-b")];
  toA.send({ id: 1, method: "Browser.getVersion" });
  toB.send({ id: 1, method: "Target.getTargets" });
  const [first, second] = sent.slice(-2);
  assert.deepEqual([first.sessionId, second.sessionId], ["root-a", "root-b"]);
  deliver({ id: second.id, sessionId: "root-b", result: { b: true } });
  deliver({ id: first.id, sessionId: "root-a", result: { a: true } });
  assert.deepEqual(a.received, [{ id: 1, result: { a: true } }]);
  assert.deepEqual(b.received, [{ id: 1, result: { b: true } }]);
});

test("a client only sees and uses the sessions it attached", async () => {
  const { sent, client, connect, deliver } = setup();
  const [a, b] = [client(), client()];
  const [toA, toB] = [await connect(a, "root-a"), await connect(b, "root-b")];
  deliver({ method: "Target.attachedToTarget", sessionId: "root-a", params: { sessionId: "page" } });
  deliver({ method: "Page.loadEventFired", sessionId: "page", params: {} });
  assert.deepEqual(a.received.map(({ method, sessionId }) => [method, sessionId]), [["Target.attachedToTarget", undefined], ["Page.loadEventFired", "page"]]);
  assert.deepEqual(b.received, []);
  const before = sent.length;
  toB.send({ id: 9, method: "Runtime.evaluate", sessionId: "page" });
  assert.equal(sent.length, before);
  assert.equal(b.received[0].id, 9);
  assert.match(b.received[0].error.message, /not found/);
  toA.send({ id: 2, method: "Runtime.evaluate", sessionId: "page" });
  assert.equal(sent.at(-1).sessionId, "page");
});

test("a client that disconnects while a command is unanswered drops its pending reply", async () => {
  const { sent, client, connect, deliver } = setup();
  const a = client();
  const toA = await connect(a, "root-a");
  toA.send({ id: 7, method: "Runtime.evaluate" });
  const forwarded = sent.at(-1).id;
  toA.close();
  deliver({ id: forwarded, sessionId: "root-a", result: { value: "late" } });
  assert.deepEqual(a.received, []);
});

test("closing a client detaches it, and a closed page ends the client attached to it", async () => {
  const { sent, client, connect, deliver } = setup();
  const [a, b] = [client(), client()];
  const toA = await connect(a, "root-a");
  await connect(b, "page-b", "target");
  toA.close();
  assert.deepEqual([sent.at(-1).method, sent.at(-1).params], ["Target.detachFromTarget", { sessionId: "root-a" }]);
  deliver({ method: "Page.loadEventFired", sessionId: "root-a" });
  assert.deepEqual(a.received, []);
  deliver({ method: "Target.detachedFromTarget", params: { sessionId: "page-b" } });
  assert.equal(b.ended, 1);
});
