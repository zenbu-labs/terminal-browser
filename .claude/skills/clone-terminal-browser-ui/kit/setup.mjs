import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";

export default function setup({ dir }) {
  const repo = path.resolve(import.meta.dirname, "../../../..");
  const source = fs.readFileSync(path.join(repo, "browser/src/ui/icons.tsx"), "utf8");
  const start = source.indexOf("export function arcPath"), end = source.indexOf("export type IconName");
  // fixme: placeholder copy
  if (start < 0 || end < 0) throw new Error("browser/src/ui/icons.tsx no longer has arcPath and ICONS where kit/setup.mjs looks for them.");
  const code = stripTypeScriptTypes(source.slice(start, end)).replaceAll("export ", "");
  fs.writeFileSync(path.join(dir, "icons.js"), `window.TB_ICONS = (() => {\n${code}\nreturn ICONS;\n})();\n`);
  fs.mkdirSync(path.join(dir, "fonts"), { recursive: true });
  fs.copyFileSync(path.join(repo, "pixel/engine/assets/fonts/JetBrainsMono-Regular.ttf"), path.join(dir, "fonts/Regular.ttf"));
}
