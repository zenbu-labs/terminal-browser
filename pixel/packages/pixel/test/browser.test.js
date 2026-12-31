const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checkMachineWebViewSupport, installAppArmorProfile, installSystemLibraries } = require("../dist/browser");
const { packagesFor } = require("../dist/browser-dependencies");
const { connect } = require("../dist/web/protocol");
const { Duplex } = require("node:stream");

test("a missing engine is reported with the path that was checked", () => {
  const executable = "/missing/browser";
  const result = checkMachineWebViewSupport({ executable });
  assert.equal(result.reason, "missing");
  assert.match(result.message, /\/missing\/browser/);
  assert.deepEqual(installAppArmorProfile(executable), result);
});

test("Linux library suggestions use the distribution's package names and remove duplicates", () => {
  const libs = ["libnspr4.so", "libnss3.so", "libnssutil3.so", "libsmime3.so", "libasound.so.2"];
  const expected = ["libnspr4", "libnss3", "libasound2"];
  const time64 = ["libnspr4", "libnss3", "libasound2t64"];
  assert.deepEqual(packagesFor(libs, 'ID=ubuntu\nVERSION_ID="26.04"'), time64);
  assert.deepEqual(packagesFor(libs, "ID=debian\nVERSION_ID=12"), expected);
  assert.deepEqual(packagesFor(libs, "ID=debian\nVERSION_ID=13"), time64);
  assert.equal(packagesFor(libs, "ID=fedora"), undefined);
  assert.equal(packagesFor(libs, "ID=ubuntu\nVERSION_ID=28.04"), undefined);
  assert.equal(packagesFor(libs, "ID=debian\nVERSION_ID=13.1"), undefined);
  assert.deepEqual(packagesFor(libs, "ID=ubuntu\nVERSION_ID=22.04"), expected);
  assert.deepEqual(packagesFor(["libatomic.so.1", "libexpat.so.1", "libudev.so.1"], "ID=ubuntu\nVERSION_ID=24.04"),
    ["libatomic1", "libexpat1", "libudev1"]);
  assert.equal(packagesFor(["unknown.so"], "ID=ubuntu\nVERSION_ID=24.04"), undefined);
});

test("browser messages survive fragmented headers, binary pixels and host exit", async () => {
  const [a, b] = [0, 1].map(() => new Duplex({ read() {}, write(chunk, _, cb) {
    const other = this === a ? b : a;
    for (const byte of chunk) other.push(Buffer.from([byte]));
    cb();
  } }));
  const client = connect(a, () => {}, () => {});
  connect(b, (id, event) => {
    if (event === "hold") return new Promise(() => {});
    if (event === "fail") throw new Error("bad request");
    return [id, event.frame.pixels.bgra];
  }, () => {});
  const bgra = Buffer.from([0, 255, 10, 2]);
  assert.deepEqual(await client.request(3, { type: "frame", frame: { pixels: { bgra } } }), [3, bgra]);
  await assert.rejects(client.request(1, "fail"), { message: "bad request" });
  const pending = client.request(1, "hold");
  a.destroy();
  await assert.rejects(pending, /connection closed/);
  b.destroy();
});

test("standalone daemon entries use their own package names for browser profiles", () => {
  const { appSettings } = require("../dist/app-settings");
  for (const name of ["daemon", "zed"]) {
    const entry = require("node:path").resolve(__dirname, "../../../examples", name, "dist/daemon.js");
    const app = appSettings(entry);
    assert.equal(app.name, name);
    assert.equal(app.settings.sandbox, true);
  }
});

test("examples require consent and a working sandbox before launching", async () => {
  const checkBrowser = require("../../../examples/check-browser.cjs");
  const blocked = { available: false, reason: "sandbox", needsAppArmor: true, message: "profile required" };
  let installs = 0;
  const browser = {
    checkMachineWebViewSupport(options) {
      assert.equal(options.sandbox, true);
      return blocked;
    },
    installAppArmorProfile() {
      installs++;
      return installs === 1 ? blocked : { available: true };
    },
  };
  await assert.rejects(checkBrowser(browser, () => false), /profile required/);
  assert.equal(installs, 0);
  await assert.rejects(checkBrowser(browser, () => true), /profile required/);
  await checkBrowser(browser, () => true);
  assert.equal(installs, 2);
  browser.checkMachineWebViewSupport = () => ({ available: false, reason: "sandbox", message: "root" });
  await assert.rejects(checkBrowser(browser, () => assert.fail("unexpected prompt")), /root/);
  await assert.rejects(checkBrowser(browser, undefined, true), /root/);
  browser.checkMachineWebViewSupport = () => ({ available: false, reason: "missing", message: "no engine" });
  await assert.rejects(checkBrowser(browser), /no engine/);
  await checkBrowser(browser, undefined, true);
});

test("Linux rechecks the AppArmor profile for the selected executable", { skip: process.platform !== "linux" }, t => {
  const fs = require("node:fs");
  const child = require("node:child_process");
  const executable = process.execPath;
  const restriction = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
  const exists = fs.existsSync;
  const read = fs.readFileSync;
  let installed = false;
  t.mock.method(process, "getuid", () => 1000);
  t.mock.method(fs, "existsSync", file => file === restriction || exists(file));
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === restriction) return "1";
    if (file.startsWith("/etc/apparmor.d/pixel-")) return installed ? fs.realpathSync(executable) : "";
    return read(file, ...args);
  });
  const setup = t.mock.method(child, "execFileSync", (command, args) => {
    assert.equal(command, "bash");
    assert.match(args[0], /scripts\/apparmor.sh$/);
    assert.equal(args[1], executable);
    installed = true;
  });
  assert.equal(checkMachineWebViewSupport({ executable, sandbox: true }).needsAppArmor, true);
  assert.equal(installAppArmorProfile(executable).available, true);
  assert.equal(installAppArmorProfile(executable).available, true);
  assert.equal(setup.mock.callCount(), 1);
});

for (const [user, uid, prefix] of [["root", 0, []], ["another user", 1000, ["sudo"]]]) test(`Linux installs the packages shown by the probe as ${user} and rechecks the renderer`, { skip: process.platform !== "linux" }, t => {
  t.mock.method(process, "getuid", () => uid);
  const fs = require("node:fs");
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => file === "/etc/os-release" ? "ID=debian\nVERSION_ID=12" : read(file, ...args));
  const commands = [];
  t.mock.method(require("node:child_process"), "spawnSync", (command, args) => {
    if (command === "ldd") {
      const missing = "libnspr4.so => not found\nlibnss3.so => not found\nlibsmime3.so => not found";
      return { status: 0, stdout: commands.length === 2 ? "" : missing };
    }
    commands.push([command, ...args]);
    return { status: 0 };
  });
  const executable = process.execPath;
  const support = checkMachineWebViewSupport({ executable, sandbox: false });
  assert.deepEqual(support.packages, ["libnspr4", "libnss3"]);
  assert.equal(installSystemLibraries(executable).available, true);
  assert.deepEqual(commands, [[...prefix, "apt-get", "update"], [...prefix, "apt-get", "install", ...support.packages]]);
});
