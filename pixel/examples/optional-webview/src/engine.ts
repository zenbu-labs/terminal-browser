import { spawn } from "node:child_process";
import path from "node:path";
import { checkMachineWebViewSupport } from "@zenbu-labs/pixel/browser";

export type Engine = { state: "absent" | "installing" | "ready" } | { state: "failed"; message: string };

const SCRIPT = path.join(path.dirname(require.resolve("@zenbu-labs/pixel/package.json")), "scripts/download-engine.mjs");

export function currentEngine(): Engine {
  const support = checkMachineWebViewSupport();
  if (support.available) return { state: "ready" };
  if (support.reason === "missing") return { state: "absent" };
  return { state: "failed", message: support.message };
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
      resolve(code === 0 ? currentEngine() : { state: "failed", message: errors.trim() || "Could not install the add-on." });
    });
  }).finally(() => process.removeListener("exit", kill));
}
