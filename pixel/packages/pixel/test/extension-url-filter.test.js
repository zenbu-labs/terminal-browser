const assert = require("node:assert/strict");
const { test } = require("node:test");

const { eventUrlFilterMatches, urlFilterMatches } = require("../dist/extensions/engine/url-filter.js");

test("webNavigation's url filters match like Chrome's", () => {
  const url = "https://docs.example.com:8443/guide/intro?x=1#top";
  assert.ok(urlFilterMatches({ hostSuffix: "example.com" }, url));
  assert.ok(urlFilterMatches({ hostEquals: "docs.example.com", pathPrefix: "/guide" }, url));
  assert.ok(urlFilterMatches({ urlMatches: "intro\\?x=\\d" }, url));
  assert.equal(urlFilterMatches({ hostEquals: "example.com" }, url), false);
  assert.equal(urlFilterMatches({ schemes: ["http"] }, url), false);
  assert.ok(eventUrlFilterMatches({ url: [{ hostEquals: "a.com" }, { hostSuffix: "example.com" }] }, url));
  assert.equal(eventUrlFilterMatches({ url: [{ hostEquals: "a.com" }] }, url), false);
});

test("a pathological urlMatches can't hang the browser", () => {
  const started = Date.now();
  urlFilterMatches({ urlMatches: "(a+)+$" }, `https://x.com/${"a".repeat(40)}!`);
  assert.ok(Date.now() - started < 1000);
});
