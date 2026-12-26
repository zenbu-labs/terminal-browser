import { spawn } from "node:child_process";
import path from "node:path";

let download: Promise<void> | undefined;

function run() {
  const script = path.resolve(__dirname, "../scripts/download-engine.mjs");
  const child = spawn(process.execPath, [script, `${process.platform}-${process.arch}`], { stdio: ["ignore", "ignore", "pipe"] });
  const kill = () => child.kill();
  process.once("exit", kill);
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (errors += chunk));
  return new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    // fixme: placeholder copy
    child.once("close", code => code === 0 ? resolve() : reject(new Error(errors.trim() || "Could not download the browser engine.")));
  }).finally(() => process.removeListener("exit", kill));
}

export function downloadEngine(): Promise<void> {
  return download ??= run().finally(() => { download = undefined; });
}
