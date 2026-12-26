import fs from "node:fs";
import path from "node:path";

function appDir(entry: string): string {
  for (let dir = path.dirname(entry); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    if (path.dirname(dir) === dir) return path.dirname(entry);
  }
}

interface Settings {
  sandbox?: boolean;
  webview?: "required" | "optional";
}

export function appSettings(entry: string) {
  const dir = appDir(path.resolve(entry));
  let manifest: { name?: string; pixel?: Settings } = {};
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  } catch {}
  const name = manifest.name?.replace(/^@/, "").replace(/[^a-zA-Z0-9_.-]/g, "-") || path.basename(dir);
  return { dir, name, settings: manifest.pixel ?? {} };
}
