const assert = require("node:assert/strict");
const { fork, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const QUESTION = /Gi=4207,a=q/g;
const ANSWER = "\x1b_Gi=4207;OK\x1b\\\x1b[?62;4c";

async function openTerminal() {
  const holder = spawn("python3", [path.join(__dirname, "pty-holder.py")], { stdio: ["pipe", "pipe", "inherit"] });
  const [device] = await once(holder.stdout, "data");
  return {
    device: device.toString().trim(),
    type: (text) => holder.stdin.write(text),
    onOutput: (listener) => holder.stdout.on("data", listener),
    close: () => holder.stdin.end(),
  };
}

async function probe(answerAfter, { wrapper = "tmux", typing = false } = {}) {
  const terminal = await openTerminal();
  let output = "";
  let asked = 0;
  terminal.onOutput((chunk) => {
    output += chunk;
    for (const seen = output.match(QUESTION)?.length ?? 0; asked < seen; asked++) {
      const after = answerAfter[asked] ?? null;
      if (after !== null) setTimeout(() => terminal.type(ANSWER), after);
    }
  });

  const tty = fs.openSync(terminal.device, fs.constants.O_RDWR | fs.constants.O_NOCTTY);
  const app = fork(path.join(__dirname, "graphics-probe-app.js"), [wrapper], { stdio: [tty, tty, "inherit", "ipc"] });
  const keys = typing ? setInterval(() => terminal.type("x"), 100) : null;
  try {
    const [result] = await once(app, "message");
    return { ...result, asked };
  } finally {
    clearInterval(keys);
    fs.closeSync(tty);
    terminal.close();
  }
}

const answers = (after) => Array(20).fill(after);

test("a graphics probe that tmux dropped is sent again", async () => {
  const { graphics, late } = await probe([null, ...answers(0)]);
  assert.deepEqual({ graphics, late }, { graphics: "supported", late: "" });
});

test("an answered graphics probe is sent once", async () => {
  const { graphics, late, asked } = await probe(answers(0));
  assert.deepEqual({ graphics, late, asked }, { graphics: "supported", late: "", asked: 1 });
});

for (const after of [700, 2700]) {
  test(`answers to repeated graphics probes that take ${after}ms never reach the app as typed text`, async () => {
    const { graphics, late, asked } = await probe(answers(after));
    assert.deepEqual({ graphics, late }, { graphics: "supported", late: "" });
    assert.ok(asked > 1);
  });
}

test("typing does not keep a graphics probe waiting for an answer that was dropped", async () => {
  const { graphics, ms } = await probe([null, ...answers(0)], { typing: true });
  assert.equal(graphics, "supported");
  assert.ok(ms < 2500, `took ${ms}ms`);
});

test("outside tmux an unanswered graphics probe is not repeated", async () => {
  const { graphics, late, asked } = await probe([null], { wrapper: "" });
  assert.deepEqual({ graphics, late, asked }, { graphics: "unknown", late: "", asked: 1 });
});
