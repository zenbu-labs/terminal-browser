import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function applicationDirs(home: string): string[] {
  const dataHome = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const dataDirs = (process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":").filter(Boolean);
  return [
    dataHome,
    path.join(dataHome, "flatpak", "exports", "share"),
    "/var/lib/flatpak/exports/share",
    "/var/lib/snapd/desktop",
    ...dataDirs,
  ].map((dir) => path.join(dir, "applications"));
}

export function findDesktopEntry(ids: string[], home = os.homedir()): string | null {
  for (const dir of applicationDirs(home)) {
    for (const id of ids) {
      const candidate = path.join(dir, id);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function desktopEntryIcon(text: string): string | null {
  let inEntry = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) inEntry = line === "[Desktop Entry]";
    else if (inEntry && line.startsWith("Icon=")) return line.slice("Icon=".length).trim() || null;
  }
  return null;
}

const ICON_SIZES = ["256x256", "128x128", "96x96", "64x64", "48x48", "512x512"];

export function resolveIcon(icon: string, home = os.homedir()): string | null {
  if (path.isAbsolute(icon)) return icon.endsWith(".png") && fs.existsSync(icon) ? icon : null;
  const dataHome = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const roots = [
    path.join(dataHome, "icons"),
    path.join(dataHome, "flatpak", "exports", "share", "icons"),
    "/var/lib/flatpak/exports/share/icons",
    "/usr/local/share/icons",
    "/usr/share/icons",
  ];
  for (const root of roots) {
    for (const size of ICON_SIZES) {
      const candidate = path.join(root, "hicolor", size, "apps", `${icon}.png`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  const pixmap = path.join("/usr/share/pixmaps", `${icon}.png`);
  return fs.existsSync(pixmap) ? pixmap : null;
}

export function desktopIcon(entry: string, home = os.homedir()): string | null {
  try {
    const icon = desktopEntryIcon(fs.readFileSync(entry, "utf8"));
    return icon ? resolveIcon(icon, home) : null;
  } catch {
    return null;
  }
}
