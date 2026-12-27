import { spawn } from "node:child_process";
import path from "node:path";
import { checkMachineWebViewSupport } from "@zenbu-labs/pixel/browser";
import type { WebViewSupport } from "@zenbu-labs/pixel/browser";

export type Engine = { state: "absent" | "installing" | "ready" } | { state: "failed"; message: string };

const SCRIPT = path.join(path.dirname(require.resolve("@zenbu-labs/pixel/package.json")), "scripts/download-engine.mjs");

function fromSupport(support: WebViewSupport): Engine {
  if (support.available) return { state: "ready" };
  if (!support.needsAppArmor) return { state: "failed", message: support.message };
  const setup = `require(${JSON.stringify(require.resolve("@zenbu-labs/pixel/browser"))}).installAppArmorProfile()`;
  // fixme: placeholder copy
  return { state: "failed", message: `${support.message}\nRun this command in another terminal, then try again:\n\n"${process.execPath}" -e '${setup}'` };
}

export function currentEngine(): Engine {
  const support = checkMachineWebViewSupport();
  return !support.available && support.reason === "missing" ? { state: "absent" } : fromSupport(support);
}

export function installEngine(): Promise<Engine> {
  const child = spawn(process.execPath, [SCRIPT, `${process.platform}-${process.arch}`], { stdio: ["ignore", "ignore", "pipe"] });
  const kill = () => child.kill();
  process.once("exit", kill);
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (errors += chunk));
  return new Promise<Engine>((resolve) => {
    child.once("error", (error) => resolve({ state: "failed", message: error.message }));
    child.once("close", (code) => {
      // fixme: placeholder copy
      resolve(code === 0 ? fromSupport(checkMachineWebViewSupport()) : { state: "failed", message: errors.trim() || "Could not install the add-on." });
    });
  }).finally(() => process.removeListener("exit", kill));
}
