import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DOC_SCHEME } from "../url";

export interface RecentEntry {
  url: string;
  title: string;
  favicon: string | null;
  visits: number;
  lastVisit: number;
}

export interface RecentMatch {
  url: string;
  favicon: string | null;
  confident: boolean;
}

export const DEFAULT_RECENT_LIMIT = 5000;
const REMEMBERED = new Set(["http:", "https:", "file:", `${DOC_SCHEME}:`]);
const MAX_SHOWN = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const SAVE_DELAY_MS = 1000;

const SITE = 4;
const SUBDOMAIN = 2;
const WORDS = 1;
const MIN_LOOSE_FRECENCY = 0.8;

export function recentKey(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!REMEMBERED.has(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;
  if (!/^#!?\//.test(parsed.hash)) parsed.hash = "";
  return parsed.toString();
}

function localPath(url: URL): string | null {
  if (url.protocol !== "file:" && url.protocol !== `${DOC_SCHEME}:`) return null;
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return url.pathname;
  }
}

function homeRelative(file: string): string {
  const home = os.homedir();
  return file === home || file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
}

function addressOf(url: URL): { host: string; rest: string } {
  const host = url.host.toLowerCase().replace(/^www\./, "");
  const pathname = url.pathname === "/" && !url.hash ? "" : url.pathname;
  return { host, rest: `${pathname}${url.search}${url.hash}`.toLowerCase() };
}

function typedAddress(query: string): string {
  const url = URL.canParse(query.trim()) ? new URL(query.trim()) : null;
  const file = url && localPath(url);
  if (file) return `${file}${url.search}${url.hash}`.toLowerCase();
  return query
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/^([^/\s]+)\/$/, "$1");
}

function recency(lastVisit: number, now: number): number {
  const age = now - lastVisit;
  if (age < DAY_MS) return 1;
  if (age < 7 * DAY_MS) return 0.8;
  if (age < 30 * DAY_MS) return 0.5;
  if (age < 90 * DAY_MS) return 0.3;
  return 0.15;
}

export function frecency(entry: RecentEntry, now: number): number {
  return (1 + Math.log(Math.max(1, entry.visits))) * recency(entry.lastVisit, now);
}

function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function matchesWords(query: string, entry: RecentEntry, rest: string): boolean {
  const tokens = words(query);
  if (tokens.length === 0) return false;
  const haystack = [...words(entry.title), ...words(rest)];
  return tokens.every((token) => haystack.some((word) => word.startsWith(token)));
}

function matchesSubdomain(typed: string, host: string): boolean {
  const labels = host.split(".");
  for (let i = 1; i < labels.length - 1; i++) {
    if (labels.slice(i).join(".").startsWith(typed)) return true;
  }
  return false;
}

interface Scored {
  url: string;
  favicon: string | null;
  score: number;
  confident: boolean;
}

export function rankRecent(entries: Iterable<RecentEntry>, query: string, now = Date.now()): RecentMatch[] {
  const typed = typedAddress(query);
  if (!typed) return [];
  const typingPath = typed.includes("/");
  const pasted = /^[a-z][a-z0-9+.-]*:\/\//i.test(query.trim()) ? recentKey(query.trim()) ?? "" : null;
  const takes = (url: string) => pasted === null || url === pasted;
  const typingWords = pasted === null && /\s/.test(typed);
  const scored = new Map<string, Scored>();
  const sites = new Map<string, Scored>();
  const offer = (candidate: Scored) => {
    const existing = scored.get(candidate.url);
    if (!existing || existing.score < candidate.score) scored.set(candidate.url, candidate);
  };

  for (const entry of entries) {
    let url: URL;
    try {
      url = new URL(entry.url);
    } catch {
      continue;
    }
    const weight = frecency(entry, now);
    const file = localPath(url);
    if (file) {
      const shown = homeRelative(file).toLowerCase();
      const suffix = `${url.search}${url.hash}`.toLowerCase();
      const named =
        `${shown}${suffix}`.startsWith(typed) || `${file.toLowerCase()}${suffix}`.startsWith(typed) || path.basename(shown).startsWith(typed);
      if (!typingWords && named) {
        offer({ url: entry.url, favicon: entry.favicon, score: SITE * weight, confident: takes(entry.url) });
      } else if (weight >= MIN_LOOSE_FRECENCY && typed.length >= 3 && matchesWords(typed, entry, shown)) {
        offer({ url: entry.url, favicon: entry.favicon, score: WORDS * weight, confident: false });
      }
      continue;
    }
    const { host, rest } = addressOf(url);
    const address = `${host}${rest}`;

    if (!typingWords && address.startsWith(typed)) {
      offer({ url: entry.url, favicon: entry.favicon, score: SITE * weight, confident: takes(entry.url) });
      if (!typingPath && host.startsWith(typed)) {
        const root = `${url.protocol}//${url.host}/`;
        const site = sites.get(root);
        if (site) {
          site.score += SITE * weight;
          if (!site.favicon) site.favicon = entry.favicon;
        } else {
          sites.set(root, { url: root, favicon: entry.favicon, score: SITE * weight, confident: takes(root) });
        }
      }
      continue;
    }
    if (weight < MIN_LOOSE_FRECENCY || typed.length < 2) continue;
    if (!typingWords && !typingPath && matchesSubdomain(typed, host)) {
      offer({ url: entry.url, favicon: entry.favicon, score: SUBDOMAIN * weight, confident: false });
      continue;
    }
    if (typed.length >= 3 && matchesWords(typed, entry, rest)) {
      offer({ url: entry.url, favicon: entry.favicon, score: WORDS * weight, confident: false });
    }
  }

  for (const site of sites.values()) {
    const existing = scored.get(site.url);
    scored.set(site.url, existing ? { ...site, favicon: existing.favicon ?? site.favicon } : site);
  }

  return [...scored.values()]
    .sort((a, b) => b.score - a.score || a.url.length - b.url.length)
    .slice(0, MAX_SHOWN)
    .map(({ url, favicon, confident }, i) => ({ url, favicon, confident: i === 0 && confident }));
}

const HISTORY_WORDS = ["tab history", "history", "recent", "recents", "recently visited", "visited"];

export function historyMatch(query: string): "exact" | "partial" | null {
  const typed = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (typed.length < 3) return null;
  if (HISTORY_WORDS.includes(typed)) return "exact";
  return HISTORY_WORDS.some((word) => word.startsWith(typed) || word.split(" ").some((part) => part.startsWith(typed)))
    ? "partial"
    : null;
}

export class RecentUrls {
  enabled = true;
  private entries = new Map<string, RecentEntry>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly file: string | null,
    private limit = DEFAULT_RECENT_LIMIT,
  ) {
    if (file) this.load(file);
  }

  setLimit(limit: number) {
    this.limit = limit;
    if (this.evict()) this.scheduleSave();
  }

  private evict(): boolean {
    let evicted = false;
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
      evicted = true;
    }
    return evicted;
  }

  newestFirst(): RecentEntry[] {
    return [...this.entries.values()].reverse();
  }


  get size(): number {
    return this.entries.size;
  }

  all(): IterableIterator<RecentEntry> {
    return this.entries.values();
  }

  visit(url: string, now = Date.now()) {
    const key = recentKey(url);
    if (!key) return;
    const existing = this.entries.get(key);
    this.entries.delete(key);
    this.entries.set(key, {
      url: key,
      title: existing?.title ?? "",
      favicon: existing?.favicon ?? null,
      visits: (existing?.visits ?? 0) + 1,
      lastVisit: now,
    });
    this.evict();
    this.scheduleSave();
  }

  describe(url: string, title: string, favicon: string | null) {
    const key = recentKey(url);
    const entry = key ? this.entries.get(key) : undefined;
    if (!entry) return;
    const nextFavicon = favicon ?? entry.favicon;
    if (entry.title === title && entry.favicon === nextFavicon) return;
    entry.title = title;
    entry.favicon = nextFavicon;
    this.scheduleSave();
  }

  match(query: string, now = Date.now()): RecentMatch[] {
    return rankRecent(this.entries.values(), query, now).map((match) => ({
      ...match,
      favicon: match.favicon && fs.existsSync(match.favicon) ? match.favicon : null,
    }));
  }

  clear() {
    this.entries.clear();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.file) fs.rmSync(this.file, { force: true });
  }

  forgetSince(since: number) {
    for (const [key, entry] of this.entries) if (entry.lastVisit >= since) this.entries.delete(key);
    this.scheduleSave();
  }

  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const partial = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(partial, JSON.stringify([...this.entries.values()]), { mode: 0o600 });
    fs.renameSync(partial, this.file);
  }

  private scheduleSave() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      try {
        this.flush();
      } catch {}
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  private load(file: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return;
    }
    if (!Array.isArray(parsed)) return;
    const valid = parsed.filter(
      (entry): entry is RecentEntry =>
        entry &&
        typeof entry.url === "string" &&
        typeof entry.title === "string" &&
        (entry.favicon === null || typeof entry.favicon === "string") &&
        Number.isFinite(entry.visits) &&
        Number.isFinite(entry.lastVisit),
    );
    valid.sort((a, b) => a.lastVisit - b.lastVisit);
    for (const entry of valid) this.entries.set(entry.url, entry);
  }
}

const stores = new Map<string, RecentUrls>();

export function recentUrlsAt(dir: string | null): RecentUrls {
  if (!dir) return new RecentUrls(null);
  const file = path.join(dir, "recent-urls.json");
  let store = stores.get(file);
  if (!store) {
    store = new RecentUrls(file);
    stores.set(file, store);
  }
  return store;
}
