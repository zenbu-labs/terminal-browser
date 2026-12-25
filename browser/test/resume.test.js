const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { loadSession, pruneSessions, removeSession, saveSession } = require("../dist/session/resume.js");

const DAY = 24 * 60 * 60 * 1000;
const tabs = { tabs: [{ url: "https://a.test/", title: "a", customTitle: null }], active: 0 };
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "tb-resume-"));

test("saved tabs round trip, owner-only, and ids cannot leave the directory", () => {
  const dir = tempDir();
  saveSession("abcdefgh12", tabs, dir);
  assert.equal(fs.statSync(path.join(dir, "abcdefgh12.json")).mode & 0o777, 0o600);
  assert.deepEqual(loadSession("abcdefgh12", dir), tabs);
  saveSession("../../escape", tabs, dir);
  assert.equal(loadSession("../../escape", dir), null);
  assert.deepEqual(fs.readdirSync(dir), ["abcdefgh12.json"]);
});

test("a missing or broken file starts the browser normally", () => {
  const dir = tempDir();
  assert.equal(loadSession("abcdefgh12", dir), null);
  fs.writeFileSync(path.join(dir, "abcdefgh12.json"), "{");
  assert.equal(loadSession("abcdefgh12", dir), null);
  fs.writeFileSync(path.join(dir, "abcdefgh12.json"), JSON.stringify({ tabs: [], active: 0 }));
  assert.equal(loadSession("abcdefgh12", dir), null);
});

test("pruning removes files untouched for 30 days and loading counts as a touch", () => {
  const dir = tempDir();
  saveSession("oldoldold1", tabs, dir);
  saveSession("loadedold1", tabs, dir);
  const old = new Date(Date.now() - 31 * DAY);
  fs.utimesSync(path.join(dir, "oldoldold1.json"), old, old);
  fs.utimesSync(path.join(dir, "loadedold1.json"), old, old);
  loadSession("loadedold1", dir);
  pruneSessions(dir);
  assert.deepEqual(fs.readdirSync(dir), ["loadedold1.json"]);
});

test("removing saved tabs never throws, even when the directory is read-only", () => {
  const dir = tempDir();
  saveSession("abcdefgh12", tabs, dir);
  fs.chmodSync(dir, 0o500);
  try {
    assert.doesNotThrow(() => removeSession("abcdefgh12", dir));
  } finally {
    fs.chmodSync(dir, 0o700);
  }
});

test("saved PAC URL round trips for resumed sessions", () => {
  const dir = tempDir();
  const withPac = { ...tabs, proxyPacUrl: "data:application/x-ns-proxy-autoconfig;base64,QUJD" };
  saveSession("pacpacpac1", withPac, dir);
  assert.deepEqual(loadSession("pacpacpac1", dir), withPac);
});
