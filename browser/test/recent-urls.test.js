const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { RecentUrls, historyMatch, rankRecent, recentKey } = require("../dist/session/recent-urls.js");

const HOME = os.homedir();

const NOW = Date.UTC(2026, 11, 8);
const DAY = 24 * 60 * 60 * 1000;

function entry(url, { visits = 1, daysAgo = 0, title = "" } = {}) {
  return { url, title, favicon: null, visits, lastVisit: NOW - daysAgo * DAY };
}

const urls = (matches) => matches.map((match) => match.url);

test("a typed prefix of a site goes to that site's root", () => {
  const entries = [
    entry("https://github.com/RobPruzan/terminal-browser", { visits: 20 }),
    entry("https://github.com/RobPruzan/terminal-browser/pulls", { visits: 5 }),
  ];
  const [top] = rankRecent(entries, "gith", NOW);
  assert.equal(top.url, "https://github.com/");
  assert.equal(top.confident, true);
});

test("the site visited more often wins a shared prefix", () => {
  const entries = [
    entry("https://www.google.com/", { visits: 2, daysAgo: 20 }),
    entry("https://github.com/", { visits: 40 }),
  ];
  assert.deepEqual(urls(rankRecent(entries, "g", NOW)).slice(0, 2), ["https://github.com/", "https://www.google.com/"]);
});

test("www and the scheme are ignored when matching", () => {
  const entries = [entry("https://www.youtube.com/")];
  assert.equal(rankRecent(entries, "you", NOW)[0].url, "https://www.youtube.com/");
  assert.equal(rankRecent(entries, "www.you", NOW)[0].url, "https://www.youtube.com/");
  assert.equal(rankRecent(entries, "https://you", NOW)[0].url, "https://www.youtube.com/");
});

test("ports count as part of the site", () => {
  const entries = [entry("http://localhost:3000/dashboard", { visits: 3 })];
  assert.equal(rankRecent(entries, "localhost:3", NOW)[0].url, "http://localhost:3000/");
  assert.deepEqual(rankRecent(entries, "localhost:4", NOW), []);
});

test("typing a path matches pages by address", () => {
  const entries = [
    entry("https://github.com/RobPruzan/terminal-browser", { visits: 3 }),
    entry("https://github.com/vercel/next.js", { visits: 9 }),
  ];
  const ranked = rankRecent(entries, "github.com/robp", NOW);
  assert.deepEqual(urls(ranked), ["https://github.com/RobPruzan/terminal-browser"]);
  assert.equal(ranked[0].confident, true);
});

test("letters in the middle of a word do not match", () => {
  const entries = [entry("https://github.com/", { visits: 50, title: "GitHub" })];
  assert.deepEqual(rankRecent(entries, "hub", NOW), []);
  assert.deepEqual(rankRecent(entries, "ithu", NOW), []);
});

test("a subdomain's site name matches but is not taken on enter", () => {
  const entries = [entry("https://news.ycombinator.com/", { visits: 10 })];
  const [top] = rankRecent(entries, "ycomb", NOW);
  assert.equal(top.url, "https://news.ycombinator.com/");
  assert.equal(top.confident, false);
});

test("searches with spaces match page titles without being taken on enter", () => {
  const entries = [entry("https://react.dev/reference/react/hooks", { visits: 4, title: "Built-in React Hooks" })];
  const [top] = rankRecent(entries, "react hooks", NOW);
  assert.equal(top.url, "https://react.dev/reference/react/hooks");
  assert.equal(top.confident, false);
  assert.deepEqual(rankRecent(entries, "react routers", NOW), []);
});

test("an old one-off page does not show up for a loose title match", () => {
  const entries = [entry("https://example.com/a", { visits: 1, daysAgo: 60, title: "Rust ownership explained" })];
  assert.deepEqual(rankRecent(entries, "rust", NOW), []);
});

test("an old one-off site still matches its own name", () => {
  const entries = [entry("https://rust-lang.org/", { visits: 1, daysAgo: 60 })];
  assert.equal(rankRecent(entries, "rust", NOW)[0].url, "https://rust-lang.org/");
});

test("at most three recent results show", () => {
  const entries = ["a", "b", "c", "d", "e"].map((name) => entry(`https://s${name}.com/`));
  assert.equal(rankRecent(entries, "s", NOW).length, 3);
});

test("only the first result can be taken on enter", () => {
  const entries = [entry("https://github.com/", { visits: 9 }), entry("https://gitlab.com/")];
  const ranked = rankRecent(entries, "git", NOW);
  assert.deepEqual(
    ranked.map((match) => match.confident),
    [true, false],
  );
});

test("empty queries match nothing", () => {
  assert.deepEqual(rankRecent([entry("https://github.com/")], "   ", NOW), []);
});

test("web pages and local files are remembered, internal pages are not", () => {
  assert.equal(recentKey("https://a.com/x#frag"), "https://a.com/x");
  assert.equal(recentKey("file:///tmp/a.html"), "file:///tmp/a.html");
  assert.equal(recentKey("terminal-browser-file://file/tmp/a.md"), "terminal-browser-file://file/tmp/a.md");
  assert.equal(recentKey("terminal-browser://history"), null);
  assert.equal(recentKey("https://user:pw@a.com/"), null);
});

test("local files match by file name and by path", () => {
  const readme = `terminal-browser-file://file${HOME}/projects/app/README.md`;
  const report = `file://${HOME}/projects/app/coverage/index.html`;
  const entries = [entry(readme, { visits: 3 }), entry(report)];
  const byName = rankRecent(entries, "read", NOW);
  assert.equal(byName[0].url, readme);
  assert.equal(byName[0].confident, true);
  assert.equal(rankRecent(entries, "~/projects/app/cov", NOW)[0].url, report);
  assert.equal(rankRecent(entries, `${HOME}/projects/app/README`, NOW)[0].url, readme);
  assert.equal(rankRecent(entries, "coverage", NOW)[0].confident, false);
  assert.deepEqual(rankRecent(entries, "eadme", NOW), []);
});

test("a file address being edited matches local files by path", () => {
  const entries = [entry("file:///tmp/my%20reports/summary.html"), entry("terminal-browser-file://file/tmp/my%20reports/notes.md")];
  assert.deepEqual(urls(rankRecent(entries, "file:///tmp/my%20reports/sum", NOW)), [entries[0].url]);
  assert.deepEqual(urls(rankRecent(entries, "terminal-browser-file://file/tmp/my%20reports/no", NOW)), [entries[1].url]);
  assert.equal(rankRecent(entries, "file:///tmp/my%20reports/sum", NOW)[0].confident, false);
  assert.equal(rankRecent(entries, "file:///tmp/my%20reports/summary.html", NOW)[0].confident, true);
  assert.equal(rankRecent(entries, "file:///tmp/my%20reports/summary.html#totals", NOW).some((match) => match.confident), false);
  const printed = [entry("file:///tmp/report.html?mode=print")];
  assert.equal(rankRecent(printed, "file:///tmp/report.html?mode=print", NOW)[0].confident, true);
});

test("history keywords find the tab history item", () => {
  assert.equal(historyMatch("recent"), "exact");
  assert.equal(historyMatch("History"), "exact");
  assert.equal(historyMatch("tab history"), "exact");
  assert.equal(historyMatch("rec"), "partial");
  assert.equal(historyMatch("hist"), "partial");
  assert.equal(historyMatch("visi"), "partial");
  assert.equal(historyMatch("re"), null);
  assert.equal(historyMatch("recipes"), null);
});

test("lowering the limit forgets the least recently visited pages", () => {
  const store = new RecentUrls(null, 10);
  for (let i = 0; i < 6; i++) store.visit(`https://s${i}.com/`, i);
  store.setLimit(2);
  assert.deepEqual(
    [...store.all()].map((e) => e.url),
    ["https://s4.com/", "https://s5.com/"],
  );
});

test("the store forgets the least recently visited page past its limit", () => {
  const store = new RecentUrls(null, 3);
  store.visit("https://a.com/", 1);
  store.visit("https://b.com/", 2);
  store.visit("https://c.com/", 3);
  store.visit("https://a.com/", 4);
  store.visit("https://d.com/", 5);
  assert.deepEqual(
    [...store.all()].map((e) => e.url),
    ["https://c.com/", "https://a.com/", "https://d.com/"],
  );
  assert.equal([...store.all()].find((e) => e.url === "https://a.com/").visits, 2);
});

test("the store saves to disk and clearing deletes the file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recent-urls-"));
  const file = path.join(dir, "recent-urls.json");
  const store = new RecentUrls(file);
  store.visit("https://github.com/", NOW);
  store.describe("https://github.com/", "GitHub", "/tmp/icon.png");
  store.flush();
  const reloaded = new RecentUrls(file);
  assert.deepEqual([...reloaded.all()], [
    { url: "https://github.com/", title: "GitHub", favicon: "/tmp/icon.png", visits: 1, lastVisit: NOW },
  ]);
  reloaded.clear();
  assert.equal(reloaded.size, 0);
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("reloading keeps more than the default limit until a limit is applied", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recent-urls-"));
  const file = path.join(dir, "recent-urls.json");
  const big = new RecentUrls(file, 6000);
  for (let i = 0; i < 5500; i++) big.visit(`https://s${i}.com/`, i);
  big.flush();
  const reloaded = new RecentUrls(file);
  assert.equal(reloaded.size, 5500);
  reloaded.setLimit(20000);
  assert.equal(reloaded.size, 5500);
  reloaded.setLimit(5000);
  assert.equal(reloaded.size, 5000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a pasted full address is not swapped for a longer remembered one", () => {
  const entries = [entry("https://example.com/docs-old", { visits: 5 })];
  const pasted = rankRecent(entries, "https://example.com/docs", NOW);
  assert.equal(pasted[0].url, "https://example.com/docs-old");
  assert.equal(pasted[0].confident, false);
  assert.equal(rankRecent(entries, "https://example.com/docs-old", NOW)[0].confident, true);
  assert.equal(rankRecent(entries, "example.com/docs", NOW)[0].confident, true);
});

test("hash routes are kept, other fragments are dropped", () => {
  assert.equal(recentKey("https://app.com/#/settings"), "https://app.com/#/settings");
  assert.equal(recentKey("https://app.com/#!/inbox"), "https://app.com/#!/inbox");
  assert.equal(recentKey("https://app.com/page#section-2"), "https://app.com/page");
  assert.equal(recentKey("https://app.com/cb#access_token=secret"), "https://app.com/cb");
  const entries = [entry("https://app.com/#/settings", { visits: 3 })];
  assert.equal(rankRecent(entries, "app.com/#/sett", NOW)[0].url, "https://app.com/#/settings");
});

test("a site name with a trailing slash means the site, not a remembered route", () => {
  const visitedRoot = [entry("https://app.com/"), entry("https://app.com/#/settings", { visits: 9 })];
  const [top] = rankRecent(visitedRoot, "app.com/", NOW);
  assert.equal(top.url, "https://app.com/");
  assert.equal(top.confident, true);
  const onlyRoute = [entry("https://app.com/#/settings", { visits: 9 })];
  assert.equal(rankRecent(onlyRoute, "app.com/", NOW)[0].url, "https://app.com/");
  assert.equal(rankRecent(onlyRoute, "https://app.com/", NOW)[0].confident, true);
});

test("a pasted root only takes the remembered root with the same scheme and host", () => {
  const entries = [entry("https://localhost:3000/docs", { visits: 4 }), entry("https://www.site.com/", { visits: 4 })];
  assert.equal(rankRecent(entries, "http://localhost:3000/", NOW)[0].confident, false);
  assert.equal(rankRecent(entries, "https://localhost:3000/", NOW)[0].confident, true);
  assert.equal(rankRecent(entries, "https://site.com/", NOW)[0].confident, false);
  assert.equal(rankRecent(entries, "https://www.site.com/", NOW)[0].confident, true);
  assert.equal(rankRecent(entries, "localhost:3000/", NOW)[0].confident, true);
});
