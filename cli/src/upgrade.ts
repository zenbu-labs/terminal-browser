import { spawn } from "node:child_process";
import readline from "node:readline";

import { fetchLatestRelease, installedByHomebrew, installedChannel, installedVersion, launcherPath, nextVersion } from "shared";

import { instances } from "./registry";
import type { InstanceRecord } from "./registry";

export { installedVersion };

function describeInstance(record: InstanceRecord): string {
  const page = record.title && record.title !== record.url ? `${record.title}  ${record.url}` : record.url;
  return `  ${record.key}  ${page}`;
}

async function confirmReload(version: string, open: InstanceRecord[]): Promise<boolean> {
  // fixme: placeholder copy
  process.stdout.write(`these open browsers still run ${version}:\n`);
  process.stdout.write(`${open.map(describeInstance).join("\n")}\n`);
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => {
    // fixme: placeholder copy
    ask.question("reload them now? their tabs will reopen [Y/n] ", resolve);
    ask.on("close", () => resolve("n"));
  });
  ask.close();
  return /^(y|yes|)$/i.test(answer.trim());
}

function run(command: string, args: string[]): Promise<number> {
  const child = spawn(command, args, { stdio: "inherit" });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function offerReload(openVersion: () => Promise<string | null>): Promise<number> {
  const launcher = launcherPath();
  const running = await openVersion();
  if (!launcher || !running || running === nextVersion()) return 0;
  const open = await instances();
  if (open.length === 0) return 0;
  if (process.stdin.isTTY && process.stdout.isTTY && (await confirmReload(running, open))) return run(launcher, ["reload"]);
  // fixme: placeholder copy
  process.stdout.write(`open browsers keep running ${running} until you run terminal-browser reload\n`);
  return 0;
}

export async function upgradeCommand(openVersion: () => Promise<string | null>): Promise<number> {
  const current = installedVersion();
  if (!current) {
    throw new Error("Could not perform upgrade: please file an issue https://github.com/zenbu-labs/terminal-browser/issues");
  }
  const latest = await fetchLatestRelease(installedChannel());
  if (latest.version === current) {
    process.stdout.write(`already up to date (${current})\n`);
    return offerReload(openVersion);
  }
  if (installedByHomebrew()) {
    process.stdout.write(`${latest.version} is available. This install is managed by Homebrew, run:\n`);
    process.stdout.write("  brew upgrade --cask terminal-browser\n");
    return 0;
  }
  const code = await run("bash", ["-c", 'set -o pipefail; curl -fsSL "$1" | bash', "bash", latest.install]);
  return code === 0 ? offerReload(openVersion) : code;
}
