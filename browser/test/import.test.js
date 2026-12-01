const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");

const { readChromiumCookies, chromiumKey } = require("../dist/import/chromium.js");
const { ImportError } = require("../dist/import/cookie.js");
const { readFirefoxCookies } = require("../dist/import/firefox.js");
const { parseBinaryCookies } = require("../dist/import/safari.js");
const { planImport, toWrite } = require("../dist/import/plan.js");
const { chromiumProfiles, firefoxProfiles, platformBrowsers } = require("../dist/import/sources.js");
const { desktopEntryIcon, resolveIcon } = require("../dist/import/desktop-entry.js");

const PASSWORD = Buffer.from("peanut-butter");
const NOW = Math.floor(Date.now() / 1000);
const WINDOWS_EPOCH = 11644473600;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "import-test-"));
}

const KEY = chromiumKey(PASSWORD, 1003);
const keys = async function* () {
  yield KEY;
};

function encrypt(value, host, version, { key = KEY, tag = "v10" } = {}) {
  const plain = Buffer.concat([
    version >= 24 ? crypto.createHash("sha256").update(host).digest() : Buffer.alloc(0),
    Buffer.from(value),
  ]);
  const cipher = crypto.createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
  return Buffer.concat([Buffer.from(tag), cipher.update(plain), cipher.final()]);
}

function chromiumDb(file, version, rows) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
    CREATE TABLE cookies(creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL,
      name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL,
      expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL, is_httponly INTEGER NOT NULL,
      last_access_utc INTEGER NOT NULL, has_expires INTEGER NOT NULL, is_persistent INTEGER NOT NULL,
      priority INTEGER NOT NULL, samesite INTEGER NOT NULL, source_scheme INTEGER NOT NULL)`);
  db.prepare("INSERT INTO meta VALUES ('version', ?)").run(String(version));
  const insert = db.prepare(`INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 2)`);
  const chrome = (seconds) => BigInt(seconds + WINDOWS_EPOCH) * 1000000n;
  for (const row of rows) {
    const expires = row.expires === null ? 0n : chrome(row.expires);
    insert.run(
      chrome(row.created ?? NOW - 100),
      row.host,
      row.partition ?? "",
      row.name,
      row.plain ?? "",
      row.encrypted ?? (row.plain === undefined ? encrypt(row.value, row.host, version) : Buffer.alloc(0)),
      row.path ?? "/",
      expires,
      row.secure ? 1 : 0,
      row.httpOnly ? 1 : 0,
      chrome(NOW - 10),
      row.expires === null ? 0 : 1,
      row.expires === null ? 0 : 1,
      row.sameSite ?? -1,
    );
  }
  db.close();
}

test("chromium v24 cookies decrypt and verify the host hash", async () => {
  const file = path.join(tempDir(), "Cookies");
  chromiumDb(file, 24, [
    { host: ".github.com", name: "logged_in", value: "yes", secure: true, httpOnly: true, sameSite: 1, expires: NOW + 3600 },
    { host: "github.com", name: "__Host-user_session", value: "abc", secure: true, httpOnly: true, sameSite: 2, expires: NOW + 3600 },
    { host: "example.com", name: "sid", value: "s", expires: null },
    { host: "plain.example", name: "legacy", plain: "unencrypted", expires: NOW + 60 },
  ]);
  const read = await readChromiumCookies(file, keys);
  const byName = Object.fromEntries(read.cookies.map((cookie) => [cookie.name, cookie]));
  assert.equal(byName.logged_in.value, "yes");
  assert.equal(byName.logged_in.hostOnly, false);
  assert.equal(byName.logged_in.host, "github.com");
  assert.equal(byName.logged_in.sameSite, "lax");
  assert.equal(byName["__Host-user_session"].hostOnly, true);
  assert.equal(byName["__Host-user_session"].sameSite, "strict");
  assert.equal(byName.sid.expires, null);
  assert.equal(byName.legacy.value, "unencrypted");
  assert.ok(Math.abs(byName.logged_in.expires - (NOW + 3600)) <= 1);
});

test("a hash prefix for a different host is rejected instead of imported", async () => {
  const file = path.join(tempDir(), "Cookies");
  chromiumDb(file, 24, [
    { host: ".good.com", name: "a", value: "1", expires: NOW + 60 },
    { host: ".evil.com", name: "b", encrypted: encrypt("2", ".good.com", 24), expires: NOW + 60 },
  ]);
  const read = await readChromiumCookies(file, keys);
  assert.deepEqual(read.cookies.map((cookie) => cookie.name), ["a"]);
  assert.equal(read.skipped.undecryptable, 1);
});

test("pre-v24 databases have no hash prefix", async () => {
  const file = path.join(tempDir(), "Cookies");
  chromiumDb(file, 18, [{ host: ".edge.example", name: "e", value: "edge-value", expires: NOW + 60 }]);
  const read = await readChromiumCookies(file, keys);
  assert.equal(read.cookies[0].value, "edge-value");
});

test("a wrong keychain password aborts the whole read", async () => {
  const file = path.join(tempDir(), "Cookies");
  chromiumDb(file, 24, [{ host: ".x.com", name: "a", value: "1", expires: NOW + 60 }]);
  await assert.rejects(readChromiumCookies(file, async function* () {
    yield chromiumKey("wrong", 1003);
  }), { failure: "wrongKey" });
});

test("the keychain is not touched when nothing is encrypted", async () => {
  const file = path.join(tempDir(), "Cookies");
  chromiumDb(file, 24, [{ host: "x.com", name: "a", plain: "1", expires: NOW + 60 }]);
  const read = await readChromiumCookies(file, async function* () {
    assert.fail("asked for the key");
  });
  assert.equal(read.cookies.length, 1);
});

test("encrypted values stored as TEXT still decrypt", async () => {
  const file = path.join(tempDir(), "Cookies");
  chromiumDb(file, 24, [{ host: ".arc.example", name: "a", value: "v", expires: NOW + 60 }]);
  const db = new DatabaseSync(file);
  db.exec("UPDATE cookies SET encrypted_value = CAST(encrypted_value AS TEXT)");
  db.close();
  const read = await readChromiumCookies(file, keys);
  assert.equal(read.cookies[0].value, "v");
});

test("invalid UTF-8 after decryption is skipped, not replaced", async () => {
  const file = path.join(tempDir(), "Cookies");
  const cipher = crypto.createCipheriv("aes-128-cbc", KEY, Buffer.alloc(16, " "));
  const host = ".bytes.example";
  const plain = Buffer.concat([crypto.createHash("sha256").update(host).digest(), Buffer.from([0xff, 0xfe])]);
  const bad = Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()]);
  chromiumDb(file, 24, [
    { host, name: "bad", encrypted: bad, expires: NOW + 60 },
    { host, name: "good", value: "ok", expires: NOW + 60 },
  ]);
  const read = await readChromiumCookies(file, keys);
  assert.deepEqual(read.cookies.map((cookie) => cookie.name), ["good"]);
});

test("linux profiles mix v10 and v11 values, each with its own key", async () => {
  const file = path.join(tempDir(), "Cookies");
  const peanuts = chromiumKey("peanuts", 1);
  const keyring = chromiumKey("keyring-secret", 1);
  chromiumDb(file, 24, [
    { host: ".old.example", name: "old", encrypted: encrypt("basic", ".old.example", 24, { key: peanuts, tag: "v10" }), expires: NOW + 60 },
    { host: ".new.example", name: "new", encrypted: encrypt("keyring", ".new.example", 24, { key: keyring, tag: "v11" }), expires: NOW + 60 },
  ]);
  const asked = [];
  const read = await readChromiumCookies(file, async function* (tag) {
    asked.push(tag);
    if (tag === "v10") yield peanuts;
    else {
      yield chromiumKey("", 1);
      yield keyring;
      assert.fail("kept asking after the right key");
    }
  });
  assert.deepEqual(asked, ["v10", "v11"]);
  const byName = Object.fromEntries(read.cookies.map((cookie) => [cookie.name, cookie.value]));
  assert.deepEqual(byName, { old: "basic", new: "keyring" });
});

test("a key that is gone for good loses only its own cookies", async () => {
  const file = path.join(tempDir(), "Cookies");
  const peanuts = chromiumKey("peanuts", 1);
  chromiumDb(file, 24, [
    { host: ".basic.example", name: "basic", encrypted: encrypt("ok", ".basic.example", 24, { key: peanuts }), expires: NOW + 60 },
    { host: ".lost.example", name: "lost", encrypted: encrypt("x", ".lost.example", 24, { key: chromiumKey("old", 1), tag: "v11" }), expires: NOW + 60 },
  ]);
  const read = await readChromiumCookies(file, async function* (tag) {
    if (tag === "v10") yield peanuts;
    else throw new ImportError("keyMissing");
  });
  assert.deepEqual(read.cookies.map((cookie) => cookie.name), ["basic"]);
  assert.equal(read.skipped.undecryptable, 1);
});

test("a denied key store stops the whole import", async () => {
  const file = path.join(tempDir(), "Cookies");
  const peanuts = chromiumKey("peanuts", 1);
  chromiumDb(file, 24, [
    { host: ".basic.example", name: "basic", encrypted: encrypt("ok", ".basic.example", 24, { key: peanuts }), expires: NOW + 60 },
    { host: ".locked.example", name: "locked", encrypted: encrypt("x", ".locked.example", 24, { key: chromiumKey("k", 1), tag: "v11" }), expires: NOW + 60 },
  ]);
  await assert.rejects(
    readChromiumCookies(file, async function* (tag) {
      if (tag === "v10") yield peanuts;
      else throw new ImportError("keyDenied");
    }),
    { failure: "keyDenied" },
  );
});

test("the keyring is not asked for when only v10 values exist", async () => {
  const file = path.join(tempDir(), "Cookies");
  const peanuts = chromiumKey("peanuts", 1);
  chromiumDb(file, 24, [{ host: ".x.example", name: "a", encrypted: encrypt("1", ".x.example", 24, { key: peanuts }), expires: NOW + 60 }]);
  const read = await readChromiumCookies(file, async function* (tag) {
    if (tag !== "v10") assert.fail("asked for v11");
    yield peanuts;
  });
  assert.equal(read.cookies[0].value, "1");
});

test("a razed jar with no tables reads as empty", async () => {
  const file = path.join(tempDir(), "Cookies");
  new DatabaseSync(file).close();
  const read = await readChromiumCookies(file, keys);
  assert.deepEqual(read.cookies, []);
});

test("firefox reads the copy with its WAL, converts ms expiry, and drops containers", async () => {
  const dir = tempDir();
  const file = path.join(dir, "cookies.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA user_version=16;
    CREATE TABLE moz_cookies(id INTEGER PRIMARY KEY, originAttributes TEXT NOT NULL DEFAULT '', name TEXT, value TEXT,
      host TEXT, path TEXT, expiry INTEGER, lastAccessed INTEGER, creationTime INTEGER, isSecure INTEGER,
      isHttpOnly INTEGER, inBrowserElement INTEGER DEFAULT 0, sameSite INTEGER DEFAULT 0, schemeMap INTEGER DEFAULT 0,
      isPartitionedAttributeSet INTEGER DEFAULT 0)`);
  const insert = db.prepare(
    "INSERT INTO moz_cookies(originAttributes, name, value, host, path, expiry, lastAccessed, creationTime, isSecure, isHttpOnly, sameSite) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const ms = (NOW + 7200) * 1000;
  const us = NOW * 1000000;
  insert.run("", "moz", "1", ".mozilla.org", "/", ms, us, us, 1, 1, 256);
  insert.run("^userContextId=2", "work", "2", ".mozilla.org", "/", ms, us, us, 1, 0, 1);
  insert.run("^partitionKey=%28https%2Cx.com%29", "third", "3", "embed.com", "/", ms, us, us, 1, 0, 0);
  insert.run("", "none-insecure", "4", "plain.org", "/", ms, us, us, 0, 0, 0);
  // Kept open so the rows live only in the -wal file, the way a running Firefox leaves them.
  const read = await readFirefoxCookies(file);
  db.close();
  assert.deepEqual(read.cookies.map((cookie) => cookie.name), ["moz", "none-insecure"]);
  assert.equal(read.skipped.partitioned, 2);
  const moz = read.cookies[0];
  assert.equal(moz.sameSite, "unspecified");
  assert.equal(moz.hostOnly, false);
  assert.ok(Math.abs(moz.expires - (NOW + 7200)) <= 1);
  assert.equal(toWrite(read.cookies[1]).sameSite, "unspecified");
});

function binaryCookies(records) {
  const pages = records.map((cookie) => {
    const strings = [cookie.domain, cookie.name, cookie.path, cookie.value].map((text) => Buffer.from(`${text}\0`));
    let offset = 56;
    const offsets = strings.map((part) => {
      const at = offset;
      offset += part.length;
      return at;
    });
    const record = Buffer.alloc(offset);
    record.writeUInt32LE(offset, 0);
    record.writeUInt32LE(cookie.flags, 8);
    offsets.forEach((at, index) => record.writeUInt32LE(at, 16 + index * 4));
    record.writeDoubleLE(cookie.expires - 978307200, 40);
    record.writeDoubleLE(NOW - 978307200, 48);
    strings.reduce((at, part) => (part.copy(record, at), at + part.length), 56);
    const header = Buffer.alloc(12);
    header.writeUInt32BE(0x100, 0);
    header.writeUInt32LE(1, 4);
    header.writeUInt32LE(16, 8);
    return Buffer.concat([header, Buffer.alloc(4), record]);
  });
  const head = Buffer.alloc(8 + pages.length * 4);
  head.write("cook", 0, "latin1");
  head.writeUInt32BE(pages.length, 4);
  pages.forEach((page, index) => head.writeUInt32BE(page.length, 8 + index * 4));
  return Buffer.concat([head, ...pages, Buffer.alloc(8)]);
}

test("safari binary cookies parse with flags and mac epoch", () => {
  const cookies = parseBinaryCookies(
    binaryCookies([
      { domain: ".apple.com", name: "a", path: "/", value: "1", flags: 0x1 | 0x4 | 0x18, expires: NOW + 100 },
      { domain: "host.apple.com", name: "b", path: "/x", value: "2", flags: 0x8, expires: NOW + 100 },
    ]),
  );
  assert.equal(cookies.length, 2);
  assert.deepEqual(
    [cookies[0].secure, cookies[0].httpOnly, cookies[0].sameSite, cookies[0].hostOnly],
    [true, true, "strict", false],
  );
  assert.deepEqual([cookies[1].sameSite, cookies[1].hostOnly, cookies[1].path], ["lax", true, "/x"]);
  assert.ok(Math.abs(cookies[0].expires - (NOW + 100)) <= 1);
});

test("truncated safari files are rejected instead of half-read", () => {
  const data = binaryCookies([{ domain: ".a.com", name: "a", path: "/", value: "1", flags: 0, expires: NOW + 1 }]);
  assert.throws(() => parseBinaryCookies(data.subarray(0, data.length - 20)), { failure: "unreadable" });
  assert.throws(() => parseBinaryCookies(Buffer.from("nope")), { failure: "unreadable" });
});

function cookie(overrides) {
  return {
    host: "example.com",
    hostOnly: false,
    name: "n",
    value: "v",
    path: "/",
    secure: true,
    httpOnly: false,
    sameSite: "lax",
    expires: NOW + 600,
    created: NOW - 50,
    lastAccess: NOW - 5,
    partitioned: false,
    ...overrides,
  };
}

test("planning skips cookies Chromium would drop or that would delete existing ones", () => {
  const plan = planImport(
    {
      cookies: [
        cookie({ name: "expired", expires: NOW - 1 }),
        cookie({ name: "chips", partitioned: true }),
        cookie({ name: "cf_clearance" }),
        cookie({ name: "__Host-bad", hostOnly: false }),
        cookie({ name: "__Secure-bad", secure: false }),
        cookie({ name: "semi", value: "a;b" }),
        cookie({ name: "huge", value: "x".repeat(5000) }),
        cookie({ name: "ok" }),
        cookie({ name: "__Host-ok", hostOnly: true }),
        cookie({ name: "session", expires: null }),
      ],
      skipped: { undecryptable: 2 },
    },
    NOW,
  );
  assert.deepEqual(plan.writes.map((write) => write.name).sort(), ["__Host-ok", "ok", "session"]);
  assert.deepEqual(plan.skipped, { undecryptable: 2, expired: 1, partitioned: 1, antiBot: 1, invalid: 4 });
  const host = plan.writes.find((write) => write.name === "__Host-ok");
  assert.equal(host.domain, undefined);
  assert.equal(host.url, "https://example.com/");
  assert.equal(plan.writes.find((write) => write.name === "ok").domain, ".example.com");
  assert.equal("expirationDate" in plan.writes.find((write) => write.name === "session"), false);
});

test("duplicates keep the most recently used cookie", () => {
  const plan = planImport(
    { cookies: [cookie({ value: "old", lastAccess: NOW - 100 }), cookie({ value: "new", lastAccess: NOW - 1 })], skipped: {} },
    NOW,
  );
  assert.deepEqual(plan.writes.map((write) => write.value), ["new"]);
});

test("ipv6 hosts get bracketed urls", () => {
  const plan = planImport({ cookies: [cookie({ host: "::1", hostOnly: true, secure: false })], skipped: {} }, NOW);
  assert.equal(plan.writes[0].url, "http://[::1]/");
});

test("chromium profiles come from Local State and hide internal profiles", () => {
  const root = tempDir();
  for (const dir of ["Default", "Profile 1", "Profile 2", "__ARC_SYSTEM_PROFILE"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, "Cookies"), "");
  }
  fs.writeFileSync(
    path.join(root, "Local State"),
    JSON.stringify({
      profile: {
        info_cache: {
          Default: { name: "Personal" },
          "Profile 1": { name: "Personal" },
          "Profile 2": { name: "Work" },
          __ARC_SYSTEM_PROFILE: { name: "System" },
          "../escape": { name: "Evil" },
        },
      },
    }),
  );
  assert.deepEqual(
    chromiumProfiles(root).map((profile) => profile.name),
    ["Personal (Default)", "Personal (Profile 1)", "Work"],
  );
});

test("firefox profiles come from profiles.ini and stay inside the data root", () => {
  const root = tempDir();
  fs.mkdirSync(path.join(root, "Profiles", "abc.default-release"), { recursive: true });
  fs.writeFileSync(path.join(root, "Profiles", "abc.default-release", "cookies.sqlite"), "");
  fs.writeFileSync(
    path.join(root, "profiles.ini"),
    "[Install123]\nDefault=Profiles/abc.default-release\n\n[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abc.default-release\n\n[Profile1]\nName=escape\nIsRelative=1\nPath=../../etc\n",
  );
  assert.deepEqual(firefoxProfiles(root).map((profile) => profile.name), ["default-release"]);
});

test("desktop entries give their icon from the [Desktop Entry] group only", () => {
  const entry = "[Desktop Entry]\nName=Brave\nIcon=brave-browser\n\n[Desktop Action new-window]\nIcon=other\n";
  assert.equal(desktopEntryIcon(entry), "brave-browser");
  assert.equal(desktopEntryIcon("[Desktop Action x]\nIcon=nope\n"), null);
});

test("icon names resolve through the hicolor theme under the user's data dir", () => {
  const home = tempDir();
  const icon = path.join(home, ".local", "share", "icons", "hicolor", "128x128", "apps", "vivaldi.png");
  fs.mkdirSync(path.dirname(icon), { recursive: true });
  fs.writeFileSync(icon, "");
  const saved = process.env.XDG_DATA_HOME;
  delete process.env.XDG_DATA_HOME;
  try {
    assert.equal(resolveIcon("vivaldi", home), icon);
    assert.equal(resolveIcon("/nonexistent/icon.png", home), null);
  } finally {
    if (saved !== undefined) process.env.XDG_DATA_HOME = saved;
  }
});

test("every linux chromium browser can be decrypted from the keyring and every install is identifiable", () => {
  const linux = platformBrowsers("linux");
  assert.ok(linux.length > 0);
  for (const browser of linux) {
    assert.ok(browser.installs.every((install) => install.apps.every((app) => app.endsWith(".desktop"))), browser.id);
    if (browser.kind === "chromium") {
      assert.equal(browser.key.kind, "keyring", browser.id);
      assert.ok(browser.key.applications.length > 0 && browser.key.kwallet.length > 0, browser.id);
    }
  }
  assert.ok(!linux.some((browser) => browser.kind === "safari"));
});
