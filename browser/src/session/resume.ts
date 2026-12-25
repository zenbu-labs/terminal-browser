import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RESUME_DIR } from "shared";

export interface SavedTab {
  url: string;
  title: string;
  customTitle: string | null;
}

export interface SavedSession {
  tabs: SavedTab[];
  active: number;
  proxyPacUrl?: string;
}

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export const newResumeId = () => randomBytes(12).toString("base64url");

const file = (dir: string, id: string) => (ID.test(id) ? path.join(dir, `${id}.json`) : null);

function savedTab(value: unknown): SavedTab | null {
  const tab = value as Partial<SavedTab> | null;
  if (!tab || typeof tab.url !== "string" || !tab.url) return null;
  return {
    url: tab.url,
    title: typeof tab.title === "string" ? tab.title : "",
    customTitle: typeof tab.customTitle === "string" ? tab.customTitle : null,
  };
}

export function loadSession(id: string, dir = RESUME_DIR): SavedSession | null {
  const target = file(dir, id);
  if (!target) return null;
  let parsed: { tabs?: unknown; active?: unknown; proxyPacUrl?: unknown };
  try {
    parsed = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch {
    return null;
  }
  const tabs = Array.isArray(parsed.tabs) ? parsed.tabs.map(savedTab).filter((tab) => tab != null) : [];
  if (tabs.length === 0) return null;
  const active = Number.isInteger(parsed.active) ? Math.min(Math.max(parsed.active as number, 0), tabs.length - 1) : 0;
  const proxyPacUrl = typeof parsed.proxyPacUrl === "string" && parsed.proxyPacUrl ? parsed.proxyPacUrl : undefined;
  const now = new Date();
  try {
    fs.utimesSync(target, now, now);
  } catch {}
  return proxyPacUrl ? { tabs, active, proxyPacUrl } : { tabs, active };
}

export function saveSession(id: string, session: SavedSession, dir = RESUME_DIR): void {
  const target = file(dir, id);
  if (!target) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const partial = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(partial, JSON.stringify(session), { mode: 0o600 });
  fs.renameSync(partial, target);
}

export function removeSession(id: string, dir = RESUME_DIR): void {
  const target = file(dir, id);
  if (!target) return;
  try {
    fs.rmSync(target, { force: true });
  } catch {}
}

export function pruneSessions(dir = RESUME_DIR, now = Date.now()): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const target = path.join(dir, name);
    try {
      if (now - fs.statSync(target).mtimeMs > MAX_AGE_MS) fs.rmSync(target, { force: true });
    } catch {}
  }
}
