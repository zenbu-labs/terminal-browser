const assert = require("node:assert/strict");
const { test } = require("node:test");

const { isLocalhost } = require("../dist/url.js");

test("addresses on this machine count as localhost", () => {
  for (const url of [
    "http://localhost/",
    "http://localhost:3000/app?x=1",
    "https://localhost:8443/",
    "http://LOCALHOST:3000/",
    "http://web.localhost:3000/",
    "http://127.0.0.1:8080/",
    "http://127.0.1.1/",
    "http://0.0.0.0:5173/",
    "http://[::1]:3000/",
  ]) {
    assert.equal(isLocalhost(url), true, url);
  }
});

test("other addresses do not count as localhost", () => {
  for (const url of [
    "https://example.com/",
    "https://localhost.example.com/",
    "https://notlocalhost/",
    "https://example.com/?next=http://localhost:3000",
    "http://127.0.0.1.example.com/",
    "http://192.168.1.4:3000/",
    "file:///tmp/localhost.html",
    "about:blank",
    "",
  ]) {
    assert.equal(isLocalhost(url), false, url);
  }
});
