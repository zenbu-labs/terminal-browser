const assert = require("node:assert/strict");
const { test } = require("node:test");

const { BrowserImport, mergeBrowsers } = require("../dist/session/browser-import.js");
const { ImportError } = require("../dist/import/cookie.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));

const item = (id, extra = {}) => ({ id, name: id.toUpperCase(), enabled: true, icon: null, folder: null, status: "ready", ...extra });
const login = (id, dir) => ({ id, name: dir, cookies: `/data/${dir}/Network/Cookies` });
const source = (id, name, profiles) => ({ browser: { id, name, kind: "chromium", installs: [], key: { kind: "none" } }, profiles });
const extensionBrowser = (key, name, profiles) => ({ key, name, profiles });
const extensionProfile = (key, items) => ({ key, name: key, dir: `/data/${key}`, items });

function setup({ items = [item("a"), item("b", { enabled: false })], sites = 3, ssh = false, install, logins, sources } = {}) {
  const calls = { installs: [], logins: 0, storeChecks: 0, toasts: [], opened: 0, closed: 0, reloads: 0 };
  const importer = new BrowserImport({
    findSources: sources ?? (() => [source("chrome", "Google Chrome", [login("0:Work", "Work")]), source("safari", "Safari", [login("0:default", "Safari")])]),
    importLogins: async () => {
      calls.logins++;
      return logins ? logins(calls.logins) : { sites };
    },
    browserIcon: async () => null,
    extensions: () =>
      ssh
        ? null
        : {
            find: async () => [extensionBrowser("chrome", "Google Chrome", [extensionProfile("Work", items)])],
            checkStore: async (checked) => {
              calls.storeChecks++;
              for (const entry of checked) if (entry.id === "gone") Object.assign(entry, { status: "unavailable" });
            },
            install: async (browser, profile, id) => {
              calls.installs.push([browser, profile, id]);
              if (install) return install(id);
              return { id, name: id, version: "1", enabled: id !== "b", needsApproval: false };
            },
            enable: async () => true,
          },
    canOpen: () => !importer.visible,
    opened: () => calls.opened++,
    closed: () => calls.closed++,
    requestRender: () => {},
    toast: (text, options = {}) => calls.toasts.push({ text, ...options }),
    dismissToast: () => {},
    reloadPage: () => calls.reloads++,
  });
  return { importer, calls };
}

const steps = (importer) => Object.fromEntries(importer.view().extensions.rows.map((row) => [row.id, row.step]));

test("logins and extensions of the same profile become one choice", () => {
  const work = extensionProfile("Work", [item("a")]);
  const other = extensionProfile("Other", []);
  const merged = mergeBrowsers(
    [source("chrome", "Google Chrome", [login("0:Work", "Work")]), source("firefox", "Firefox", [login("0:x", "x")])],
    [extensionBrowser("chrome", "Google Chrome", [other, work]), extensionBrowser("thorium", "Thorium", [other])],
  );
  assert.deepEqual(merged.map((browser) => browser.id), ["chrome", "firefox", "thorium"]);
  assert.deepEqual(merged[0].profiles.map((profile) => [profile.name, Boolean(profile.login), profile.extensions?.key]), [["Work", true, "Work"], ["Other", false, "Other"]]);
  assert.equal(merged[1].profiles[0].extensions, null);
  assert.equal(merged[2].source, null);
});

test("both are ticked at first, and importing brings in logins and then every extension", async () => {
  const { importer, calls } = setup();
  await importer.open();
  const view = importer.view();
  assert.equal(view.logins.checked, true);
  assert.deepEqual([view.extensions.checked, view.extensions.selected, view.extensions.open], [true, 2, false]);
  assert.equal(calls.storeChecks, 0);
  await importer.start();
  assert.equal(calls.logins, 1);
  assert.deepEqual(calls.installs, [["chrome", "Work", "a"], ["chrome", "Work", "b"]]);
  assert.equal(importer.visible, false);
  assert.equal(calls.toasts.length, 1);
  assert.equal(calls.toasts[0].text, "Imported logins for 3 sites and 2 extensions from Google Chrome");
  calls.toasts[0].action.run();
  assert.equal(calls.reloads, 1);
});

test("the Web Store is only asked about a profile once its list is open", async () => {
  const { importer, calls } = setup({ items: [item("a"), item("gone")] });
  await importer.open();
  assert.equal(calls.storeChecks, 0);
  importer.toggleList();
  await tick();
  importer.toggleList();
  importer.toggleList();
  await tick();
  assert.equal(calls.storeChecks, 1);
  const { extensions } = importer.view();
  assert.deepEqual([extensions.selected, extensions.total], [1, 1]);
  assert.equal(extensions.rows.find((row) => row.id === "gone").blocked, "not_on_store");
});

test("from the extensions page only Extensions is ticked, with the list open", async () => {
  const { importer, calls } = setup();
  await importer.open("extensions");
  const view = importer.view();
  assert.equal(view.logins.checked, false);
  assert.equal(view.extensions.open, true);
  await importer.start();
  assert.equal(calls.logins, 0);
  assert.equal(calls.toasts[0].text, "Imported 2 extensions from Google Chrome");
});

test("unticking every extension unticks the group, and ticking the group selects them all", async () => {
  const { importer } = setup();
  await importer.open();
  importer.toggleExtension("a");
  importer.toggleExtension("b");
  assert.equal(importer.view().extensions.checked, false);
  importer.toggleLogins();
  assert.equal(importer.view().canStart, false);
  importer.toggleExtensions();
  assert.equal(importer.view().extensions.selected, 2);
});

test("ticking one extension while the group is off imports just that one", async () => {
  const { importer } = setup();
  await importer.open();
  importer.toggleExtensions();
  importer.toggleExtension("b");
  assert.deepEqual(importer.view().extensions.rows.filter((row) => row.checked).map((row) => row.id), ["b"]);
});

test("an unpacked extension can be ticked and says it is unpacked", async () => {
  const { importer } = setup({ items: [item("a", { folder: "/code/a" })] });
  await importer.open();
  const [row] = importer.view().extensions.rows;
  assert.deepEqual([row.checked, row.unpacked, row.blocked], [true, true, null]);
});

test("reasons for a row that can't be used", async () => {
  const blocked = async (items) => {
    const { importer } = setup({ items });
    await importer.open();
    return importer.view().extensions.blocked;
  };
  assert.equal(await blocked([]), "none");
  assert.equal(await blocked([item("a", { status: "installed" })]), "installed");
  assert.equal(await blocked([item("a", { status: "installed" }), item("c", { status: "unavailable" })]), null);
  const { importer } = setup();
  await importer.open();
  importer.pickBrowser("safari");
  assert.equal(importer.view().extensions.blocked, "unsupported");
  assert.equal(importer.view().canStart, true);
});

test("--ssh sessions only offer logins", async () => {
  const { importer, calls } = setup({ ssh: true });
  await importer.open();
  assert.equal(importer.view().extensions, null);
  await importer.start();
  assert.equal(calls.toasts[0].text, "Imported logins for 3 sites from Google Chrome");
});

test("hiding keeps the import going and says so, and it can be shown again", async () => {
  let finish;
  const { importer, calls } = setup({ install: (id) => (id === "a" ? new Promise((resolve) => (finish = resolve)) : { id, enabled: true, needsApproval: false }) });
  await importer.open();
  const running = importer.start();
  await tick();
  assert.equal(importer.view().phase, "running");
  importer.close();
  assert.equal(importer.visible, false);
  assert.deepEqual([calls.toasts[0].text, calls.toasts[0].sticky], ["Importing from Google Chrome…", true]);
  calls.toasts[0].action.run();
  await tick();
  assert.equal(importer.view().phase, "running");
  importer.close();
  finish({ id: "a", enabled: true, needsApproval: false });
  await running;
  assert.equal(calls.toasts.at(-1).text, "Imported logins for 3 sites and 2 extensions from Google Chrome");
});

test("stopping finishes the current extension and skips the rest", async () => {
  let finish;
  const { importer, calls } = setup({ install: () => new Promise((resolve) => (finish = resolve)) });
  await importer.open();
  const running = importer.start();
  await tick();
  assert.equal(importer.view().stop, "available");
  importer.stop();
  assert.equal(importer.view().stop, "stopping");
  assert.deepEqual(steps(importer), { a: "working", b: "skipped" });
  finish({ id: "a", enabled: true, needsApproval: false });
  await running;
  assert.equal(calls.installs.length, 1);
  assert.equal(calls.toasts[0].text, "Imported logins for 3 sites and 1 extension from Google Chrome");
});

test("an extension that needs approval keeps the dialog open until it is allowed", async () => {
  const { importer, calls } = setup({ install: (id) => ({ id, enabled: id !== "a", needsApproval: id === "a" }) });
  await importer.open();
  await importer.start();
  assert.equal(importer.view().phase, "finished");
  assert.deepEqual(steps(importer), { a: "approval", b: "done" });
  assert.equal(calls.toasts.length, 0);
  await importer.approve("a");
  assert.equal(importer.visible, false);
  assert.equal(calls.toasts[0].text, "Imported logins for 3 sites and 2 extensions from Google Chrome");
});

test("a hidden import that needs approval asks for a review", async () => {
  let finish;
  const { importer, calls } = setup({ items: [item("a")], install: () => new Promise((resolve) => (finish = resolve)) });
  await importer.open();
  const running = importer.start();
  await tick();
  importer.close();
  finish({ id: "a", enabled: false, needsApproval: true });
  await running;
  assert.equal(calls.toasts.at(-1).text, "1 extension needs approval");
  calls.toasts.at(-1).action.run();
  await tick();
  assert.deepEqual(steps(importer), { a: "approval" });
});

test("when logins fail the extensions still come over, and only the logins are tried again", async () => {
  const { importer, calls } = setup({
    logins: (attempt) => {
      if (attempt === 1) throw new ImportError("keyDenied");
      return { sites: 1 };
    },
  });
  await importer.open();
  await importer.start();
  assert.equal(importer.view().failure, "keyDenied");
  assert.equal(importer.view().logins.step, "failed");
  assert.equal(calls.installs.length, 2);
  await importer.retryLogins();
  assert.equal(calls.installs.length, 2);
  assert.equal(calls.toasts[0].text, "Imported logins for 1 site and 2 extensions from Google Chrome");
});

test("full disk access that reveals more profiles goes back to choosing one", async () => {
  let granted = false;
  const { importer } = setup({
    logins: () => {
      throw new ImportError("fullDiskAccess");
    },
    sources: () => [source("safari", "Safari", [login("0:default", "Safari"), ...(granted ? [login("0:work", "Work")] : [])])],
  });
  await importer.open();
  await importer.start();
  granted = true;
  await importer.retryLogins();
  assert.equal(importer.view().phase, "pick");
  assert.equal(importer.view().profiles.length, 2);
});

test("a failed extension stays listed with its reason", async () => {
  const { importer } = setup({ items: [item("a")], install: () => Promise.reject(new Error("Signature check failed")) });
  await importer.open();
  await importer.start();
  assert.equal(importer.view().extensions.rows[0].error, "Signature check failed");
});

test("no other browsers leaves nothing to import", async () => {
  const { importer } = setup({ ssh: true, sources: () => [] });
  await importer.open();
  assert.deepEqual(importer.view().browsers, []);
  assert.equal(importer.view().canStart, false);
});

test("leaving the terminal drops a choice but not a running import", async () => {
  let finish;
  const { importer, calls } = setup({ items: [item("a")], install: () => new Promise((resolve) => (finish = resolve)) });
  await importer.open();
  importer.detach();
  assert.equal(importer.visible, false);
  await importer.open();
  const running = importer.start();
  await tick();
  importer.detach();
  finish({ id: "a", enabled: true, needsApproval: false });
  await running;
  assert.match(calls.toasts.at(-1).text, /^Imported logins/);
});
