import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import readline from "node:readline";

import {
  DAEMON_SOCKET,
  ManifestError,
  checkManifest,
  deleteExtension,
  directoryDisplayName,
  ensureSocketsDir,
  extensionIdForDirectory,
  getExtension,
  listExtensions,
  readManifestFile,
  saveExtension,
  updateExtension,
} from "shared";
import type { ExtensionRecord } from "shared";

import { err, oneLine, out as write, outJson } from "./output";

// The parts of the daemon's ExtensionSummary that `list` shows.
interface Listed {
  id: string;
  name: string;
  version: string;
  source: ExtensionRecord["source"];
  path: string;
  enabled: boolean;
  disabledReason: ExtensionRecord["disabledReason"];
  pinned: boolean;
  errors: string[];
}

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

// Runs an action in the browser when one is open, so it applies right away.
// Returns undefined when no browser is running.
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

function requireRecord(id: string | undefined): ExtensionRecord {
  // fixme: placeholder copy
  if (!id) throw new UsageError("missing extension id (see terminal-browser extensions list)");
  const record = getExtension(id);
  // fixme: placeholder copy
  if (!record) throw new UsageError(`no extension with id ${id} (see terminal-browser extensions list)`);
  return record;
}

function rejectExtra(args: string[]) {
  // fixme: placeholder copy
  if (args.length > 0) throw new UsageError(`unexpected ${args[0]} (see terminal-browser extensions --help)`);
}

function statusLabel(entry: Pick<Listed, "enabled" | "disabledReason">): string {
  // fixme: placeholder copy
  if (entry.enabled) return "enabled";
  // fixme: placeholder copy
  if (entry.disabledReason === "load_error") return "disabled (failed to load)";
  // fixme: placeholder copy
  return "disabled";
}

function localListing(): Listed[] {
  return listExtensions().map((record) => ({
    id: record.id,
    name: record.name,
    version: record.version,
    source: record.source,
    path: record.path,
    enabled: record.enabled,
    disabledReason: record.disabledReason,
    pinned: record.pinned,
    errors: [],
  }));
}

async function listCommand(args: string[]): Promise<number> {
  const json = takeBool(args, "--json");
  rejectExtra(args);
  const fromBrowser = (await inBrowser({ action: "list" }).catch(() => undefined)) as Listed[] | undefined;
  const entries = fromBrowser ?? localListing();
  if (json) {
    outJson(
      entries.map(({ id, name, version, source, path: dir, enabled, disabledReason, pinned, errors }) => ({
        id,
        name,
        version,
        source,
        path: dir,
        enabled,
        disabledReason,
        pinned,
        errors,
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
    [entry.id, entry.name, entry.version, statusLabel(entry), entry.pinned ? "yes" : "no", entry.source].map(oneLine),
  );
  const widths = header.map((label, col) => Math.max(label.length, ...rows.map((row) => row[col].length)));
  for (const row of [header, ...rows]) out(row.map((cell, col) => cell.padEnd(widths[col])).join("  ").trimEnd());
  for (const entry of entries) {
    if (entry.errors.length === 0) continue;
    out();
    // fixme: placeholder copy
    out(`${entry.name} errors:`);
    for (const error of entry.errors.slice(-10)) out(`  ${error}`);
  }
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
  const manifest = readManifestFile(dir);
  checkManifest(manifest, path.join(dir, "manifest.json"), true);
  const loaded = (await inBrowser({ action: "load", dir })) as { id: string; name: string; version: string } | undefined;
  if (loaded) {
    // fixme: placeholder copy
    out(`loaded ${loaded.name} ${loaded.version} (${loaded.id})`);
    return 0;
  }
  const resolved = fs.realpathSync(dir);
  const id = extensionIdForDirectory(resolved, manifest);
  const existing = getExtension(id);
  const now = Date.now();
  const name = directoryDisplayName(resolved, manifest);
  saveExtension({
    id,
    path: resolved,
    version: String(manifest.version),
    name,
    source: "unpacked",
    enabled: true,
    disabledReason: null,
    pinned: existing?.pinned ?? true,
    grantedPermissions: existing?.grantedPermissions ?? [],
    grantedOrigins: existing?.grantedOrigins ?? [],
    shortcuts: existing?.shortcuts ?? {},
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    lastUpdateCheck: null,
  });
  // fixme: placeholder copy
  out(`loaded ${name} ${String(manifest.version)} (${id})`);
  return 0;
}

async function removeCommand(args: string[]): Promise<number> {
  const yes = takeBool(args, "--yes", "-y");
  const [id, ...rest] = args;
  rejectExtra(rest);
  const record = requireRecord(id);
  // fixme: placeholder copy
  if (!(await confirm(`Remove ${record.name}?`, yes))) {
    // fixme: placeholder copy
    out("cancelled");
    return 0;
  }
  const done = await inBrowser({ action: "remove", id: record.id });
  if (done === undefined) deleteExtension(record.id);
  // fixme: placeholder copy
  out(`removed ${record.name}`);
  return 0;
}

async function setEnabledCommand(args: string[], enabled: boolean): Promise<number> {
  const [id, ...rest] = args;
  rejectExtra(rest);
  const record = requireRecord(id);
  const done = await inBrowser({ action: enabled ? "enable" : "disable", id: record.id });
  if (done === undefined) updateExtension(record.id, { enabled, disabledReason: enabled ? null : "user" });
  // fixme: placeholder copy
  out(`${enabled ? "enabled" : "disabled"} ${record.name}`);
  return 0;
}

async function pinCommand(args: string[], pinned: boolean): Promise<number> {
  const [id, ...rest] = args;
  rejectExtra(rest);
  const record = requireRecord(id);
  const done = await inBrowser({ action: pinned ? "pin" : "unpin", id: record.id });
  if (done === undefined) updateExtension(record.id, { pinned });
  // fixme: placeholder copy
  out(`${pinned ? "pinned" : "unpinned"} ${record.name}`);
  return 0;
}

async function reloadCommand(args: string[]): Promise<number> {
  const [id, ...rest] = args;
  rejectExtra(rest);
  if (id) requireRecord(id);
  const result = (await inBrowser({ action: "reload", id })) as { reloaded: string[]; failed: Record<string, string[]> } | undefined;
  if (result === undefined) {
    // fixme: placeholder copy
    out("no browser is running, so there is nothing to reload");
    return 0;
  }
  for (const reloaded of result.reloaded) {
    const record = getExtension(reloaded);
    const errors = result.failed[reloaded];
    if (errors) {
      // fixme: placeholder copy
      out(`${record?.name ?? reloaded} failed to load:`);
      for (const error of errors) out(`  ${error}`);
      // fixme: placeholder copy
    } else out(`reloaded ${record?.name ?? reloaded}`);
  }
  // fixme: placeholder copy
  if (result.reloaded.length === 0) out("no unpacked extensions to reload");
  return Object.keys(result.failed).length > 0 ? 1 : 0;
}

function friendly(error: unknown): string {
  if (error instanceof ManifestError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export async function extensionsCommand(args: string[]): Promise<number> {
  const [action, ...rest] = args;
  try {
    switch (action) {
      case "list":
        return await listCommand(rest);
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
