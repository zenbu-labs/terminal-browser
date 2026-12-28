import { callerTty } from "@zenbu-labs/pixel/terminal";
import type { Terminal } from "@zenbu-labs/pixel/terminal";

import { browsers, recordKey, targets, whereIs } from "./instances";
import type { Browser, TabTarget } from "./instances";

interface Listed {
  key: string;
  pid: number;
  cdpPort: number | null;
  socket: string;
  tty: string | null;
  pane: { tab: string | null; pane: string | null };
  splitDir: Browser["splitDir"];
  parentTty: string | null;
  inCurrentTab: boolean;
  headless: boolean;
  attached: boolean;
  viewport: { width: number; height: number } | null;
  tabs: TabTarget[];
}

async function collect(list: Browser[]): Promise<(Listed & { where: string })[]> {
  return Promise.all(
    list.map(async (browser) => ({
      key: recordKey(browser),
      where: whereIs(browser),
      pid: browser.pid,
      cdpPort: browser.cdpPort,
      socket: browser.socket,
      tty: browser.tty,
      pane: { tab: browser.paneTab, pane: browser.pane },
      splitDir: browser.splitDir,
      parentTty: browser.parentTty,
      inCurrentTab: browser.inCurrentTab,
      headless: browser.headless,
      attached: browser.attached,
      viewport: browser.viewport,
      tabs: await targets(browser).catch(() => []),
    })),
  );
}

function render(list: (Listed & { where: string })[]): string {
  if (list.length === 0) return "no terminal browsers running\n";
  const lines: string[] = [];
  for (const browser of list) {
    lines.push(`${browser.key}  ${browser.where}${browser.inCurrentTab ? "  (this tab)" : ""}`);
    for (const tab of browser.tabs) {
      const mark = tab.active ? "*" : " ";
      const page = tab.title || tab.url;
      const label = tab.app ? `${tab.app.name ?? page} (app)` : page;
      lines.push(`  ${mark} ${tab.id}  ${label}`);
      lines.push(`      ${tab.url}`);
      lines.push(`      target ${tab.targetId ?? "pending"}`);
      if (tab.key) lines.push(`      key ${tab.key}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function lsCommand(terminal: Terminal | null, all: boolean, json: boolean) {
  const found = await browsers(terminal);
  const scoped = all ? found : found.filter((browser) => browser.inCurrentTab);
  const list = await collect(scoped);
  if (!json) {
    process.stdout.write(render(list));
    if (!all && found.length > list.length) {
      process.stdout.write(`\n${found.length - list.length} more elsewhere — terminal-browser ls --all\n`);
    }
    return;
  }
  const self = (await terminal?.getCurrentPane?.({ tty: callerTty().path, cwd: process.cwd() })) ?? null;
  process.stdout.write(
    `${JSON.stringify(
      { self: self ? { tab: self.tab, pane: self.id } : null, browsers: list.map(({ where: _where, ...listed }) => listed) },
      null,
      2,
    )}\n`,
  );
}
