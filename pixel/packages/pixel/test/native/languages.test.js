const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const platform = `${process.platform}-${process.arch}`;
const packages = path.resolve(__dirname, "../../..");
const engine = require(path.join(packages, "native", platform, "pixel.node"));
const dir = path.join(packages, "languages", platform);
const captures = engine.highlightCaptures();

function colors(source, language) {
  const bytes = Buffer.from(source);
  return engine.highlight(source, language).map((span) => [bytes.subarray(span.start, span.end).toString(), captures[span.capture]]);
}

function expectColors(language, source, expected) {
  const found = colors(source, language);
  for (const [text, capture] of Object.entries(expected)) {
    assert.ok(found.some((span) => span[0] === text && span[1] === capture), `${language}: expected ${JSON.stringify(text)} to be ${capture}, got ${JSON.stringify(found)}`);
  }
}

const SAMPLES = {
  blood: ['// note\nfn greet(name: str) -> i32 {\n  let id = "n-${name}"\n  let r = http.Client.get(name)\n  return 42\n}\n', { "// note": "comment", fn: "keyword", greet: "function", let: "keyword", get: "function", return: "keyword", 42: "number" }],
  swift: ['// note\nconvenience init(_ app: App) {\n  guard let window else { return }\n  let s = "text"\n  let n = 42\n}\nfunc greet() -> String { false }\n', { "// note": "comment", guard: "keyword", let: "keyword", App: "type", func: "keyword", greet: "function", 42: "number", false: "constant" }],
  go: ['// note\npackage main\nfunc greet() string { return fmt.Sprint("text", 42) }\n', { "// note": "comment", func: "keyword", greet: "function", string: "type", Sprint: "function", '"text"': "string", 42: "number" }],
  java: ['// note\nclass A { String s = "text"; int n = 42; void greet() { return; } }\n', { "// note": "comment", class: "keyword", String: "type", '"text"': "string", 42: "number", greet: "function" }],
  c: ['// note\nint greet(void) { return 42; }\nchar *s = "text";\n', { "// note": "comment", return: "keyword", int: "type", greet: "function", 42: "number", '"text"': "string" }],
  cpp: ['// note\nclass A { public: int x = 42; };\nint greet() { return 1; }\nauto s = "text";\n', { "// note": "comment", class: "keyword", public: "keyword", int: "type", greet: "function", 42: "number", '"text"': "string" }],
  csharp: ['// note\nclass A { int n = 42; string Greet() { return "text"; } }\n', { "// note": "comment", class: "keyword", int: "type", 42: "number", Greet: "function", return: "keyword" }],
  ruby: ['# note\ndef greet\n  x = 42\n  return "text"\nend\n', { "# note": "comment", def: "keyword", greet: "function", 42: "number", '"text"': "string" }],
  php: ['// note\nfunction greet() { return 42; }\n', { "// note": "comment", function: "keyword", greet: "function", return: "keyword", 42: "number" }],
  css: ["/* note */\n.a { color: red; width: 42px; }\n@media print { a { color: #fff; } }\n", { "/* note */": "comment", color: "property", 42: "number", "@media": "keyword" }],
  html: ['<!-- note -->\n<div class="text">hi</div>\n', { "<!-- note -->": "comment", div: "tag", class: "attribute" }],
  yaml: ['# note\nname: "text"\nn: 42\non: true\n', { "# note": "comment", name: "property", '"text"': "string", 42: "number", true: "constant" }],
  toml: ['# note\n[table]\nname = "text"\nn = 42\non = true\n', { "# note": "comment", '"text"': "string", 42: "number", true: "constant" }],
  markdown: ["# Title\n\n- item with `code` and [link](https://a.b)\n", { "#": "punctuation", "https://a.b": "property" }],
  zig: ['// note\nconst MAX = 7;\nconst count = 42;\nfn greet() void { return; }\n', { "// note": "comment", const: "keyword", fn: "keyword", greet: "function", void: "type", 42: "number", MAX: "constant", count: "variable" }],
  lua: ['-- note\nlocal function greet() return "text" end\nlocal n = 42\nif true then end\n', { "-- note": "comment", local: "keyword", greet: "function", '"text"': "string", 42: "number", if: "keyword", true: "constant" }],
  dockerfile: ['# note\nFROM node:26\nRUN echo "text"\n', { "# note\n": "comment", FROM: "keyword", RUN: "keyword", echo: "function", '"text"': "string" }],
};

test("a language is plain until it is loaded", () => {
  for (const [language, [source]] of Object.entries(SAMPLES)) assert.deepEqual(colors(source, language), [], language);
});

test("every published language has a sample", () => {
  const published = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(published.sort(), Object.keys(SAMPLES).sort());
});

test("only the loaded language gets colors", () => {
  engine.loadLanguages([path.join(dir, "go")]);
  expectColors("go", ...SAMPLES.go);
  assert.deepEqual(colors(SAMPLES.swift[0], "swift"), []);
});

for (const [language, [source, expected]] of Object.entries(SAMPLES)) {
  test(`${language} gets colors`, () => {
    engine.loadLanguages([path.join(dir, language)]);
    expectColors(language, source, expected);
  });
}

test("aliases and case find the same language", () => {
  for (const [alias, language] of [["golang", "go"], ["c++", "cpp"], ["hpp", "cpp"], ["h", "c"], ["cs", "csharp"], ["rb", "ruby"], ["yml", "yaml"], ["md", "markdown"], ["htm", "html"], ["Swift", "swift"]]) {
    assert.deepEqual(colors(SAMPLES[language][0], alias), colors(SAMPLES[language][0], language), alias);
  }
});

test("a language inside another one gets its own colors", () => {
  expectColors("html", "<style>.a { color: red; }</style><script>const n = 1;</script>", { color: "property", const: "keyword" });
  expectColors("markdown", "Text\n\n```swift\nguard let a else { return }\n```\n", { guard: "keyword" });
});

test("php gets colors with and without the opening tag", () => {
  expectColors("php", "<?php\nfunction greet() { return 1; }\n", { function: "keyword", greet: "function" });
  expectColors("php", "    public function greet(): int\n    {\n        return 1;\n    }\n", { function: "keyword", return: "keyword" });
});

test("built in languages still get colors", () => {
  expectColors("ts", "const n: number = 42;", { const: "keyword", number: "type", 42: "number" });
  expectColors("tsx", "const a = <div>hi</div>;", { const: "keyword" });
  expectColors("sh", "echo $HOME", { echo: "function" });
});

test("a missing language throws and says which one, a broken one stays plain", () => {
  assert.throws(() => engine.loadLanguages([path.join(dir, "cobol")]), /cobol/);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-language-test-"));
  try {
    const manifest = { name: "old", aliases: [], symbol: "tree_sitter_old", library: "old.so", highlights: "", injections: "", locals: "" };
    fs.writeFileSync(path.join(work, "language.json"), JSON.stringify([manifest]));
    assert.throws(() => engine.loadLanguages([work]), /old\.so/);
    fs.writeFileSync(path.join(work, "old.c"), "static const unsigned language[256] = { 5 };\nconst void *tree_sitter_old(void) { return language; }\n");
    execFileSync("cc", ["-shared", "-fPIC", path.join(work, "old.c"), "-o", path.join(work, "old.so")]);
    fs.writeFileSync(path.join(work, "language.json"), JSON.stringify([manifest, { ...manifest, name: "other", symbol: "tree_sitter_other" }]));
    engine.loadLanguages([work]);
    assert.deepEqual(colors("anything", "old"), []);
    assert.deepEqual(colors("anything", "other"), []);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("every language ships its license", () => {
  for (const language of Object.keys(SAMPLES)) assert.ok(fs.readdirSync(path.join(dir, language)).some((file) => file.startsWith("LICENSE")), language);
  assert.ok(fs.existsSync(path.join(dir, "dockerfile", "LICENSE-MIT-CamdenCheek")));
});
