import path from "node:path";

export const MAX_CODE_BYTES = 5 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = {
  abap: "abap", ada: "ada", adb: "ada", ads: "ada", apex: "apex", applescript: "applescript", as: "actionscript-3",
  asm: "asm", astro: "astro", awk: "awk", bash: "bash", bal: "ballerina", bat: "bat", bib: "bibtex", bicep: "bicep",
  bzl: "python", c: "c", cc: "cpp", cjs: "javascript", cl: "common-lisp", clj: "clojure", cljc: "clojure",
  cljs: "clojure", cmake: "cmake", cmd: "bat", cob: "cobol", coffee: "coffee", conf: "ini", cpp: "cpp", cr: "crystal",
  cs: "csharp", css: "css", csv: "csv", cts: "typescript", cue: "cue", cxx: "cpp", cypher: "cypher", d: "d",
  dart: "dart", desktop: "desktop", diff: "diff", dockerfile: "docker", edn: "clojure", el: "emacs-lisp",
  elm: "elm", env: "dotenv", erb: "erb", erl: "erlang", ex: "elixir", exs: "elixir", f03: "fortran-free-form",
  f90: "fortran-free-form", f95: "fortran-free-form", fish: "fish", fnl: "fennel", frag: "glsl", fs: "fsharp",
  fsi: "fsharp", fsx: "fsharp", gd: "gdscript", gdshader: "gdshader", geojson: "json", gleam: "gleam", glsl: "glsl",
  go: "go", gql: "graphql", gradle: "groovy", graphql: "graphql", groovy: "groovy", h: "c", hack: "hack",
  haml: "haml", hbs: "handlebars", hcl: "hcl", hh: "cpp", hjson: "hjson", hlsl: "hlsl", hpp: "cpp", hrl: "erlang",
  hs: "haskell", http: "http", hx: "haxe", hxx: "cpp", hy: "hy", ini: "ini", ino: "cpp", java: "java",
  jinja: "jinja", jinja2: "jinja", jl: "julia", js: "javascript", json: "json", json5: "json5", jsonc: "jsonc",
  jsonl: "jsonl", jsonnet: "jsonnet", jsx: "jsx", just: "just", kdl: "kdl", kql: "kusto", kt: "kotlin",
  kts: "kotlin", lean: "lean", less: "less", liquid: "liquid", lisp: "common-lisp", ll: "llvm", lua: "lua",
  luau: "luau", m: "objective-c", mdc: "mdc", mdx: "mdx", mermaid: "mermaid", mjs: "javascript", mk: "make",
  ml: "ocaml", mli: "ocaml", mm: "objective-cpp", mmd: "mermaid", mojo: "mojo", mts: "typescript", ndjson: "jsonl",
  nim: "nim", nix: "nix", nu: "nushell", odin: "odin", pas: "pascal", patch: "diff", php: "php", pkl: "pkl",
  pl: "perl", plist: "xml", pm: "perl", po: "po", postcss: "postcss", prisma: "prisma", pro: "prolog",
  properties: "properties", proto: "proto", ps1: "powershell", psm1: "powershell", pug: "pug", purs: "purescript",
  py: "python", pyi: "python", pyw: "python", qml: "qml", r: "r", rake: "ruby", rb: "ruby", rkt: "racket",
  ron: "ron", rs: "rust", rst: "rst", sass: "sass", scala: "scala", scm: "scheme", scss: "scss", service: "systemd",
  sh: "bash", sol: "solidity", sparql: "sparql", sql: "sql", ss: "scheme", styl: "stylus", sv: "system-verilog",
  svelte: "svelte", swift: "swift", tcl: "tcl", templ: "templ", tex: "latex", tf: "terraform", tfvars: "terraform",
  toml: "toml", ts: "typescript", tsv: "tsv", tsx: "tsx", ttl: "turtle", twig: "twig", typ: "typst", v: "v",
  vala: "vala", vb: "vb", vert: "glsl", vhd: "vhdl", vhdl: "vhdl", vim: "viml", vue: "vue", vy: "vyper",
  wat: "wasm", webmanifest: "json", wgsl: "wgsl", wit: "wit", xml: "xml", xsd: "xml", xsl: "xsl", xslt: "xsl",
  yaml: "yaml", yml: "yaml", zig: "zig", zon: "zig", zsh: "zsh",
};

const NAMES: Record<string, string> = {
  ".babelrc": "json", ".bash_profile": "bash", ".bashrc": "bash", ".dockerignore": "ini", ".editorconfig": "ini",
  ".eslintrc": "jsonc", ".gitattributes": "ini", ".gitconfig": "ini", ".gitignore": "ini", ".gitmodules": "ini",
  ".npmrc": "ini", ".prettierrc": "json", ".profile": "bash", ".vimrc": "viml", ".zprofile": "zsh", ".zshenv": "zsh",
  ".zshrc": "zsh", brewfile: "ruby", "cargo.lock": "toml", "cmakelists.txt": "cmake", codeowners: "codeowners",
  containerfile: "docker", dockerfile: "docker", "flake.lock": "json", gemfile: "ruby", gnumakefile: "make",
  jenkinsfile: "groovy", justfile: "just", makefile: "make", "nginx.conf": "nginx", podfile: "ruby",
  "poetry.lock": "toml", rakefile: "ruby", "uv.lock": "toml", vagrantfile: "ruby",
};

const TAGS: Record<string, string> = {
  arduino: "cpp", atom: "xml", "c++": "cpp", gemspec: "ruby", golang: "go", gyp: "python", "h++": "cpp",
  ipython: "python", irb: "ruby", jsp: "java", mak: "make", mkd: "markdown", mkdown: "markdown", "obj-c": "objective-c",
  "obj-c++": "objective-cpp", objectivec: "objective-c", "objective-c++": "objective-cpp", "php-template": "php",
  pluto: "lua", podspec: "ruby", pycon: "python", "python-repl": "python", rss: "xml", svg: "xml", thor: "ruby",
  vbnet: "vb", wsf: "xml", xhtml: "xml", xjb: "xml",
};

export function taggedLanguage(tag: string): string | null {
  if (Object.hasOwn(TAGS, tag)) return TAGS[tag];
  return Object.hasOwn(EXTENSIONS, tag) ? EXTENSIONS[tag] : null;
}

export function codeLanguage(file: string): string | null {
  const name = path.basename(file).toLowerCase();
  if (Object.hasOwn(NAMES, name)) return NAMES[name];
  if (/^\.env(?:\.|$)/.test(name)) return "dotenv";
  if (/^(?:docker|container)file\./.test(name)) return "docker";
  const extension = path.extname(name).slice(1);
  return Object.hasOwn(EXTENSIONS, extension) ? EXTENSIONS[extension] : null;
}
