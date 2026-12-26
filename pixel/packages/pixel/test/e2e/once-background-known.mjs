import { spawnSync } from "node:child_process";

const [, , program, ...args] = process.argv;

process.stdin.setRawMode(true);
const ask = () => process.stdout.write("\x1b]11;?\x1b\\");
const asking = setInterval(ask, 50);
ask();

let replies = "";
process.stdin.on("data", (chunk) => {
  replies += chunk;
  if (!/\x1b\]11;rgb:[^\x07\x1b]*(\x07|\x1b\\)/.test(replies)) return;
  clearInterval(asking);
  setTimeout(() => {
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.exitCode = spawnSync(program, args, { stdio: "inherit" }).status ?? 1;
  }, 100);
});
