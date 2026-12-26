const { probeGraphics } = require("../dist/terminal/graphics.js");

const LATE_ANSWER_MS = 700;

async function main() {
  const started = Date.now();
  const graphics = await probeGraphics({ wrapper: process.argv[2] });
  const ms = Date.now() - started;

  let late = "";
  process.stdin.setRawMode(true);
  process.stdin.on("data", (chunk) => (late += chunk.toString("latin1")));
  process.stdin.resume();
  setTimeout(() => process.send({ graphics, ms, late }, () => process.exit(0)), LATE_ANSWER_MS);
}

main();
