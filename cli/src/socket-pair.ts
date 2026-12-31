import path from "node:path";

const MODULE = path.resolve(__dirname, "..", "..", "native", "dist", "terminal-browser.node");

export function socketPair(): [number, number] {
  return (require(MODULE) as { socketPair(): [number, number] }).socketPair();
}
