const { test } = require("node:test");
const assert = require("node:assert/strict");
const { browserSupport, installBrowserLibraries, installBrowserSandbox, libraryInstallCommand } = require("../dist/browser");
const { connect } = require("../dist/web/protocol");
const { Duplex } = require("node:stream");

test("a missing browser leaves setup instructions to the app", () => {
  const executable = "/missing/browser";
  const result = browserSupport({ executable });
  assert.equal(result.reason, "missing");
  assert.equal(result.command, undefined);
  assert.equal(result.message, "Browser support is not installed.");
  assert.deepEqual(installBrowserSandbox(executable), result);
});

test("a missing optional browser reports the application's setup command", () => {
  const result = browserSupport({ executable: "/missing/browser", installCommand: "example setup" });
  assert.equal(result.reason, "missing");
  assert.equal(result.command, "example setup");
  assert.match(result.message, /example setup/);
});

test("Linux library suggestions use the distribution's package names and remove duplicates", () => {
  const libs = ["libnspr4.so", "libnss3.so", "libnssutil3.so", "libsmime3.so", "libasound.so.2"];
  const expected = "sudo apt-get update && sudo apt-get install libnspr4 libnss3 libasound2";
  assert.equal(libraryInstallCommand(libs, 'ID=ubuntu\nVERSION_ID="26.04"'), expected + "t64");
  assert.equal(libraryInstallCommand(libs, "ID=debian\nVERSION_ID=12"), expected);
  assert.equal(libraryInstallCommand(libs, "ID=debian\nVERSION_ID=13"), expected + "t64");
  assert.equal(libraryInstallCommand(libs, "ID=fedora"), undefined);
  assert.equal(libraryInstallCommand(libs, "ID=ubuntu\nVERSION_ID=28.04"), undefined);
  assert.equal(libraryInstallCommand(libs, "ID=debian\nVERSION_ID=13.1"), undefined);
  assert.equal(libraryInstallCommand(libs, "ID=ubuntu\nVERSION_ID=22.04"), expected);
  assert.equal(libraryInstallCommand(["libatomic.so.1", "libexpat.so.1", "libudev.so.1"], "ID=ubuntu\nVERSION_ID=24.04"),
    "sudo apt-get update && sudo apt-get install libatomic1 libexpat1 libudev1");
  assert.equal(libraryInstallCommand(["unknown.so"], "ID=ubuntu\nVERSION_ID=24.04"), undefined);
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
  await assert.rejects(client.request(1, "fail"), /bad request/);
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
    assert.equal(app.settings.webview, "required");
    assert.equal(app.settings.sandbox, true);
  }
});

test("examples require consent and a working sandbox before launching", async () => {
  const checkBrowser = require("../../../examples/check-browser.cjs");
  const blocked = { available: false, reason: "sandbox", needsAppArmor: true, message: "profile required" };
  let installs = 0;
  const browser = {
    browserSupport(options) {
      assert.equal(options.sandbox, true);
      return blocked;
    },
    installBrowserSandbox() {
      installs++;
      return installs === 1 ? blocked : { available: true };
    },
  };
  await assert.rejects(checkBrowser(browser, () => false), /profile required/);
  assert.equal(installs, 0);
  await assert.rejects(checkBrowser(browser, () => true), /profile required/);
  await checkBrowser(browser, () => true);
  assert.equal(installs, 2);
  browser.browserSupport = () => ({ available: false, reason: "sandbox", message: "root" });
  await assert.rejects(checkBrowser(browser, () => assert.fail("unexpected prompt")), /root/);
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
  assert.equal(browserSupport({ executable, sandbox: true }).needsAppArmor, true);
  assert.equal(installBrowserSandbox(executable).available, true);
  assert.equal(installBrowserSandbox(executable).available, true);
  assert.equal(setup.mock.callCount(), 1);
});

test("Linux installs the packages shown by the probe and rechecks the renderer", { skip: process.platform !== "linux" }, t => {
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
  const support = browserSupport({ executable });
  assert.deepEqual(support.packages, ["libnspr4", "libnss3"]);
  assert.equal(installBrowserLibraries(executable).available, true);
  assert.deepEqual(commands, [["sudo", "apt-get", "update"], ["sudo", "apt-get", "install", ...support.packages]]);
});
