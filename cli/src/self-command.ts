import path from "node:path";

export function selfCommand(): string[] {
  const root = process.env.TERMINAL_BROWSER_DIST_ROOT;
  return root ? [path.join(root, "bin", "terminal-browser")] : [process.execPath, path.resolve(__dirname, "main.js")];
}
