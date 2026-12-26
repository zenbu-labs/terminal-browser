const assert = require("node:assert/strict");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { test } = require("node:test");

const PROBE = `
const { probeGraphics } = require(${JSON.stringify(path.join(__dirname, "../dist/terminal/graphics.js"))});
const late = [];
probeGraphics({ wrapper: process.env.WRAPPER || undefined }).then((graphics) => {
  process.stdin.setRawMode(true);
  process.stdin.on("data", (chunk) => late.push(chunk.toString("latin1")));
  process.stdin.resume();
  setTimeout(() => {
    process.stdout.write("RESULT" + JSON.stringify({ graphics, late: late.join("") }) + "\\n");
    process.exit(0);
  }, 700);
});
`;

const PTY = `
import json, os, pty, re, select, sys, time
answer_after = json.loads(sys.argv[1])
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
os.waitpid(pid, 0)
result = json.loads(re.search(rb"RESULT(.*)", out).group(1))
print(json.dumps({**result, "asked": asked}))
`;

function probe(answerAfter, wrapper = "tmux") {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", ["-c", PTY, JSON.stringify(answerAfter), process.execPath, "-e", PROBE], {
      env: { ...process.env, WRAPPER: wrapper },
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

test("a graphics probe that tmux dropped is sent again", async () => {
  const { graphics, late } = await probe([null, 0, 0, 0]);
  assert.deepEqual({ graphics, late }, { graphics: "supported", late: "" });
});

test("an answered graphics probe is sent once", async () => {
  assert.deepEqual(await probe([0, 0, 0]), { graphics: "supported", late: "", asked: 1 });
});

test("answers to repeated graphics probes never reach the app as typed text", async () => {
  const { graphics, late, asked } = await probe([700, 700, 700, 700]);
  assert.deepEqual({ graphics, late }, { graphics: "supported", late: "" });
  assert.ok(asked > 1);
});

test("outside tmux an unanswered graphics probe is not repeated", async () => {
  assert.deepEqual(await probe([null], ""), { graphics: "unknown", late: "", asked: 1 });
});
