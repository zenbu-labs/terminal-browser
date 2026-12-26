const assert = require("node:assert/strict");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { test } = require("node:test");

const PROBE = `
const { probeGraphics } = require(${JSON.stringify(path.join(__dirname, "../dist/terminal/graphics.js"))});
const late = [];
const started = Date.now();
probeGraphics({ wrapper: process.env.WRAPPER || undefined }).then((graphics) => {
  const ms = Date.now() - started;
  process.stdin.setRawMode(true);
  process.stdin.on("data", (chunk) => late.push(chunk.toString("latin1")));
  process.stdin.resume();
  setTimeout(() => {
    process.stdout.write("RESULT" + JSON.stringify({ graphics, ms, late: late.join("") }) + "\\n");
    process.exit(0);
  }, 700);
});
`;

const PTY = `
import json, os, pty, re, select, sys, time
answer_after = json.loads(sys.argv[1])
typing = os.environ.get("TYPING")
typed_at = 0
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
out = b""
asked = 0
due = []
while True:
    ready, _, _ = select.select([fd], [], [], 0.01)
    if ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        out += data
        while len(re.findall(rb"Gi=4207,a=q", out)) > asked:
            after = answer_after[asked] if asked < len(answer_after) else None
            asked += 1
            if after is not None:
                due.append((time.time() + after / 1000, b"\\x1b_Gi=4207;OK\\x1b\\\\\\x1b[?62;4c"))
    while due and due[0][0] <= time.time():
        os.write(fd, due.pop(0)[1])
    if typing and b"RESULT" not in out and time.time() - typed_at > 0.1:
        typed_at = time.time()
        os.write(fd, b"x")
os.waitpid(pid, 0)
result = json.loads(re.search(rb"RESULT(.*)", out).group(1))
print(json.dumps({**result, "asked": asked}))
`;

function probe(answerAfter, { wrapper = "tmux", typing = "" } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", ["-c", PTY, JSON.stringify(answerAfter), process.execPath, "-e", PROBE], {
      env: { ...process.env, WRAPPER: wrapper, TYPING: typing },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", reject);
    child.on("close", () => {
      try {
        resolve(JSON.parse(out));
      } catch (error) {
        reject(error);
      }
    });
  });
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
  const { graphics, ms } = await probe([null, ...answers(0)], { typing: "1" });
  assert.equal(graphics, "supported");
  assert.ok(ms < 2500, `took ${ms}ms`);
});

test("outside tmux an unanswered graphics probe is not repeated", async () => {
  const { graphics, late, asked } = await probe([null], { wrapper: "" });
  assert.deepEqual({ graphics, late, asked }, { graphics: "unknown", late: "", asked: 1 });
});
