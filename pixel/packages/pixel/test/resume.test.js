const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createResumeReporter, parseResumeLauncher, resumeReportBody } = require("../dist/resume.js");

const TOKEN = "dummy-token-replace-me";
const TIME = 1795543200;
const launcher = (command, cwd = "/home/user/src/project") => ({ pid: 74877, command, cwd });

test("reports match the examples in the OSC 7577 spec", () => {
  assert.deepEqual(resumeReportBody(TOKEN, launcher(["lazygit"]), [], TIME), {
    body: "pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1",
  });
  assert.deepEqual(resumeReportBody(TOKEN, launcher(["nvim"]), null, TIME), {
    body: "pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93",
  });
});

test("app arguments follow the launch command, one base64 element each", () => {
  const { body } = resumeReportBody(TOKEN, launcher(["/usr/bin/node", "/app/bin.js", "--"]), ["--restore=a b", "$(reboot)"], TIME);
  const argv = body.match(/argv=([^:]*)/)[1].split(",").map((part) => Buffer.from(part, "base64").toString());
  assert.deepEqual(argv, ["/usr/bin/node", "/app/bin.js", "--", "--restore=a b", "$(reboot)"]);
});

test("commands the spec does not allow are refused", () => {
  assert.deepEqual(resumeReportBody(TOKEN, launcher(["./bin/app"]), [], TIME), { error: "invalid" });
  assert.deepEqual(resumeReportBody(TOKEN, launcher(["-app"]), [], TIME), { error: "invalid" });
  assert.deepEqual(resumeReportBody(TOKEN, launcher(["app"], "relative"), [], TIME), { error: "invalid" });
  assert.deepEqual(resumeReportBody(TOKEN, launcher(["app"]), ["line\nbreak"], TIME), { error: "invalid" });
  assert.deepEqual(resumeReportBody(TOKEN, launcher(["app"]), Array(64).fill("x"), TIME), { error: "too-large" });
  assert.deepEqual(resumeReportBody(TOKEN, launcher(["app"]), ["x".repeat(1500)], TIME), { error: "too-large" });
});

test("a command that cannot be reported clears the earlier one", () => {
  const written = [];
  const reporter = createResumeReporter(TOKEN, launcher(["app"]), (body) => written.push(body));
  assert.equal(reporter.report(["--restore=1"]), "reported");
  assert.equal(reporter.report(["x".repeat(1500)]), "too-large");
  assert.equal(written.length, 2);
  assert.match(written[1], /:clear=1:mac=/);
});

test("without a usable token or launcher nothing is written", () => {
  const written = [];
  for (const [token, owner] of [[undefined, launcher(["app"])], ["short", launcher(["app"])], [TOKEN, null]]) {
    const reporter = createResumeReporter(token, owner, (body) => written.push(body));
    assert.equal(reporter.supported, false);
    assert.equal(reporter.report(["x"]), "unsupported");
    reporter.clear();
  }
  assert.deepEqual(written, []);
});

test("launcher env is parsed strictly", () => {
  assert.deepEqual(parseResumeLauncher('{"pid":5,"command":["/a"],"cwd":"/"}'), { pid: 5, command: ["/a"], cwd: "/" });
  assert.equal(parseResumeLauncher('{"pid":"5","command":["/a"],"cwd":"/"}'), null);
  assert.equal(parseResumeLauncher("nope"), null);
  assert.equal(parseResumeLauncher(undefined), null);
});
