const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const { renderCode } = require("../dist/pages/code.js");
const { codeLanguage } = require("../dist/pages/languages.js");
const { decodeText } = require("../dist/pages/decode.js");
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
  assert.equal(await highlight("a < b", "nope"), null);
  assert.equal(await highlight("a < b", "constructor"), null);
  assert.ok((await renderCode("a < b", "a", "nope", null)).includes('id="L1">a &lt; b</span>'));
  const large = "let a = 1;\n".repeat(120_000);
  assert.equal(await highlight(large, "typescript"), null);
  const exported = path.join(dir, "export.csv");
  fs.writeFileSync(exported, "");
  fs.truncateSync(exported, 6 * 1024 * 1024);
  assert.equal(normalizeUrl(exported, undefined, search), `file://${exported}`);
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
  assert.match(page, /a &#x3C; b/);
  assert.ok(!page.includes("<b>"));
});

test("html inside markdown code blocks keeps its line breaks and links", async () => {
  const block = (language, code) => `<pre><code class="language-${language}">${code}</code></pre>\n\n`;
  const page = await renderMarkdown(
    block("js", "let a;<br>let b;") + block("nope", 'see <a href="https://example.com">this</a>'),
    "a.md",
    null,
  );
  assert.match(page, /;<\/span>\n<span class="syntax-keyword">let/);
  assert.ok(page.includes('<a href="https://example.com">this</a>'));
});

test("markdown parses raw html the way a browser does", async () => {
  const page = await renderMarkdown(
    '<table><tr><td>a &amp; b</td></tr></table>\n\n<details><summary>More</summary>\n\n**bold**\n\n</details>\n\n<svg viewBox="0 0 1 1"><linearGradient id="g"></linearGradient></svg>\n',
    "a.md",
    null,
  );
  assert.ok(page.includes("<table><tbody><tr><td>a &#x26; b</td></tr></tbody></table>"));
  assert.match(page, /<details><summary>More<\/summary>\s*<p><strong>bold<\/strong><\/p>\s*<\/details>/);
  assert.ok(page.includes('<svg viewBox="0 0 1 1"><linearGradient id="g"></linearGradient></svg>'));
});

test("markdown decodes a character reference that ends a raw html block", async () => {
  for (const reference of ["&amp", "&#38", "&#x26"]) {
    const page = await renderMarkdown(`<div>a ${reference}\n\nafter\n`, "a.md", null);
    assert.match(page, /<div>\s*a &#x26;\s*<p>after<\/p>\s*<\/div>/, reference);
    const last = await renderMarkdown(`<div>a ${reference}`, "a.md", null);
    assert.match(last, /<div>a &#x26;\s*<\/div>/, reference);
  }
});

test("markdown math is rendered as mathml", async () => {
  const page = await renderMarkdown("$x^2$\n\n$$\ny_1\n$$\n", "a.md", null);
  assert.match(page, /<math xmlns="http:\/\/www\.w3\.org\/1998\/Math\/MathML"><semantics><mrow><msup><mi>x<\/mi><mn>2<\/mn><\/msup>/);
  assert.match(page, /<math xmlns="http:\/\/www\.w3\.org\/1998\/Math\/MathML" display="block"><semantics><mrow><msub><mi>y<\/mi><mn>1<\/mn><\/msub>/);
});

test("markdown code blocks accept other names for a language", async () => {
  for (const tag of ["objectivec", "obj-c++", "vbnet", "arduino", "python-repl", "php-template", "golang", "patch", "hpp", "mk", "svg", "gemspec"]) {
    const code = '// "a"\n+added\n# "b"\n<a href="c">\nx: y\nDim a = 1\n';
    assert.ok((await highlight(code, tag))?.includes("syntax-"), tag);
  }
});

test("source files keep their characters in other encodings", () => {
  assert.equal(decodeText(Buffer.from("café")), "café");
  assert.equal(decodeText(Buffer.from("\ufeffcafé")), "café");
  assert.equal(decodeText(Buffer.from("caf\u00e9", "latin1")), "café");
  assert.equal(decodeText(Buffer.from("\ufeffcafé", "utf16le")), "café");
  assert.equal(decodeText(Buffer.from([1, 0, 2])), null);
});
