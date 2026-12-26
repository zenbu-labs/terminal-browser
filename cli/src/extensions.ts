import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import readline from "node:readline";

import { CrxError, ManifestError, createExtensions, storeIdOf } from "@zenbu-labs/pixel/extensions";
import type { ExtensionInfo, InstallResult, PromptRequest, UpdateResult } from "@zenbu-labs/pixel/extensions";
import {
  DAEMON_SOCKET,
  ensureSocketsDir,
  extensionState,
  findImportSource,
  findImports,
  importableItems,
} from "shared";
import type { ImportBrowser, ImportItem, ImportProfile } from "shared";

import { err, oneLine, out as write, outJson } from "./output";

class UsageError extends Error {}

function out(line = "") {
  write(`${oneLine(line)}\n`);
}

function takeBool(args: string[], ...names: string[]): boolean {
  let found = false;
  for (const name of names) {
    const at = args.indexOf(name);
    if (at >= 0) {
      args.splice(at, 1);
      found = true;
    }
  }
  return found;
}

function takeValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const value = args[at + 1];
  // fixme: placeholder copy
  if (value === undefined || value.startsWith("-")) throw new UsageError(`${name} needs a value`);
  args.splice(at, 2);
  return value;
}

function connect(): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    ensureSocketsDir();
    const socket = net.connect(DAEMON_SOCKET);
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

function daemonRequest(socket: net.Socket, message: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      // fixme: placeholder copy
      reject(new Error("the browser did not answer"));
    }, timeoutMs);
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(timer);
      socket.end();
      const reply = JSON.parse(buffer.slice(0, newline)) as { ok: boolean; data?: unknown; error?: string };
      // fixme: placeholder copy
      if (reply.ok) resolve(reply.data ?? null);
      else reject(new Error(reply.error ?? "failed"));
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.write(`${JSON.stringify({ cmd: "extensions", ...message })}\n`);
  });
}

async function inBrowser(message: Record<string, unknown>, timeoutMs = 20_000): Promise<unknown | undefined> {
  const socket = await connect().catch(() => null);
  if (!socket) return undefined;
  return daemonRequest(socket, message, timeoutMs);
}

async function confirm(question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) {
    // fixme: placeholder copy
    throw new UsageError("Pass --yes to confirm when not running interactively.");
  }
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => {
    ask.question(`${oneLine(question)} [y/N] `, resolve);
    ask.on("close", () => resolve("n"));
  });
  ask.close();
  return /^(y|yes)$/i.test(answer.trim());
}

type Accepted = NonNullable<ReturnType<typeof findImportSource>>["accepted"];

let promptYes = false;

const extensions = createExtensions({ state: extensionState, prompt });

async function prompt(request: PromptRequest): Promise<boolean> {
  if (request.kind === "update") {
    // fixme: placeholder copy
    out(`${request.name} ${request.version} asks for new permissions`);
    describePermissions(request.warnings);
    // fixme: placeholder copy
    return confirm(`Enable ${request.name}?`, promptYes);
  }
  // fixme: placeholder copy
  const origin = request.source === "store" ? "" : " (not from the Chrome Web Store)";
  out(`${request.name} ${request.version}${origin}`);
  describePermissions(request.warnings);
  // fixme: placeholder copy
  return confirm(`Install ${request.name}?`, promptYes);
}

function describePermissions(warnings: string[]) {
  if (warnings.length === 0) return;
  // fixme: placeholder copy
  out("It can:");
  for (const warning of warnings) out(`  ${warning}`);
}

async function tellBrowser(id: string) {
  await inBrowser({ action: "refresh", id });
}

async function install(target: string, options: { accepted?: Accepted; enabled?: boolean } = {}): Promise<InstallResult | null> {
  try {
    return await extensions.install(target, {
      ...(options.accepted ? { acceptedPermissions: options.accepted } : {}),
      enabled: options.enabled ?? true,
      verify: tellBrowser,
    });
  } catch (error) {
    await inBrowser({ action: "refresh" }).catch(() => undefined);
    throw error;
  }
}

function requireExtension(id: string | undefined): ExtensionInfo {
  // fixme: placeholder copy
  if (!id) throw new UsageError("missing extension id (see terminal-browser extensions list)");
  const extension = extensions.get(id);
  // fixme: placeholder copy
  if (!extension) throw new UsageError(`no extension with id ${id} (see terminal-browser extensions list)`);
  return extension;
}

function rejectExtra(args: string[]) {
  // fixme: placeholder copy
  if (args.length > 0) throw new UsageError(`unexpected ${args[0]} (see terminal-browser extensions --help)`);
}

function statusLabel(entry: Pick<ExtensionInfo, "enabled" | "disabledReason">): string {
  // fixme: placeholder copy
  if (entry.enabled) return "enabled";
  // fixme: placeholder copy
  if (entry.disabledReason === "permissions") return "disabled (needs new permissions)";
  // fixme: placeholder copy
  if (entry.disabledReason === "error") return "disabled (failed to load)";
  // fixme: placeholder copy
  return "disabled";
}

function errorsOf({ loadError, errors }: ExtensionInfo): string[] {
  return loadError ? [loadError, ...errors] : errors;
}

async function listCommand(args: string[]): Promise<number> {
  const json = takeBool(args, "--json");
  rejectExtra(args);
  const fromBrowser = (await inBrowser({ action: "list" }).catch(() => undefined)) as ExtensionInfo[] | undefined;
  const entries = fromBrowser ?? extensions.list();
  if (json) {
    outJson(
      entries.map(({ id, name, version, source, path: dir, enabled, disabledReason, onToolbar, ...rest }) => ({
        id,
        name,
        version,
        source,
        path: dir,
        enabled,
        disabledReason,
        pinned: onToolbar,
        errors: errorsOf({ id, name, version, source, path: dir, enabled, disabledReason, onToolbar, ...rest }),
      })),
    );
    return 0;
  }
  if (entries.length === 0) {
    // fixme: placeholder copy
    out("no extensions installed");
    return 0;
  }
  // fixme: placeholder copy
  const header = ["id", "name", "version", "status", "pinned", "source"];
  const rows = entries.map((entry) =>
    [entry.id, entry.name, entry.version, statusLabel(entry), entry.onToolbar ? "yes" : "no", entry.source].map(oneLine),
  );
  const widths = header.map((label, col) => Math.max(label.length, ...rows.map((row) => row[col].length)));
  for (const row of [header, ...rows]) out(row.map((cell, col) => cell.padEnd(widths[col])).join("  ").trimEnd());
  for (const entry of entries) {
    const errors = errorsOf(entry);
    if (errors.length === 0) continue;
    out();
    // fixme: placeholder copy
    out(`${entry.name} errors:`);
    for (const error of errors.slice(-10)) out(`  ${error}`);
  }
  return 0;
}

async function installCommand(args: string[]): Promise<number> {
  promptYes = takeBool(args, "--yes", "-y");
  const [target, ...rest] = args;
  rejectExtra(rest);
  // fixme: placeholder copy
  if (!target) throw new UsageError("install needs an extension id, a Chrome Web Store url or a .crx file");
  const id = storeIdOf(target);
  const existing = id ? extensions.get(id) : null;
  if (existing) {
    // fixme: placeholder copy
    out(`${existing.name} is already installed`);
    return 0;
  }
  // fixme: placeholder copy
  if (!id && !fs.existsSync(target)) throw new UsageError(`${target} is not an extension id, a Chrome Web Store url or a file`);
  const installed = await install(target);
  // fixme: placeholder copy
  out(installed ? `installed ${installed.name} ${installed.version} (${installed.id})` : "cancelled");
  return 0;
}

async function loadCommand(args: string[]): Promise<number> {
  const [target, ...rest] = args;
  rejectExtra(rest);
  // fixme: placeholder copy
  if (!target) throw new UsageError("load needs the extension's directory");
  const dir = path.resolve(target);
  // fixme: placeholder copy
  if (!fs.existsSync(path.join(dir, "manifest.json"))) throw new UsageError(`no manifest.json in ${dir}`);
  const loaded = ((await inBrowser({ action: "load", dir })) as InstallResult | undefined) ?? (await extensions.loadUnpacked(dir));
  // fixme: placeholder copy
  out(`loaded ${loaded.name} ${loaded.version} (${loaded.id})`);
  return 0;
}

async function removeCommand(args: string[]): Promise<number> {
  const yes = takeBool(args, "--yes", "-y");
  const [id, ...rest] = args;
  rejectExtra(rest);
  const extension = requireExtension(id);
  // fixme: placeholder copy
  if (!(await confirm(`Remove ${extension.name}?`, yes))) {
    // fixme: placeholder copy
    out("cancelled");
    return 0;
  }
  const done = await inBrowser({ action: "remove", id: extension.id });
  if (done === undefined) await extensions.remove(extension.id);
  // fixme: placeholder copy
  out(`removed ${extension.name}`);
  return 0;
}

async function setEnabledCommand(args: string[], enabled: boolean): Promise<number> {
  promptYes = takeBool(args, "--yes", "-y");
  const [id, ...rest] = args;
  rejectExtra(rest);
  const { name, id: found } = requireExtension(id);
  if (!(await extensions.setEnabled(found, enabled))) {
    // fixme: placeholder copy
    out("cancelled");
    return 0;
  }
  await tellBrowser(found);
  // fixme: placeholder copy
  out(`${enabled ? "enabled" : "disabled"} ${name}`);
  return 0;
}

async function pinCommand(args: string[], pinned: boolean): Promise<number> {
  const [id, ...rest] = args;
  rejectExtra(rest);
  const extension = requireExtension(id);
  extensions.setOnToolbar(extension.id, pinned);
  await inBrowser({ action: "refresh" });
  // fixme: placeholder copy
  out(`${pinned ? "pinned" : "unpinned"} ${extension.name}`);
  return 0;
}

async function updateCommand(args: string[]): Promise<number> {
  const [id, ...rest] = args;
  rejectExtra(rest);
  if (id) {
    const extension = requireExtension(id);
    // fixme: placeholder copy
    if (extension.source !== "store") throw new UsageError(`${extension.name} is not from the Chrome Web Store, so it has no updates`);
  }
  const results = ((await inBrowser({ action: "update", id }, 300_000)) as UpdateResult[] | undefined) ?? (await extensions.update(id));
  if (results.length === 0) {
    // fixme: placeholder copy
    out("everything is up to date");
    return 0;
  }
  let failed = false;
  for (const result of results) {
    // fixme: placeholder copy
    if (result.status === "updated") out(`updated ${result.name} ${result.previousVersion} -> ${result.version}`);
    else if (result.status === "needs_permission") {
      // fixme: placeholder copy
      out(`${result.name} ${result.version} asks for new permissions, so it is disabled until you run: terminal-browser extensions enable ${result.id}`);
    } else {
      failed = true;
      // fixme: placeholder copy
      out(`could not update ${result.name}: ${result.error ?? "unknown error"}`);
    }
  }
  return failed ? 1 : 0;
}

async function reloadCommand(args: string[]): Promise<number> {
  const [id, ...rest] = args;
  rejectExtra(rest);
  if (id) requireExtension(id);
  const result = (await inBrowser({ action: "reload", id })) as { reloaded: string[]; failed: Record<string, string[]> } | undefined;
  if (result === undefined) {
    // fixme: placeholder copy
    out("no browser is running, so there is nothing to reload");
    return 0;
  }
  for (const reloaded of result.reloaded) {
    const extension = extensions.get(reloaded);
    const errors = result.failed[reloaded];
    if (errors) {
      // fixme: placeholder copy
      out(`${extension?.name ?? reloaded} failed to load:`);
      for (const error of errors) out(`  ${error}`);
      // fixme: placeholder copy
    } else out(`reloaded ${extension?.name ?? reloaded}`);
  }
  // fixme: placeholder copy
  if (result.reloaded.length === 0) out("no unpacked extensions to reload");
  return Object.keys(result.failed).length > 0 ? 1 : 0;
}

// fixme: placeholder copy
const IMPORT_STATUS = {
  add: "will be installed",
  addOff: "will be installed, off",
  installed: "already installed",
  unpacked: "unpacked",
  not_on_store: "not on the Chrome Web Store",
};

interface ImportSource {
  browser: ImportBrowser;
  profile: ImportProfile;
}

function importNote({ id, enabled }: InstallResult, enabledInSource: boolean): string {
  if (enabled) return "";
  // fixme: placeholder copy
  if (enabledInSource) return ` (needs approval, run: terminal-browser extensions enable ${id})`;
  // fixme: placeholder copy
  return " (off)";
}

function importSourceLabel(source: ImportSource): string {
  return source.browser.profiles.length > 1 ? `${source.browser.name}, ${source.profile.name}` : source.browser.name;
}

function itemLabel(item: ImportItem, adding: boolean): string {
  if (adding) return item.enabled ? IMPORT_STATUS.add : IMPORT_STATUS.addOff;
  if (item.status === "installed") return IMPORT_STATUS.installed;
  return IMPORT_STATUS[item.reason ?? "not_on_store"];
}

function pickSources(browsers: ImportBrowser[], from: string | undefined, profile: string | undefined, all: boolean): ImportSource[] {
  let sources = browsers
    .filter((browser) => !from || browser.key === from)
    .flatMap((browser) => browser.profiles.map((entry) => ({ browser, profile: entry })));
  if (profile) {
    const named = sources.filter((source) => source.profile.name === profile || source.profile.key === profile);
    if (named.length === 0) {
      // fixme: placeholder copy
      throw new UsageError(`no profile named ${profile} (found: ${sources.map((source) => source.profile.name).join(", ")})`);
    }
    sources = named;
  }
  const importable = sources.filter((source) => importableItems(source.profile.items).length > 0);
  if (all || importable.length <= 1) return importable.length > 0 ? importable : sources;
  // fixme: placeholder copy
  out("Found:");
  const keyWidth = Math.max(...importable.map((source) => source.browser.key.length));
  const profileWidth = Math.max(...importable.map((source) => source.profile.name.length));
  for (const source of importable) {
    const count = importableItems(source.profile.items).length;
    // fixme: placeholder copy
    out(`  ${source.browser.key.padEnd(keyWidth)}  ${source.profile.name.padEnd(profileWidth)}  ${count} to import`);
  }
  // fixme: placeholder copy
  throw new UsageError("pick one with --from <browser> --profile <name>, or pass --all");
}

async function importCommand(args: string[]): Promise<number> {
  const yes = takeBool(args, "--yes", "-y");
  const all = takeBool(args, "--all");
  const from = takeValue(args, "--from");
  const profile = takeValue(args, "--profile");
  rejectExtra(args);
  const browsers = await findImports({ installed: (id) => extensions.get(id) !== null });
  if (browsers.length === 0) {
    // fixme: placeholder copy
    out("no browsers found");
    return 0;
  }
  if (from && !browsers.some((browser) => browser.key === from)) {
    // fixme: placeholder copy
    throw new UsageError(`${from} was not found (found: ${browsers.map((browser) => browser.key).join(", ")})`);
  }
  const sources = pickSources(browsers, from, profile, all);
  const planned = new Map<string, { item: ImportItem; source: ImportSource }>();
  for (const source of sources) {
    const adding = new Set(importableItems(source.profile.items));
    out(`${importSourceLabel(source)}:`);
    // fixme: placeholder copy
    if (source.profile.items.length === 0) out("  nothing to import");
    const width = Math.max(0, ...source.profile.items.map((item) => item.name.length));
    for (const item of source.profile.items) {
      const add = adding.has(item) && (!planned.has(item.id) || (item.enabled && !planned.get(item.id)!.item.enabled));
      if (add) planned.set(item.id, { item, source });
      out(`  ${item.name.padEnd(width)}  ${itemLabel(item, adding.has(item))}`);
    }
  }
  if (planned.size === 0) {
    // fixme: placeholder copy
    out("nothing to import");
    return 0;
  }
  out();
  const plan = [...planned.values()];
  const items = plan.map((entry) => entry.item);
  // fixme: placeholder copy
  if (!(await confirm(items.length === 1 ? `Install ${items[0].name}?` : `Install ${items.length} extensions?`, yes))) {
    // fixme: placeholder copy
    out("cancelled");
    return 0;
  }
  let failed = false;
  for (const { item, source } of plan) {
    try {
      if (extensions.get(item.id)) {
        // fixme: placeholder copy
        out(`${item.name} is already installed`);
        continue;
      }
      const found = findImportSource(source.browser.key, source.profile.key, item.id);
      // fixme: placeholder copy
      if (!found || found.item.status !== "ready") throw new Error(`it is no longer in ${importSourceLabel(source)}`);
      const installed = await install(item.id, { accepted: found.accepted, enabled: found.item.enabled });
      // fixme: placeholder copy
      if (!installed) throw new Error("the install was cancelled");
      if (!installed.enabled) await inBrowser({ action: "refresh" });
      // fixme: placeholder copy
      out(`installed ${installed.name} ${installed.version}${importNote(installed, found.item.enabled)}`);
    } catch (error) {
      failed = true;
      // fixme: placeholder copy
      out(`could not install ${item.name}: ${friendly(error)}`);
    }
  }
  return failed ? 1 : 0;
}

function friendly(error: unknown): string {
  if (error instanceof CrxError) {
    // fixme: placeholder copy
    if (error.code === "bad_signature" || error.code === "missing_proof") return `signature check failed: ${error.message}`;
    return error.message;
  }
  if (error instanceof ManifestError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export async function extensionsCommand(args: string[]): Promise<number> {
  const [action, ...rest] = args;
  try {
    switch (action) {
      case "list":
        return await listCommand(rest);
      case "install":
        return await installCommand(rest);
      case "import":
        return await importCommand(rest);
      case "update":
        return await updateCommand(rest);
      case "load":
        return await loadCommand(rest);
      case "remove":
        return await removeCommand(rest);
      case "enable":
        return await setEnabledCommand(rest, true);
      case "disable":
        return await setEnabledCommand(rest, false);
      case "reload":
        return await reloadCommand(rest);
      case "pin":
        return await pinCommand(rest, true);
      case "unpin":
        return await pinCommand(rest, false);
      default:
        throw new UsageError(
          action
            ? // fixme: placeholder copy
              `unknown extensions command ${action} (see terminal-browser extensions --help)`
            : // fixme: placeholder copy
              "missing command (see terminal-browser extensions --help)",
        );
    }
  } catch (error) {
    err(`terminal-browser: ${oneLine(friendly(error))}\n`);
    return 1;
  }
}
