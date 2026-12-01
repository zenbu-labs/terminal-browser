import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { findDesktopEntry } from "./desktop-entry";

export type SourceKind = "chromium" | "firefox" | "safari";

export interface KeychainItem {
  service: string;
  account: string;
}

export interface KWalletEntry {
  folder: string;
  key: string;
}

export type KeySource =
  | { kind: "keychain"; items: KeychainItem[] }
  | { kind: "keyring"; applications: string[]; kwallet: KWalletEntry[] }
  | { kind: "none" };

export interface Install {
  root: string;
  apps: string[];
  variant: string | null;
}

export interface BrowserInfo {
  id: string;
  name: string;
  kind: SourceKind;
  installs: Install[];
  key: KeySource;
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

const install = (root: string, apps: string[], variant: string | null = null): Install => ({ root, apps, variant });
const keychain = (...items: [string, string][]): KeySource => ({
  kind: "keychain",
  items: items.map(([service, account]) => ({ service, account })),
});
const NO_KEY: KeySource = { kind: "none" };

function macChromium(id: string, name: string, dataRoot: string, app: string, key: KeySource): BrowserInfo {
  return { id, name, kind: "chromium", installs: [install(path.join(SUPPORT, dataRoot), [app])], key };
}

const GOOGLE_KEY = keychain(["Chrome Safe Storage", "Chrome"]);
const EDGE_KEY = keychain(["Microsoft Edge Safe Storage", "Microsoft Edge"]);

const MAC_BROWSERS: BrowserInfo[] = [
  macChromium("chrome", "Google Chrome", "Google/Chrome", "Google Chrome.app", GOOGLE_KEY),
  macChromium("chrome-beta", "Google Chrome Beta", "Google/Chrome Beta", "Google Chrome Beta.app", GOOGLE_KEY),
  macChromium("chrome-canary", "Google Chrome Canary", "Google/Chrome Canary", "Google Chrome Canary.app", GOOGLE_KEY),
  macChromium("arc", "Arc", "Arc/User Data", "Arc.app", keychain(["Arc Safe Storage", "Arc"])),
  macChromium("dia", "Dia", "Dia/User Data", "Dia.app", keychain(["Dia Safe Storage", "Dia"])),
  macChromium("comet", "Comet", "Comet", "Comet.app", keychain(["Comet Safe Storage", "Comet"])),
  macChromium("helium", "Helium", "net.imput.helium", "Helium.app", keychain(["Helium Storage Key", "Helium"], ["Helium Safe Storage", "Helium"])),
  macChromium("brave", "Brave", "BraveSoftware/Brave-Browser", "Brave Browser.app", keychain(["Brave Safe Storage", "Brave"])),
  macChromium("edge", "Microsoft Edge", "Microsoft Edge", "Microsoft Edge.app", EDGE_KEY),
  macChromium("edge-beta", "Microsoft Edge Beta", "Microsoft Edge Beta", "Microsoft Edge Beta.app", EDGE_KEY),
  macChromium("edge-dev", "Microsoft Edge Dev", "Microsoft Edge Dev", "Microsoft Edge Dev.app", EDGE_KEY),
  macChromium("edge-canary", "Microsoft Edge Canary", "Microsoft Edge Canary", "Microsoft Edge Canary.app", EDGE_KEY),
  macChromium("vivaldi", "Vivaldi", "Vivaldi", "Vivaldi.app", keychain(["Vivaldi Safe Storage", "Vivaldi"])),
  macChromium("opera", "Opera", "com.operasoftware.Opera", "Opera.app", keychain(["Opera Safe Storage", "Opera"])),
  macChromium("opera-gx", "Opera GX", "com.operasoftware.OperaGX", "Opera GX.app", keychain(["Opera Safe Storage", "Opera"])),
  macChromium("chromium", "Chromium", "Chromium", "Chromium.app", keychain(["Chromium Safe Storage", "Chromium"])),
  {
    id: "firefox",
    name: "Firefox",
    kind: "firefox",
    installs: [install(path.join(SUPPORT, "Firefox"), ["Firefox.app", "Firefox Developer Edition.app", "Firefox Nightly.app"])],
    key: NO_KEY,
  },
  { id: "zen", name: "Zen", kind: "firefox", installs: [install(path.join(SUPPORT, "zen"), ["Zen.app", "Zen Browser.app"])], key: NO_KEY },
  { id: "safari", name: "Safari", kind: "safari", installs: [install(SAFARI_CONTAINER, ["Safari.app"])], key: NO_KEY },
];

// Projects disagree on the keyring names some browsers use, so each lists every name seen in
// the wild; the importer only keeps a key that actually decrypts the profile's cookies.
const keyring = (applications: string[], kwallet: [string, string][]): KeySource => ({
  kind: "keyring",
  applications,
  kwallet: kwallet.map(([folder, key]) => ({ folder, key })),
});
const CHROME_KEYRING = keyring(["chrome"], [["Chrome Keys", "Chrome Safe Storage"]]);
const CHROMIUM_KEYRING = keyring(["chromium"], [["Chromium Keys", "Chromium Safe Storage"]]);
const flatpak = (appId: string, root: string) => install(path.join(".var", "app", appId, root), [`${appId}.desktop`], "Flatpak");
const snap = (name: string, root: string, app = `${name}_${name}.desktop`) => install(path.join("snap", name, root), [app], "Snap");

function linuxChromium(id: string, name: string, installs: Install[], key: KeySource): BrowserInfo {
  return { id, name, kind: "chromium", installs, key };
}

const LINUX_BROWSERS: BrowserInfo[] = [
  linuxChromium("chrome", "Google Chrome", [
    install(".config/google-chrome", ["google-chrome.desktop"]),
    flatpak("com.google.Chrome", "config/google-chrome"),
  ], CHROME_KEYRING),
  linuxChromium("chrome-beta", "Google Chrome Beta", [install(".config/google-chrome-beta", ["google-chrome-beta.desktop"])], CHROME_KEYRING),
  linuxChromium("chrome-dev", "Google Chrome Dev", [install(".config/google-chrome-unstable", ["google-chrome-unstable.desktop"])], CHROME_KEYRING),
  linuxChromium("chromium", "Chromium", [
    install(".config/chromium", ["chromium.desktop", "chromium-browser.desktop"]),
    snap("chromium", "common/chromium"),
    flatpak("org.chromium.Chromium", "config/chromium"),
  ], CHROMIUM_KEYRING),
  linuxChromium("brave", "Brave", [
    install(".config/BraveSoftware/Brave-Browser", ["brave-browser.desktop"]),
    snap("brave", "current/.config/BraveSoftware/Brave-Browser"),
    flatpak("com.brave.Browser", "config/BraveSoftware/Brave-Browser"),
  ], keyring(["brave", "chromium"], [["Brave Keys", "Brave Safe Storage"], ["Chromium Keys", "Chromium Safe Storage"]])),
  linuxChromium("edge", "Microsoft Edge", [
    install(".config/microsoft-edge", ["microsoft-edge.desktop"]),
    flatpak("com.microsoft.Edge", "config/microsoft-edge"),
  ], keyring(["msedge", "chromium"], [["Chromium Keys", "Chromium Safe Storage"], ["Microsoft Edge Keys", "Microsoft Edge Safe Storage"]])),
  linuxChromium("vivaldi", "Vivaldi", [
    install(".config/vivaldi", ["vivaldi-stable.desktop"]),
    snap("vivaldi", "current/.config/vivaldi", "vivaldi_vivaldi-stable.desktop"),
    flatpak("com.vivaldi.Vivaldi", "config/vivaldi"),
  ], CHROME_KEYRING),
  linuxChromium("vivaldi-snapshot", "Vivaldi Snapshot", [install(".config/vivaldi-snapshot", ["vivaldi-snapshot.desktop"])], CHROME_KEYRING),
  linuxChromium("opera", "Opera", [
    install(".config/opera", ["opera.desktop"]),
    snap("opera", "current/.config/opera"),
    flatpak("com.opera.Opera", "config/opera"),
  ], keyring(["opera", "chromium"], [["Chromium Keys", "Chromium Safe Storage"], ["Opera Keys", "Opera Safe Storage"]])),
  linuxChromium("helium", "Helium", [install(".config/net.imput.helium", ["helium.desktop", "net.imput.helium.desktop"])],
    keyring(["chromium", "helium"], [["Chromium Keys", "Chromium Safe Storage"], ["Helium Keys", "Helium Safe Storage"]])),
  {
    id: "firefox",
    name: "Firefox",
    kind: "firefox",
    installs: [
      install(".mozilla/firefox", ["firefox.desktop", "firefox-esr.desktop"]),
      install(".config/mozilla/firefox", ["firefox.desktop", "firefox-esr.desktop"]),
      snap("firefox", "common/.mozilla/firefox"),
      flatpak("org.mozilla.firefox", ".mozilla/firefox"),
      flatpak("org.mozilla.firefox", "config/mozilla/firefox"),
    ],
    key: NO_KEY,
  },
  {
    id: "zen",
    name: "Zen",
    kind: "firefox",
    installs: [install(".zen", ["zen.desktop", "zen-browser.desktop"]), flatpak("app.zen_browser.zen", ".zen")],
    key: NO_KEY,
  },
  {
    id: "librewolf",
    name: "LibreWolf",
    kind: "firefox",
    installs: [install(".librewolf", ["librewolf.desktop"]), flatpak("io.gitlab.librewolf-community", ".librewolf")],
    key: NO_KEY,
  },
];

export function platformBrowsers(platform: NodeJS.Platform = process.platform): BrowserInfo[] {
  if (platform === "darwin") return MAC_BROWSERS;
  if (platform === "linux") return LINUX_BROWSERS;
  return [];
}

export function installedApp(app: Install, home = os.homedir()): string | null {
  if (process.platform === "linux") return findDesktopEntry(app.apps, home);
  for (const dir of ["/Applications", path.join(home, "Applications"), "/System/Cryptexes/App/System/Applications"]) {
    for (const name of app.apps) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function profilesIn(kind: SourceKind, root: string): ImportProfile[] {
  if (kind === "chromium") return chromiumProfiles(root);
  if (kind === "firefox") return firefoxProfiles(root);
  return safariProfiles(root);
}

export function findSources(home = os.homedir()): ImportSource[] {
  return platformBrowsers().flatMap((browser) => {
    const found = browser.installs.flatMap((entry, index) => {
      if (!installedApp(entry, home)) return [];
      const profiles = profilesIn(browser.kind, path.join(home, entry.root));
      return profiles.length > 0 ? [{ entry, index, profiles }] : [];
    });
    const labelled = found.length > 1;
    const profiles = found.flatMap(({ entry, index, profiles }) =>
      profiles.map((profile) => ({
        ...profile,
        id: `${index}:${profile.id}`,
        name: labelled && entry.variant ? `${profile.name} (${entry.variant})` : profile.name,
      })),
    );
    return profiles.length > 0 ? [{ browser, profiles }] : [];
  });
}

export function browserApp(browser: BrowserInfo, home = os.homedir()): string | null {
  for (const entry of browser.installs) {
    const app = installedApp(entry, home);
    if (app) return app;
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
