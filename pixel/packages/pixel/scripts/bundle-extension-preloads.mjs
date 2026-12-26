import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, "dist");

await Promise.all(
  [
    ["preload.ts", "extension-preload.js"],
    ["webstore-preload.ts", "chrome-web-store-preload.js"],
  ].map(([entry, output]) =>
    build({
      entryPoints: [path.join(root, "src/extensions/engine", entry)],
      outfile: path.join(outDir, output),
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["electron"],
      logLevel: "warning",
    }),
  ),
);
