import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type SourceKind = "chromium" | "firefox" | "safari";

export interface KeychainItem {
  service: string;
  account: string;
}

export interface BrowserInfo {
  id: string;
  name: string;
  kind: SourceKind;
  dataRoot: string;
  apps: string[];
  keychain: KeychainItem[];
}

export interface ImportProfile {
  id: string;
  name: string;
  cookies: string;
}

export interface ImportSource {
  browser: BrowserInfo;
  profiles: ImportProfile[];
}

const SUPPORT = path.join("Library", "Application Support");
const SAFARI_CONTAINER = path.join("Library", "Containers", "com.apple.Safari", "Data", "Library");

function chromium(id: string, name: string, dataRoot: string, apps: string[], keychain: [string, string][]): BrowserInfo {
  return {
    id,
    name,
    kind: "chromium",
    dataRoot: path.join(SUPPORT, dataRoot),
    apps,
    keychain: keychain.map(([service, account]) => ({ service, account })),
  };
}

const GOOGLE_KEY: [string, string] = ["Chrome Safe Storage", "Chrome"];
const EDGE_KEY: [string, string] = ["Microsoft Edge Safe Storage", "Microsoft Edge"];

export const BROWSERS: BrowserInfo[] = [
  chromium("chrome", "Google Chrome", "Google/Chrome", ["Google Chrome.app"], [GOOGLE_KEY]),
  chromium("chrome-beta", "Google Chrome Beta", "Google/Chrome Beta", ["Google Chrome Beta.app"], [GOOGLE_KEY]),
  chromium("chrome-canary", "Google Chrome Canary", "Google/Chrome Canary", ["Google Chrome Canary.app"], [GOOGLE_KEY]),
  chromium("arc", "Arc", "Arc/User Data", ["Arc.app"], [["Arc Safe Storage", "Arc"]]),
  chromium("dia", "Dia", "Dia/User Data", ["Dia.app"], [["Dia Safe Storage", "Dia"]]),
  chromium("comet", "Comet", "Comet", ["Comet.app"], [["Comet Safe Storage", "Comet"]]),
  chromium("helium", "Helium", "net.imput.helium", ["Helium.app"], [
    ["Helium Storage Key", "Helium"],
    ["Helium Safe Storage", "Helium"],
  ]),
  chromium("brave", "Brave", "BraveSoftware/Brave-Browser", ["Brave Browser.app"], [["Brave Safe Storage", "Brave"]]),
  chromium("edge", "Microsoft Edge", "Microsoft Edge", ["Microsoft Edge.app"], [EDGE_KEY]),
  chromium("edge-beta", "Microsoft Edge Beta", "Microsoft Edge Beta", ["Microsoft Edge Beta.app"], [EDGE_KEY]),
  chromium("edge-dev", "Microsoft Edge Dev", "Microsoft Edge Dev", ["Microsoft Edge Dev.app"], [EDGE_KEY]),
  chromium("edge-canary", "Microsoft Edge Canary", "Microsoft Edge Canary", ["Microsoft Edge Canary.app"], [EDGE_KEY]),
  chromium("vivaldi", "Vivaldi", "Vivaldi", ["Vivaldi.app"], [["Vivaldi Safe Storage", "Vivaldi"]]),
  chromium("opera", "Opera", "com.operasoftware.Opera", ["Opera.app"], [["Opera Safe Storage", "Opera"]]),
  chromium("opera-gx", "Opera GX", "com.operasoftware.OperaGX", ["Opera GX.app"], [["Opera Safe Storage", "Opera"]]),
  chromium("chromium", "Chromium", "Chromium", ["Chromium.app"], [["Chromium Safe Storage", "Chromium"]]),
  {
    id: "firefox",
    name: "Firefox",
    kind: "firefox",
    dataRoot: path.join(SUPPORT, "Firefox"),
    apps: ["Firefox.app", "Firefox Developer Edition.app", "Firefox Nightly.app"],
    keychain: [],
  },
  { id: "zen", name: "Zen", kind: "firefox", dataRoot: path.join(SUPPORT, "zen"), apps: ["Zen.app", "Zen Browser.app"], keychain: [] },
  { id: "safari", name: "Safari", kind: "safari", dataRoot: SAFARI_CONTAINER, apps: ["Safari.app"], keychain: [] },
];

export function findSources(home = os.homedir()): ImportSource[] {
  if (process.platform !== "darwin") return [];
  return BROWSERS.flatMap((browser) => {
    if (!appPath(browser, home)) return [];
    const root = path.join(home, browser.dataRoot);
    const profiles = browser.kind === "chromium"
      ? chromiumProfiles(root)
      : browser.kind === "firefox"
        ? firefoxProfiles(root)
        : safariProfiles(root);
    return profiles.length > 0 ? [{ browser, profiles }] : [];
  });
}

export function appPath(browser: BrowserInfo, home = os.homedir()): string | null {
  for (const dir of ["/Applications", path.join(home, "Applications"), "/System/Cryptexes/App/System/Applications"]) {
    for (const name of browser.apps) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function safeDirName(name: string): boolean {
  return name.length > 0 && name !== "." && name !== ".." && !/[/\\\0]/.test(name);
}

// Chromium's own extensions keep unrelated databases named Cookies deeper in the profile.
function chromiumCookieDb(profileDir: string): string | null {
  const found = [path.join(profileDir, "Network", "Cookies"), path.join(profileDir, "Cookies")].filter(isFile);
  if (found.length === 0) return null;
  return found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

export function chromiumProfiles(root: string): ImportProfile[] {
  const state = readJson(path.join(root, "Local State")) as {
    profile?: { info_cache?: Record<string, { name?: unknown }>; profiles_order?: unknown };
  } | null;
  const cache = state?.profile?.info_cache ?? {};
  const order = Array.isArray(state?.profile?.profiles_order) ? (state.profile.profiles_order as unknown[]) : [];
  const dirs = [...new Set([...order.filter((dir): dir is string => typeof dir === "string"), ...Object.keys(cache)])]
    .filter((dir) => safeDirName(dir) && !dir.startsWith("__") && dir in cache);
  const listed = dirs.flatMap((dir) => {
    const cookies = chromiumCookieDb(path.join(root, dir));
    const name = cache[dir]?.name;
    return cookies ? [{ id: dir, name: typeof name === "string" && name.trim() ? name.trim() : dir, cookies }] : [];
  });
  if (listed.length > 0) return disambiguate(listed);
  const rootCookies = chromiumCookieDb(root);
  if (rootCookies) return [{ id: ".", name: "Default", cookies: rootCookies }];
  return disambiguate(
    subdirectories(root)
      .filter((dir) => dir === "Default" || /^Profile \d+$/.test(dir))
      .flatMap((dir) => {
        const cookies = chromiumCookieDb(path.join(root, dir));
        return cookies ? [{ id: dir, name: dir, cookies }] : [];
      }),
  );
}

function subdirectories(root: string): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && safeDirName(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function disambiguate(profiles: ImportProfile[]): ImportProfile[] {
  const counts = new Map<string, number>();
  for (const profile of profiles) counts.set(profile.name, (counts.get(profile.name) ?? 0) + 1);
  return profiles.map((profile) =>
    (counts.get(profile.name) ?? 0) > 1 && profile.id !== profile.name
      ? { ...profile, name: `${profile.name} (${profile.id})` }
      : profile,
  );
}

export function parseIni(text: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      current = new Map();
      sections.set(header[1], current);
      continue;
    }
    const eq = line.indexOf("=");
    if (current && eq > 0) current.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return sections;
}

export function firefoxProfiles(root: string): ImportProfile[] {
  let ini: Map<string, Map<string, string>>;
  try {
    ini = parseIni(fs.readFileSync(path.join(root, "profiles.ini"), "utf8"));
  } catch {
    ini = new Map();
  }
  const resolvedRoot = path.resolve(root);
  const listed = [...ini]
    .filter(([section]) => /^Profile\d+$/.test(section))
    .flatMap(([, entry]) => {
      const dir = entry.get("Path");
      if (!dir) return [];
      const relative = entry.get("IsRelative") !== "0";
      const full = path.resolve(relative ? path.join(root, dir) : dir);
      if (relative && !full.startsWith(resolvedRoot + path.sep)) return [];
      const cookies = path.join(full, "cookies.sqlite");
      if (!isFile(cookies)) return [];
      return [{ id: full, name: entry.get("Name") || path.basename(full), cookies }];
    });
  if (listed.length > 0) return disambiguate(listed);
  const profilesDir = path.join(root, "Profiles");
  return disambiguate(
    subdirectories(profilesDir).flatMap((dir) => {
      const cookies = path.join(profilesDir, dir, "cookies.sqlite");
      return isFile(cookies) ? [{ id: path.join(profilesDir, dir), name: dir.replace(/^[^.]+\./, ""), cookies }] : [];
    }),
  );
}

// Safari keeps named profiles in its tab database; this needs Full Disk Access, so without
// it only the default profile is offered and the read itself reports the missing access.
export function safariProfiles(library: string): ImportProfile[] {
  if (!fs.existsSync(path.dirname(library))) return [];
  const defaultProfile = { id: "default", name: "Default", cookies: path.join(library, "Cookies", "Cookies.binarycookies") };
  const named: ImportProfile[] = [];
  try {
    const db = new DatabaseSync(path.join(library, "Safari", "SafariTabs.db"), { readOnly: true });
    try {
      const rows = db
        .prepare(
          "SELECT title, external_uuid FROM bookmarks WHERE parent = 0 AND type = 1 AND subtype = 2 AND deleted = 0",
        )
        .all() as { title: unknown; external_uuid: unknown }[];
      for (const row of rows) {
        if (typeof row.external_uuid !== "string" || row.external_uuid === "DefaultProfile") continue;
        if (!/^[0-9A-Fa-f-]+$/.test(row.external_uuid)) continue;
        const uuid = row.external_uuid.toLowerCase();
        named.push({
          id: uuid,
          name: typeof row.title === "string" && row.title.trim() ? row.title.trim() : uuid,
          cookies: path.join(library, "WebKit", "WebsiteDataStore", uuid, "Cookies", "Cookies.binarycookies"),
        });
      }
    } finally {
      db.close();
    }
  } catch {}
  return disambiguate([defaultProfile, ...named]);
}
