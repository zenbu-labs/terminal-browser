import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const pixelDir = path.resolve(import.meta.dirname, "..", "..", "..");
const sources = path.join(pixelDir, "languages");
const outDir = path.join(pixelDir, "packages", "languages", `${process.platform}-${process.arch}`);
const cacheDir = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "pixel", "crates");
const languages = JSON.parse(fs.readFileSync(path.join(sources, "languages.json"), "utf8"));
const darwin = process.platform === "darwin";
const extension = darwin ? "dylib" : "so";

const CAPTURES = {
  boolean: "constant",
  character: "string",
  conditional: "keyword",
  field: "property",
  import: "keyword",
  include: "keyword",
  label: "constant",
  method: "function",
  module: "type",
  parameter: "variable",
  preproc: "keyword",
  repeat: "keyword",
  variant: "constant",
  "text.emphasis": "type",
  "text.literal": "string",
  "text.reference": "function",
  "text.strong": "type",
  "text.title": "keyword",
  "text.uri": "property",
  "variable.member": "property",
};

async function download({ name, version, sha256 }, work) {
  const file = `${name}-${version}.crate`;
  const cached = path.join(cacheDir, file);
  const matches = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex") === sha256;
  if (!fs.existsSync(cached) || !matches(fs.readFileSync(cached))) {
    const url = `https://static.crates.io/crates/${name}/${file}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    // fixme: placeholder copy
    if (!matches(bytes)) throw new Error(`${file} does not match the checksum in languages.json`);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cached, bytes);
  }
  await run("tar", ["-xzf", cached, "-C", work]);
  return path.join(work, `${name}-${version}`);
}

async function checkout({ name, url, commit }, work) {
  const dir = path.join(work, name);
  const git = (...args) => run("git", ["-C", dir, ...args]);
  fs.mkdirSync(dir);
  await git("init", "-q");
  await git("fetch", "-q", "--depth", "1", url, commit);
  await git("checkout", "-q", "FETCH_HEAD");
  return dir;
}

function query(unpacked, files) {
  return files
    .map((file) => fs.readFileSync(file.startsWith("+") ? path.join(sources, "queries", file.slice(1)) : path.join(unpacked, file), "utf8"))
    .join("\n")
    .replace(/^\s*;.*\n/gm, "")
    .replace(/ @spell\b/g, "")
    .replace(/#lua-match\?/g, "#match?")
    .replace(/(?<!")@([a-z]+(?:\.[a-z_]+)*)/g, (whole, name) => {
      if (/^(injection|local)\./.test(name)) return whole;
      if (name.endsWith(".escape")) return "@escape";
      const key = Object.keys(CAPTURES).find((from) => name === from || name.startsWith(`${from}.`));
      return `@${key ? CAPTURES[key] : name.split(".")[0]}`;
    });
}

async function compile(source, output) {
  const files = ["parser.c", "scanner.c"].map((file) => path.join(source, file)).filter((file) => fs.existsSync(file));
  const target = darwin ? ["-dynamiclib", "-mmacosx-version-min=11.0", `-Wl,-install_name,@rpath/${path.basename(output)}`] : ["-shared"];
  await run("cc", ["-O2", "-std=c11", "-fPIC", "-fvisibility=hidden", "-w", ...target, "-I", source, ...files, "-o", output]);
  await run("strip", darwin ? ["-x", output] : ["--strip-unneeded", output]);
}

async function build(name, { crate, git, grammars }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-language-"));
  try {
    const source = crate ?? git;
    const unpacked = crate ? await download(crate, work) : await checkout(git, work);
    const dir = path.join(outDir, name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const grammar of grammars) await compile(path.join(unpacked, grammar.source), path.join(dir, `${grammar.name}.${extension}`));
    const manifest = grammars.map((grammar) => ({
      name: grammar.name,
      aliases: grammar.aliases,
      symbol: grammar.symbol,
      library: `${grammar.name}.${extension}`,
      highlights: query(unpacked, grammar.highlights),
      injections: query(unpacked, grammar.injections),
      locals: query(unpacked, grammar.locals),
    }));
    fs.writeFileSync(path.join(dir, "language.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const licenses = fs.readdirSync(unpacked).filter((file) => /^(licen[cs]e|notice|copying)/i.test(file));
    for (const file of licenses) fs.copyFileSync(path.join(unpacked, file), path.join(dir, file));
    if (!licenses.length) fs.copyFileSync(path.join(sources, "licenses", `${source.name}.txt`), path.join(dir, "LICENSE"));
    return name;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

const queue = Object.entries(languages);
await Promise.all(
  Array.from({ length: Math.min(4, os.availableParallelism()) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) process.stdout.write(`built ${await build(...next)}\n`);
  }),
);
