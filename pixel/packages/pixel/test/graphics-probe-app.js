const { checkTerminal } = require("../dist/terminal/detect.js");
const { probeGraphics } = require("../dist/terminal/graphics.js");

const LATE_ANSWER_MS = 700;

async function main() {
  const started = Date.now();
  const terminal = { wrapper: process.argv[2] };
  const graphics = process.argv[3] === "check" ? (await checkTerminal(terminal, {})).graphics : await probeGraphics(terminal);
  const ms = Date.now() - started;

  let late = "";
  process.stdin.setRawMode(true);
  process.stdin.on("data", (chunk) => (late += chunk.toString("latin1")));
  process.stdin.resume();
  setTimeout(() => process.send({ graphics, ms, late }, () => process.exit(0)), LATE_ANSWER_MS);
}

main();
