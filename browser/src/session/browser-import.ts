import path from "node:path";

import type { ImportBrowser, ImportItem, ImportProfile as ExtensionProfile } from "shared";

import type { ImportResult } from "../extensions/import";
import type { ImportProfile, ImportSource } from "../import";
import { ImportError } from "../import/cookie";
import type { ImportFailure } from "../import/cookie";
import type { ImportBlocked, ImportPhase, ImportStep, ImportView, ToastView } from "../ui/types";

export interface ExtensionImports {
  find(): Promise<ImportBrowser[]>;
  checkStore(items: ImportItem[]): Promise<void>;
  install(browser: string, profile: string, id: string): Promise<ImportResult>;
  enable(id: string): Promise<boolean>;
}

export interface ImportHost {
  findSources(): ImportSource[];
  importLogins(source: ImportSource, profile: ImportProfile): Promise<{ sites: number }>;
  browserIcon(source: ImportSource): Promise<string | null>;
  extensions(): ExtensionImports | null;
  canOpen(): boolean;
  opened(): void;
  closed(): void;
  requestRender(): void;
  toast(text: string, options?: { alert?: boolean; sticky?: boolean; action?: ToastView["action"] }): void;
  dismissToast(): void;
  reloadPage(): void;
}

export interface ProfileChoice {
  id: string;
  name: string;
  login: ImportProfile | null;
  extensions: ExtensionProfile | null;
}

export interface BrowserChoice {
  id: string;
  name: string;
  source: ImportSource | null;
  profiles: ProfileChoice[];
}

interface ExtensionProgress {
  step: ImportStep;
  error: string | null;
}

interface ImportState {
  browsers: BrowserChoice[];
  browser: string | null;
  profile: string | null;
  icons: Map<string, string>;
  logins: boolean;
  extensions: boolean;
  selected: Set<string>;
  listOpen: boolean;
  storeChecked: Set<ExtensionProfile>;
  phase: ImportPhase;
  stopping: boolean;
  loginStep: ImportStep | null;
  sites: number;
  failure: ImportFailure | "unknown" | null;
  progress: Map<string, ExtensionProgress>;
}

const FINISHED_STEPS: ReadonlySet<ImportStep> = new Set(["done", "off", "skipped", "approval", "failed"]);

function holdsCookies(extensions: ExtensionProfile, login: ImportProfile): boolean {
  const dir = path.dirname(login.cookies);
  return dir === extensions.dir || path.dirname(dir) === extensions.dir;
}

function mergeProfiles(logins: ImportProfile[], extensions: ExtensionProfile[]): ProfileChoice[] {
  const unmatched = new Set(extensions);
  const choices = logins.map((login): ProfileChoice => {
    const match = extensions.find((profile) => holdsCookies(profile, login)) ?? null;
    if (match) unmatched.delete(match);
    return { id: login.id, name: login.name, login, extensions: match };
  });
  return [...choices, ...[...unmatched].map((profile) => ({ id: `extensions:${profile.key}`, name: profile.name, login: null, extensions: profile }))];
}

export function mergeBrowsers(sources: ImportSource[], browsers: ImportBrowser[]): BrowserChoice[] {
  const withLogins = sources.map((source) => ({
    id: source.browser.id,
    name: source.browser.name,
    source,
    profiles: mergeProfiles(source.profiles, browsers.find((browser) => browser.key === source.browser.id)?.profiles ?? []),
  }));
  const known = new Set(withLogins.map((browser) => browser.id));
  const withoutLogins = browsers
    .filter((browser) => !known.has(browser.key))
    .map((browser) => ({ id: browser.key, name: browser.name, source: null, profiles: mergeProfiles([], browser.profiles) }));
  return [...withLogins, ...withoutLogins];
}

function readyItems(profile: ProfileChoice | null): ImportItem[] {
  return (profile?.extensions?.items ?? []).filter((item) => item.status === "ready");
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export class BrowserImport {
  private state: ImportState | null = null;
  private shown = false;
  private opening = false;

  constructor(private readonly host: ImportHost) {}

  get visible(): boolean {
    return this.shown;
  }

  async open(only: "extensions" | null = null) {
    if (this.shown || this.opening || !this.host.canOpen()) return;
    if (this.state) {
      this.show();
      return;
    }
    this.opening = true;
    const browsers = await this.findBrowsers().finally(() => {
      this.opening = false;
    });
    if (!this.host.canOpen()) return;
    const extensionsOnly = only === "extensions";
    const state: ImportState = {
      browsers,
      browser: null,
      profile: null,
      icons: new Map(),
      logins: !extensionsOnly,
      extensions: true,
      selected: new Set(),
      listOpen: extensionsOnly,
      storeChecked: new Set(),
      phase: "pick",
      stopping: false,
      loginStep: null,
      sites: 0,
      failure: null,
      progress: new Map(),
    };
    this.state = state;
    const withExtensions = browsers.find((browser) => browser.profiles.some((profile) => readyItems(profile).length > 0));
    const first = (extensionsOnly ? withExtensions : undefined) ?? browsers[0];
    if (first) {
      const profile = extensionsOnly ? first.profiles.find((candidate) => readyItems(candidate).length > 0) : undefined;
      this.select(state, first, profile ?? first.profiles[0]);
    }
    this.show();
    for (const { id, source } of browsers) {
      if (!source) continue;
      void this.host.browserIcon(source).then((icon) => {
        if (!icon || this.state !== state) return;
        state.icons.set(id, icon);
        this.host.requestRender();
      });
    }
  }

  private async findBrowsers(): Promise<BrowserChoice[]> {
    const extensions = await this.host.extensions()?.find();
    return mergeBrowsers(this.host.findSources(), extensions ?? []);
  }

  private show() {
    this.shown = true;
    this.host.dismissToast();
    this.host.opened();
    this.host.requestRender();
  }

  private hide() {
    if (!this.shown) return;
    this.shown = false;
    this.host.closed();
    this.host.requestRender();
  }

  detach() {
    this.shown = false;
    if (this.state?.phase !== "running") this.state = null;
  }

  private browserOf(state: ImportState): BrowserChoice | null {
    return state.browsers.find((browser) => browser.id === state.browser) ?? null;
  }

  private profileOf(state: ImportState): ProfileChoice | null {
    return this.browserOf(state)?.profiles.find((profile) => profile.id === state.profile) ?? null;
  }

  private chosenItems(state: ImportState): ImportItem[] {
    if (!state.extensions) return [];
    return readyItems(this.profileOf(state)).filter((item) => state.selected.has(item.id));
  }

  private loginsChosen(state: ImportState): boolean {
    return state.logins && Boolean(this.profileOf(state)?.login);
  }

  private select(state: ImportState, browser: BrowserChoice, profile: ProfileChoice) {
    state.browser = browser.id;
    state.profile = profile.id;
    state.selected = new Set(readyItems(profile).map((item) => item.id));
    if (state.listOpen) void this.checkStore(state);
  }

  private async checkStore(state: ImportState) {
    const profile = this.profileOf(state)?.extensions;
    const extensions = this.host.extensions();
    if (!profile || !extensions || state.storeChecked.has(profile)) return;
    state.storeChecked.add(profile);
    await extensions.checkStore(profile.items);
    if (this.state === state) this.host.requestRender();
  }

  private picking(): ImportState | null {
    return this.state?.phase === "pick" ? this.state : null;
  }

  pickBrowser(id: string) {
    const state = this.picking();
    const browser = state?.browsers.find((candidate) => candidate.id === id);
    if (!state || !browser) return;
    this.select(state, browser, browser.profiles[0]);
    this.host.requestRender();
  }

  pickProfile(id: string) {
    const state = this.picking();
    const browser = state && this.browserOf(state);
    const profile = browser?.profiles.find((candidate) => candidate.id === id);
    if (!state || !browser || !profile) return;
    this.select(state, browser, profile);
    this.host.requestRender();
  }

  toggleLogins() {
    const state = this.picking();
    if (!state) return;
    state.logins = !state.logins;
    this.host.requestRender();
  }

  toggleExtensions() {
    const state = this.picking();
    if (!state) return;
    state.extensions = !state.extensions;
    if (state.extensions && this.chosenItems(state).length === 0) {
      state.selected = new Set(readyItems(this.profileOf(state)).map((item) => item.id));
    }
    this.host.requestRender();
  }

  toggleExtension(id: string) {
    const state = this.picking();
    if (!state) return;
    if (!state.extensions) state.selected.clear();
    if (!state.selected.delete(id)) state.selected.add(id);
    state.extensions = true;
    state.extensions = this.chosenItems(state).length > 0;
    this.host.requestRender();
  }

  toggleList() {
    const state = this.picking();
    if (!state) return;
    state.listOpen = !state.listOpen;
    if (state.listOpen) void this.checkStore(state);
    this.host.requestRender();
  }

  confirm() {
    if (this.state?.phase === "pick") void this.start();
    else if (this.state?.phase === "finished") this.close();
  }

  async start() {
    const state = this.picking();
    if (!state) return;
    const items = this.chosenItems(state);
    const logins = this.loginsChosen(state);
    if (!logins && items.length === 0) return;
    state.progress = new Map(items.map((item) => [item.id, { step: "queued", error: null }]));
    await this.run(state, logins, items);
  }

  async retryLogins() {
    const state = this.state;
    if (!state || state.phase !== "finished" || !state.failure) return;
    if (state.failure === "fullDiskAccess" && (await this.newProfiles(state))) return;
    await this.run(state, true, []);
  }

  // Granting Full Disk Access also reveals Safari's named profiles, which were unreadable before;
  // when it does, show them and let the user pick instead of importing the old selection.
  private async newProfiles(state: ImportState): Promise<boolean> {
    const ids = (browsers: BrowserChoice[]) =>
      browsers.find((browser) => browser.id === state.browser)?.profiles.map((profile) => profile.id).join("\n");
    const browsers = await this.findBrowsers();
    if (this.state !== state || state.phase !== "finished") return true;
    if (ids(browsers) === ids(state.browsers)) return false;
    state.browsers = browsers;
    state.phase = "pick";
    state.failure = null;
    state.loginStep = null;
    this.host.requestRender();
    return true;
  }

  private async run(state: ImportState, logins: boolean, items: ImportItem[]) {
    const browser = this.browserOf(state);
    const profile = this.profileOf(state);
    if (!browser || !profile) return;
    state.phase = "running";
    state.stopping = false;
    state.failure = null;
    if (logins) await this.importLogins(state, browser, profile);
    for (const item of items) await this.importExtension(state, browser, profile, item);
    state.phase = "finished";
    state.stopping = false;
    this.settle(state);
  }

  private async importLogins(state: ImportState, browser: BrowserChoice, profile: ProfileChoice) {
    if (!browser.source || !profile.login) return;
    state.loginStep = "working";
    this.host.requestRender();
    try {
      state.sites = (await this.host.importLogins(browser.source, profile.login)).sites;
      state.loginStep = "done";
    } catch (error) {
      state.loginStep = "failed";
      state.failure = error instanceof ImportError ? error.failure : "unknown";
    }
    this.host.requestRender();
  }

  private async importExtension(state: ImportState, browser: BrowserChoice, profile: ProfileChoice, item: ImportItem) {
    const progress = state.progress.get(item.id);
    const extensions = this.host.extensions();
    if (!progress || progress.step !== "queued" || !extensions || !profile.extensions) return;
    progress.step = "working";
    this.host.requestRender();
    try {
      const installed = await extensions.install(browser.id, profile.extensions.key, item.id);
      progress.step = installed.needsApproval ? "approval" : installed.enabled ? "done" : "off";
    } catch (error) {
      progress.step = "failed";
      progress.error = error instanceof Error ? error.message : String(error);
    }
    this.host.requestRender();
  }

  stop() {
    const state = this.state;
    if (state?.phase !== "running") return;
    state.stopping = true;
    for (const progress of state.progress.values()) if (progress.step === "queued") progress.step = "skipped";
    this.host.requestRender();
  }

  async approve(id: string) {
    const state = this.state;
    const progress = state?.progress.get(id);
    const extensions = this.host.extensions();
    if (!state || !extensions || progress?.step !== "approval") return;
    try {
      if (!(await extensions.enable(id))) return;
      progress.step = "done";
    } catch (error) {
      progress.step = "failed";
      progress.error = error instanceof Error ? error.message : String(error);
    }
    if (this.state !== state) return;
    if (state.phase === "finished") this.settle(state);
    else this.host.requestRender();
  }

  close() {
    const state = this.state;
    if (!state || !this.shown) return;
    if (state.phase === "running") {
      this.hide();
      const name = this.browserOf(state)?.name ?? "";
      this.host.toast(`Importing from ${name}…`, { sticky: true, action: { label: "Show", run: () => void this.open() } });
      return;
    }
    this.state = null;
    this.hide();
    if (state.phase === "finished") this.summarize(state);
  }

  private stepCount(state: ImportState, ...steps: ImportStep[]): number {
    return [...state.progress.values()].filter((progress) => steps.includes(progress.step)).length;
  }

  private settle(state: ImportState) {
    const approvals = this.stepCount(state, "approval");
    const failed = this.stepCount(state, "failed");
    if (!state.failure && approvals === 0 && failed === 0) {
      this.state = null;
      this.hide();
      this.host.dismissToast();
      this.summarize(state);
      return;
    }
    if (this.shown) {
      this.host.requestRender();
      return;
    }
    const action = { label: "Review", run: () => void this.open() };
    if (state.failure) {
      // fixme: placeholder copy
      this.host.toast("Logins weren't imported", { alert: true, sticky: true, action });
    } else if (approvals > 0) {
      this.host.toast(`${plural(approvals, "extension")} ${approvals === 1 ? "needs" : "need"} approval`, { sticky: true, action });
    } else {
      // fixme: placeholder copy
      this.host.toast(`${plural(failed, "extension")} couldn't be installed`, { alert: true, sticky: true, action });
    }
  }

  private summarize(state: ImportState) {
    const name = this.browserOf(state)?.name ?? "";
    const installed = this.stepCount(state, "done", "off");
    const parts = [
      ...(state.sites > 0 ? [`logins for ${plural(state.sites, "site")}`] : []),
      ...(installed > 0 ? [plural(installed, "extension")] : []),
    ];
    if (parts.length > 0) {
      this.host.toast(`Imported ${parts.join(" and ")} from ${name}`, {
        action: { label: "Reload page", run: () => this.host.reloadPage() },
      });
    } else if (state.loginStep === "done") {
      // fixme: placeholder copy
      this.host.toast(`No logins to import from ${name}`, { alert: true });
    }
  }

  view(): ImportView | null {
    const state = this.state;
    if (!state || !this.shown) return null;
    const browser = this.browserOf(state);
    const profile = this.profileOf(state);
    const queued = this.stepCount(state, "queued") > 0;
    return {
      browsers: state.browsers.map(({ id, name }) => ({ value: id, name, logo: state.icons.get(id) ?? null })),
      browser: state.browser,
      profiles: (browser?.profiles ?? []).map(({ id, name }) => ({ value: id, name, logo: null })),
      profile: state.profile,
      phase: state.phase,
      canStart: this.loginsChosen(state) || this.chosenItems(state).length > 0,
      stop: state.phase !== "running" ? null : state.stopping ? "stopping" : queued ? "available" : null,
      logins: {
        checked: this.loginsChosen(state),
        blocked: !browser?.source ? "unsupported" : !profile?.login ? "none" : null,
        step: state.loginStep,
        sites: state.sites,
      },
      extensions: this.host.extensions() ? this.extensionsView(state, profile) : null,
      failure: state.failure,
    };
  }

  private extensionsView(state: ImportState, profile: ProfileChoice | null): ImportView["extensions"] {
    const items = profile?.extensions?.items ?? [];
    const blocked: ImportBlocked | null = !profile?.extensions
      ? "unsupported"
      : items.length === 0
        ? "none"
        : items.every((item) => item.status === "installed")
          ? "installed"
          : null;
    const rows = items
      .filter((item) => state.phase === "pick" || state.progress.has(item.id))
      .map((item) => {
        const progress = state.progress.get(item.id);
        return {
          id: item.id,
          name: item.name,
          icon: item.icon,
          checked: state.extensions && item.status === "ready" && state.selected.has(item.id),
          off: !item.enabled,
          blocked: item.status === "ready" ? null : item.status === "installed" ? ("installed" as const) : (item.reason ?? "not_on_store"),
          step: progress?.step ?? null,
          error: progress?.error ?? null,
        };
      });
    const picking = state.phase === "pick";
    return {
      checked: this.chosenItems(state).length > 0,
      blocked,
      open: picking ? state.listOpen && !blocked : rows.length > 0,
      selected: picking ? this.chosenItems(state).length : rows.filter((row) => row.step && FINISHED_STEPS.has(row.step)).length,
      total: picking ? readyItems(profile).length : rows.length,
      rows,
    };
  }
}
