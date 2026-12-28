const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const { renderCode } = require("../dist/pages/code.js");
const { codeLanguage } = require("../dist/pages/languages.js");
const { renderMarkdown } = require("../dist/pages/markdown.js");
const { highlight } = require("../dist/pages/highlight.js");
const { isRenderedDocument, normalizeUrl } = require("../dist/url.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-code-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const search = (query) => `search:${query}`;
const file = (name) => {
  const target = path.join(dir, name);
  fs.writeFileSync(target, "x = 1\n");
  return target;
};

test("files are recognised by extension and by name", () => {
  assert.equal(codeLanguage("/a/main.TS"), "typescript");
  assert.equal(codeLanguage("/a/Dockerfile"), "docker");
  assert.equal(codeLanguage("/a/Dockerfile.dev"), "docker");
  assert.equal(codeLanguage("/a/.env.local"), "dotenv");
  assert.equal(codeLanguage("/a/CMakeLists.txt"), "cmake");
  for (const name of ["index.html", "logo.svg", "notes.txt", "a.md", "a.png", "LICENSE", "constructor", "a.constructor"]) {
    assert.equal(codeLanguage(`/a/${name}`), null, name);
  }
});

test("every language in the table exists in the highlighter", async () => {
  const { bundledLanguages } = await import("shiki/langs");
  const source = fs.readFileSync(path.join(__dirname, "../src/pages/languages.ts"), "utf8");
  const languages = new Set([...source.matchAll(/: "([^"]+)"/g)].map((match) => match[1]));
  assert.ok(languages.size > 120);
  assert.deepEqual([...languages].filter((language) => !(language in bundledLanguages)), []);
});

test("code files open as documents and other files stay file urls", () => {
  const ts = file("main.ts");
  const spaced = file("a b#c.py");
  assert.equal(normalizeUrl(ts, undefined, search), `terminal-browser-file://file${ts}`);
  assert.equal(normalizeUrl(`file://${ts}#L3`, undefined, search), `terminal-browser-file://file${ts}#L3`);
  assert.equal(normalizeUrl(`${ts}#L12`, undefined, search), `terminal-browser-file://file${ts}#L12`);
  assert.equal(normalizeUrl("./main.ts#L12", dir, search), `terminal-browser-file://file${ts}#L12`);
  assert.equal(normalizeUrl(spaced, undefined, search), `terminal-browser-file://file${dir}/a%20b%23c.py`);
  for (const name of ["a.html", "a.svg", "a.txt", "a.unknown"]) {
    const target = file(name);
    assert.equal(normalizeUrl(target, undefined, search), `file://${target}`);
  }
  const folder = path.join(dir, "three.js");
  fs.mkdirSync(folder);
  assert.equal(normalizeUrl(folder, undefined, search), `file://${folder}`);
});

test("rendered documents are markdown and code", () => {
  assert.equal(isRenderedDocument("terminal-browser-file://file/a/main.ts#L3"), true);
  assert.equal(isRenderedDocument("terminal-browser-file://file/a/README.md"), true);
  assert.equal(isRenderedDocument("terminal-browser-file://file/a/index.html"), false);
  assert.equal(isRenderedDocument("https://example.com/main.ts"), false);
  assert.equal(isRenderedDocument("terminal-browser-file://file/a/100%.ts"), true);
});

test("a code page escapes its source and numbers its lines", async () => {
  const page = await renderCode('const a = "</code><script>alert(1)</script>";\r\n\r\nlet b;\r\n', "<x>.ts", "typescript", null);
  assert.ok(!page.includes("<script"));
  assert.ok(page.includes("<title>&lt;x&gt;.ts</title>"));
  assert.ok(page.includes('<span class="syntax-keyword">'));
  assert.equal(page.match(/ id="L\d+"/g).length, 3);
});

test("large files and unknown languages keep their text", async () => {
  assert.equal(await highlight("a < b", "nope"), "a &lt; b");
  assert.equal(await highlight("a < b", "constructor"), "a &lt; b");
  const large = "let a = 1;\n".repeat(120_000);
  assert.equal(await highlight(large, "typescript"), large);
});

test("markdown code blocks are highlighted", async () => {
  const fence = (language, code) => `\`\`\`${language}\n${code}\n\`\`\`\n\n`;
  const page = await renderMarkdown(
    fence("zig", 'const std = @import("std");') + fence("TypeScript", "let a = '<b>';") + fence("", "let plain;") + fence("nope", "a < b"),
    "a.md",
    null,
  );
  assert.match(page, /<code class="language-zig"><span class="syntax-keyword">/);
  assert.match(page, /<code class="language-TypeScript"><span class="syntax-keyword">/);
  assert.ok(page.includes("<code>let plain;"));
  assert.ok(page.includes("a &lt; b"));
  assert.ok(!page.includes("<b>"));
});
