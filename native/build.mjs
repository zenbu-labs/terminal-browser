import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

if (process.platform !== "darwin" && process.platform !== "linux") process.exit(0);

const release = process.argv.includes("--release");
const crateDir = import.meta.dirname;
const targetDir = process.env.CARGO_TARGET_DIR ?? path.join(crateDir, "target");

execFileSync("cargo", ["build", ...(release ? ["--release"] : [])], { cwd: crateDir, stdio: "inherit" });

const out = path.join(crateDir, "dist", "terminal-browser.node");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });
const library = process.platform === "darwin" ? "libterminal_browser_native.dylib" : "libterminal_browser_native.so";
fs.copyFileSync(path.join(targetDir, release ? "release" : "debug", library), out);
// Apple's strip pads the LINKEDIT string table the way macOS 27.2's dyld requires; rustc's does not.
if (release) execFileSync(process.platform === "darwin" ? "/usr/bin/strip" : "strip", ["-x", out], { stdio: "inherit" });
