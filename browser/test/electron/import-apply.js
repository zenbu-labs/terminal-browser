const assert = require("node:assert/strict");
const http = require("node:http");
const { app, session, BrowserWindow } = require("electron");

const { applyImport } = require("../../dist/import/apply.js");
const { planImport } = require("../../dist/import/plan.js");

app.commandLine.appendSwitch("host-resolver-rules", "MAP *.probe.test 127.0.0.1, MAP probe.test 127.0.0.1");
app.setPath("userData", process.env.USER_DATA);
app.on("window-all-closed", () => {});

const NOW = Math.floor(Date.now() / 1000);
const cookie = (overrides) => ({
  host: "example.com",
  hostOnly: false,
  name: "n",
  value: "v",
  path: "/",
  secure: true,
  httpOnly: false,
  sameSite: "lax",
  expires: NOW + 3600,
  created: NOW - 100,
  lastAccess: NOW - 10,
  partitioned: false,
  ...overrides,
});
const plan = (cookies) => planImport({ cookies, skipped: {} }, NOW).writes;
const byName = (list) => Object.fromEntries(list.map((entry) => [entry.name, entry]));
const seed = (s, { host, hostOnly = false, name, value }) =>
  s.cookies.set({
    url: `https://${host}/`,
    ...(hostOnly ? {} : { domain: `.${host}` }),
    name,
    value,
    secure: true,
    expirationDate: NOW + 999,
  });

async function withDebugger(s, run) {
  const win = new BrowserWindow({ show: false, paintWhenInitiallyHidden: true, webPreferences: { offscreen: true, session: s } });
  await win.loadURL("data:text/html,probe");
  win.webContents.debugger.attach("1.3");
  try {
    return await run((method, params) => win.webContents.debugger.sendCommand(method, params));
  } finally {
    win.destroy();
  }
}

const checks = {
  async "attributes survive the round trip"(s) {
    const result = await applyImport(
      s,
      plan([
        cookie({ name: "dom", host: "attrs.test", httpOnly: true, sameSite: "strict" }),
        cookie({ name: "__Host-h", host: "attrs.test", hostOnly: true }),
        cookie({ name: "none", host: "attrs.test", sameSite: "no_restriction" }),
        cookie({ name: "unspec", host: "attrs.test", sameSite: "unspecified" }),
        cookie({ name: "sess", host: "attrs.test", expires: null }),
        cookie({ name: "insecure", host: "attrs.test", secure: false }),
      ]),
    );
    assert.equal(result.imported, 6);
    const got = byName(await s.cookies.get({ domain: "attrs.test" }));
    assert.equal(got.dom.domain, ".attrs.test");
    assert.equal(got.dom.httpOnly, true);
    assert.equal(got.dom.sameSite, "strict");
    assert.equal(got["__Host-h"].hostOnly, true);
    assert.equal(got.none.sameSite, "no_restriction");
    assert.equal(got.unspec.sameSite, "unspecified");
    assert.equal(got.sess.session, true);
    assert.equal(got.insecure.secure, false);
    assert.ok(Math.abs(got.dom.expirationDate - (NOW + 3600)) < 2);
  },

  async "a domain import replaces every cookie sent alongside it and keeps the rest"(s) {
    await seed(s, { host: "google.com", name: "SID", value: "accountA" });
    await seed(s, { host: "google.com", name: "OLDONLY", value: "A" });
    await seed(s, { host: "google.com", hostOnly: true, name: "ROOT", value: "A" });
    await seed(s, { host: "mail.google.com", hostOnly: true, name: "MAIL", value: "A" });
    await seed(s, { host: "unrelated.com", name: "keep", value: "me" });
    await seed(s, { host: "google.co", hostOnly: true, name: "near", value: "keep" });
    const result = await applyImport(s, plan([cookie({ host: "google.com", name: "SID", value: "accountB" })]));
    assert.equal(result.imported, 1);
    const all = byName(await s.cookies.get({}));
    assert.equal(all.SID.value, "accountB");
    for (const gone of ["OLDONLY", "ROOT", "MAIL"]) assert.equal(all[gone], undefined, gone);
    assert.equal(all.keep.value, "me");
    assert.equal(all.near.value, "keep");
  },

  async "nameless cookies are removed like any other"(s) {
    await s.cookies.set({ url: "https://nameless.test/", domain: ".nameless.test", name: "", value: "mine", secure: true, expirationDate: NOW + 999 });
    await applyImport(s, plan([cookie({ host: "nameless.test", hostOnly: true, name: "sid", value: "theirs" })]));
    const left = (await s.cookies.get({})).filter((entry) => entry.domain?.endsWith("nameless.test"));
    assert.deepEqual(left.map((entry) => entry.name), ["sid"]);
  },

  async "host-only cookies only overlap their exact host"(s) {
    await seed(s, { host: "hostonly.test", hostOnly: true, name: "parent", value: "mine" });
    await seed(s, { host: "deep.app.hostonly.test", hostOnly: true, name: "grandchild", value: "mine" });
    await applyImport(s, plan([cookie({ host: "app.hostonly.test", hostOnly: true, name: "child" })]));
    let all = byName(await s.cookies.get({}));
    assert.equal(all.parent?.value, "mine", "a host-only parent never reaches the subdomain");
    assert.equal(all.grandchild?.value, "mine", "a host-only grandchild never sees the subdomain's cookie");
    await seed(s, { host: "other.hostonly.test", hostOnly: true, name: "sibling", value: "mine" });
    await applyImport(s, plan([cookie({ host: "hostonly.test", hostOnly: true, name: "parent", value: "theirs" })]));
    all = byName(await s.cookies.get({}));
    assert.equal(all.parent.value, "theirs");
    assert.equal(all.sibling?.value, "mine", "a host-only import leaves subdomain cookies alone");
    assert.equal(all.child?.value, "v");
  },

  async "partitioned cookies survive an import and a rollback"(s) {
    await withDebugger(s, async (cdp) => {
      const set = (value, extra) =>
        cdp("Network.setCookie", {
          name: "pref",
          value,
          domain: "widgets.test",
          path: "/",
          secure: true,
          sameSite: "None",
          expires: NOW + 3600,
          ...extra,
        });
      await set("plain", {});
      await set("A", { partitionKey: { topLevelSite: "https://portal-a.test", hasCrossSiteAncestor: true } });
      await set("B", { partitionKey: { topLevelSite: "https://portal-b.test", hasCrossSiteAncestor: true } });
      const prefs = async () =>
        (await cdp("Network.getAllCookies")).cookies
          .filter((entry) => entry.name === "pref")
          .map((entry) => `${entry.value}@${entry.partitionKey?.topLevelSite ?? "-"}`)
          .sort()
          .join(",");

      await applyImport(s, plan([cookie({ host: "widgets.test", name: "pref", value: "imported", sameSite: "no_restriction" })]));
      assert.equal(await prefs(), "A@https://portal-a.test,B@https://portal-b.test,imported@-");

      const rejected = [{ url: "https://elsewhere.test/", domain: ".widgets.test", name: "pref", value: "x", path: "/", secure: true, httpOnly: false, sameSite: "lax" }];
      const result = await applyImport(s, rejected);
      assert.equal(result.restoredSites, 1);
      assert.equal(await prefs(), "A@https://portal-a.test,B@https://portal-b.test,imported@-");
    });
  },

  async "a site whose imported cookies are all rejected keeps its existing cookies"(s) {
    await s.cookies.set({ url: "https://bank.test/", domain: ".bank.test", name: "auth", value: "mine", secure: true, httpOnly: true, sameSite: "strict", expirationDate: NOW + 999 });
    await s.cookies.set({ url: "https://bank.test/", name: "hostonly", value: "x", secure: true, expirationDate: NOW + 999 });
    const writes = [
      { url: "https://other.test/", domain: ".bank.test", name: "auth", value: "theirs", path: "/", secure: true, httpOnly: false, sameSite: "lax", expirationDate: NOW + 99 },
      ...plan([cookie({ host: "fine.test", name: "ok" })]),
    ];
    const result = await applyImport(s, writes);
    assert.equal(result.imported, 1);
    assert.equal(result.restoredSites, 1);
    const bank = byName(await s.cookies.get({ domain: "bank.test" }));
    assert.equal(bank.auth.value, "mine");
    assert.equal(bank.auth.httpOnly, true);
    assert.equal(bank.auth.sameSite, "strict");
    assert.equal(bank.hostonly.hostOnly, true);
  },

  async "concurrent imports into one session are refused"(s) {
    const writes = plan(Array.from({ length: 300 }, (_, index) => cookie({ host: `bulk${index}.test`, name: `c${index}` })));
    const first = applyImport(s, writes);
    await assert.rejects(applyImport(s, writes), /already running/);
    assert.equal((await first).imported, 300);
  },

  async "pages receive imported cookies and scripts cannot read httpOnly ones"(s) {
    const seen = [];
    const server = http.createServer((request, response) => {
      seen.push(request.headers.cookie ?? "");
      response.end("<html><body>hi</body></html>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    await applyImport(
      s,
      plan([
        cookie({ host: "probe.test", name: "visible", value: "1", secure: false }),
        cookie({ host: "probe.test", name: "hidden", value: "2", secure: false, httpOnly: true }),
        cookie({ host: "www.probe.test", hostOnly: true, name: "elsewhere", value: "3", secure: false }),
      ]),
    );
    const win = new BrowserWindow({ show: false, paintWhenInitiallyHidden: true, webPreferences: { offscreen: true, session: s } });
    await win.loadURL(`http://probe.test:${server.address().port}/`);
    const script = await win.webContents.executeJavaScript("document.cookie");
    win.destroy();
    server.close();
    assert.match(seen[0], /visible=1/);
    assert.match(seen[0], /hidden=2/);
    assert.doesNotMatch(seen[0], /elsewhere/);
    assert.match(script, /visible=1/);
    assert.doesNotMatch(script, /hidden/);
  },
};

const restartChecks = {
  async "persistent cookies survive a restart and session cookies do not"(s) {
    const got = byName(await s.cookies.get({ domain: "attrs.test" }));
    assert.equal(got.dom?.value, "v");
    assert.equal(got.sess, undefined);
  },
};

app.whenReady().then(async () => {
  const s = session.fromPartition("persist:import-apply-test");
  const suite = process.env.PHASE === "restart" ? restartChecks : checks;
  if (suite === checks) await s.clearStorageData();
  const names = Object.keys(suite);
  process.stdout.write(`${JSON.stringify({ expected: names.length })}\n`);
  for (const [name, check] of Object.entries(suite)) {
    try {
      await check(s);
      process.stdout.write(`${JSON.stringify({ name, ok: true })}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ name, ok: false, error: String(error?.stack ?? error) })}\n`);
    }
  }
  app.exit(0);
});
