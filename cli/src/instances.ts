import { callerTty } from "@zenbu-labs/pixel/terminal";
import type { Direction, Pane, PaneDetails, Terminal } from "@zenbu-labs/pixel/terminal";

import { control, WHERE_TIMEOUT_MS } from "./control";
import { instances } from "./registry";
import type { InstanceRecord } from "./registry";

export interface TabTarget {
  id: number;
  url: string;
  title: string;
  active: boolean;
  targetId: string | null;
  key?: string | null;
  app?: { name: string | null; id: string } | null;
  timeOrigin?: number | null;
}

export interface Browser extends InstanceRecord {
  pane: string | null;
  paneTab: string | null;
  inCurrentTab: boolean;
}

export function recordKey(record: InstanceRecord): string {
  return record.key ?? String(record.pid);
}

export interface Where {
  terminal: string | null;
  tab: string | null;
  pane: string | null;
}

export async function asked(records: InstanceRecord[]): Promise<Map<string, Where>> {
  const answers = await Promise.all(
    records.map(async (record) => {
      const where = await control(record.socket, { cmd: "where" }, WHERE_TIMEOUT_MS).catch(() => null);
      return [recordKey(record), where as Where | null] as const;
    }),
  );
  return new Map(
    answers.filter((entry): entry is [string, Where] => entry[1] !== null),
  );
}

export function locate(
  records: InstanceRecord[],
  current: Pane | null,
  terminalName: string | null,
  answers: Map<string, Where> = new Map(),
  livePanes: Map<string, PaneDetails> | null = null,
): Browser[] {
  return records.map((record) => {
    const said = answers.get(recordKey(record));
    const claimed = said?.terminal === terminalName ? said : null;
    const live = claimed?.pane ? livePanes?.get(claimed.pane) : undefined;
    const sameTty = !live?.tty || !record.tty || live.tty === record.tty;
    const pane = claimed?.pane && (!livePanes || (live && sameTty)) ? claimed.pane : null;
    const paneTab = pane ? (live?.tab ?? claimed?.tab ?? null) : null;
    return {
      ...record,
      pane,
      paneTab,
      inCurrentTab: !!paneTab && !!current && paneTab === current.tab,
    };
  });
}

export function reusable(
  found: Browser[],
  direction: Direction | null,
  tty: string | null,
): Browser | undefined {
  const here = found.filter((browser) => browser.inCurrentTab);
  const candidates = direction ? here.filter((browser) => browser.splitDir === direction) : here;
  return candidates.find((browser) => tty !== null && browser.parentTty === tty) ?? candidates[0];
}

export async function browsers(terminal: Terminal | null): Promise<Browser[]> {
  const current = (await terminal?.getCurrentPane?.({ tty: callerTty().path, cwd: process.cwd() })) ?? null;
  const records = await instances();
  const answers = await asked(records);
  return locate(records, current, terminal?.name ?? null, answers, await livePanes(terminal, answers));
}

async function livePanes(terminal: Terminal | null, answers: Map<string, Where>): Promise<Map<string, PaneDetails> | null> {
  if (!terminal?.listPanes || answers.size === 0) return null;
  const panes = await terminal.listPanes().catch(() => null);
  if (!panes) return null;
  const byId = new Map<string, PaneDetails>();
  for (const pane of panes) if (!byId.has(pane.id)) byId.set(pane.id, pane);
  return byId;
}

export async function targets(browser: Browser): Promise<TabTarget[]> {
  const reply = (await control(browser.socket, { cmd: "targets" })) as { tabs?: TabTarget[] };
  return reply.tabs ?? [];
}

export function describe(browser: Browser): string {
  const where = browser.pane ? `${browser.paneTab}:${browser.pane}` : "no pane";
  return `${recordKey(browser)} (${where}) ${browser.url}`;
}

