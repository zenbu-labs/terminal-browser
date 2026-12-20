import { api, backLink, h, icon as glyph, mount } from "./dom.js";

// fixme: placeholder copy
const COPY = {
  back: "Extensions",
  title: "Import extensions",
  searching: "Searching…",
  noBrowsers: "No browsers found",
  nothing: "Nothing to import",
  import: "Import",
  installing: "Installing…",
  cancel: "Cancel",
  done: "Done",
  alreadyInstalled: "Already installed",
  offIn: (browser) => `Off in ${browser}`,
  unpacked: "Unpacked",
  not_on_store: "Not on the Chrome Web Store",
  installed: "Installed",
  installedOff: "Installed, off",
  failed: "Couldn't install",
  skipped: "Skipped",
  needsApproval: "Needs approval",
};

// pick → install → done. Install goes through the chosen rows one at a time;
// Cancel lets the current one finish and skips the rest.
const imports = {
  phase: "loading",
  browsers: [],
  browser: null,
  profile: null,
  selected: new Set(),
  progress: new Map(),
  stopping: false,
  error: "",
};

function currentBrowser() {
  return imports.browsers.find((candidate) => candidate.key === imports.browser) ?? null;
}

function currentProfile() {
  return currentBrowser()?.profiles.find((candidate) => candidate.key === imports.profile) ?? null;
}

// Profiles with nothing left to import are hidden.
function shownProfiles(browser) {
  return browser.profiles.filter((profile) => profile.items.some((item) => item.status === "ready"));
}

function chooseSource(browserKey, profileKey) {
  const browser = imports.browsers.find((candidate) => candidate.key === browserKey);
  if (!browser) return;
  const profiles = shownProfiles(browser);
  const profile = profiles.find((candidate) => candidate.key === profileKey) ?? profiles[0] ?? null;
  imports.browser = browser.key;
  imports.profile = profile?.key ?? null;
  imports.selected = new Set(profile ? profile.items.filter((item) => item.status === "ready").map((item) => item.id) : []);
}

async function loadImports() {
  try {
    imports.browsers = await api.importFind();
    const browser = imports.browsers.find((candidate) => shownProfiles(candidate).length > 0) ?? imports.browsers[0];
    if (browser) chooseSource(browser.key);
    imports.phase = "pick";
  } catch (error) {
    imports.error = error.message;
  }
  render();
}

function icon(item) {
  return item.icon
    ? h("img", { class: "icon", src: item.icon, alt: "", width: 24, height: 24 })
    : h("span", { class: "icon blank" });
}

function chips(options, selected, onPick, least = 2) {
  if (options.length < least) return null;
  return h(
    "div",
    { class: "chips" },
    options.map((option) =>
      h("button", {
        "aria-pressed": option.key === selected ? "true" : "false",
        disabled: imports.phase !== "pick",
        onclick: () => onPick(option.key),
      }, option.name),
    ),
  );
}

function spinner() {
  const svg = glyph("loader-circle");
  svg.classList.add("spinner");
  return svg;
}

function progressStatus(item, progress) {
  if (progress.state === "failed") {
    const text = `${COPY.failed}: ${progress.error}`;
    return h("span", { class: "error clip import-status", title: text }, text);
  }
  if (progress.state === "installing") return h("span", { class: "muted import-status" }, spinner());
  if (progress.state === "queued") return h("span", { class: "muted import-status" });
  if (progress.state === "needsApproval") {
    return h("button", { class: "link clip import-status", onclick: () => approveImport(item, progress) }, COPY.needsApproval);
  }
  const text = progress.state === "installed" ? (progress.enabled ? COPY.installed : COPY.installedOff) : COPY[progress.state];
  return h("span", { class: "muted clip import-status" }, text);
}

function itemStatus(item) {
  const progress = imports.progress.get(item.id);
  if (progress) return progressStatus(item, progress);
  let text = item.enabled ? "" : COPY.offIn(currentBrowser()?.name ?? "");
  if (item.status === "installed") text = COPY.alreadyInstalled;
  else if (item.status === "unavailable") text = COPY[item.reason];
  return h("span", { class: "muted clip import-status" }, text);
}

function itemRow(item) {
  const ready = item.status === "ready";
  return h(
    "li",
    { class: "item" },
    h(
      "label",
      { class: `row${ready ? "" : " unavailable"}` },
      h("input", {
        type: "checkbox",
        checked: ready && imports.selected.has(item.id),
        disabled: !ready || imports.phase !== "pick",
        onchange: (event) => {
          if (event.target.checked) imports.selected.add(item.id);
          else imports.selected.delete(item.id);
          render();
        },
      }),
      icon(item),
      h("span", { class: "grow clip" }, item.name),
      itemStatus(item),
    ),
  );
}

function importButton(count) {
  if (imports.phase === "done") {
    return h("button", { id: "import-start", class: "fixed-import", onclick: () => { location.href = "terminal-browser://extensions"; } }, COPY.done);
  }
  const installing = imports.phase === "install";
  return h("button", { id: "import-start", class: "fixed-import", disabled: installing || count === 0, onclick: startImport },
    installing ? COPY.installing : COPY.import);
}

// The page re-renders as each row finishes, which would drop a click whose press
// and release land on different renders, so Cancel acts on press.
function cancelButton() {
  return h("button", { class: "link quiet", onpointerdown: cancelImport, onclick: cancelImport }, COPY.cancel);
}

function importView() {
  const profile = currentProfile();
  const browser = currentBrowser();
  const count = profile ? profile.items.filter((item) => item.status === "ready" && imports.selected.has(item.id)).length : 0;
  return [
    h("p", null, backLink("terminal-browser://extensions", COPY.back)),
    h(
      "header",
      null,
      h("h1", null, COPY.title),
      imports.phase === "install" && !imports.stopping ? cancelButton() : null,
      importButton(count),
    ),
    imports.error ? h("p", { class: "error" }, imports.error) : null,
    imports.phase === "loading" ? h("p", { class: "empty" }, COPY.searching) : null,
    imports.phase !== "loading" && imports.browsers.length === 0 ? h("p", { class: "empty" }, COPY.noBrowsers) : null,
    chips(imports.browsers, imports.browser, (key) => {
      chooseSource(key);
      render();
    }, 1),
    browser ? chips(shownProfiles(browser), imports.profile, (key) => {
      chooseSource(browser.key, key);
      render();
    }) : null,
    browser && !profile ? h("p", { class: "empty" }, COPY.nothing) : null,
    profile && profile.items.length ? h("ul", { id: "import-items" }, profile.items.map(itemRow)) : null,
  ];
}

async function startImport() {
  const browser = currentBrowser();
  const profile = currentProfile();
  if (!browser || !profile) return;
  const chosen = profile.items.filter((item) => item.status === "ready" && imports.selected.has(item.id));
  imports.phase = "install";
  imports.stopping = false;
  imports.error = "";
  imports.progress = new Map(chosen.map((item) => [item.id, { state: "queued", error: "" }]));
  render();
  try {
    await api.importStart(browser.key, profile.key, chosen.map((item) => item.id));
  } catch (error) {
    imports.error = error.message;
    imports.phase = "pick";
    imports.progress = new Map();
    render();
    return;
  }
  for (const item of chosen) {
    if (imports.stopping) break;
    const progress = imports.progress.get(item.id);
    progress.state = "installing";
    render();
    try {
      const result = await api.importInstall(browser.key, profile.key, item.id);
      progress.state = result.needsApproval ? "needsApproval" : "installed";
      progress.enabled = result.enabled;
    } catch (error) {
      progress.state = "failed";
      progress.error = error.message;
    }
    render();
  }
  imports.phase = "done";
  render();
}

async function approveImport(item, progress) {
  try {
    if (!(await api.setEnabled(item.id, true))) return;
    progress.state = "installed";
    progress.enabled = true;
  } catch (error) {
    progress.state = "failed";
    progress.error = error.message;
  }
  render();
}

function cancelImport() {
  imports.stopping = true;
  for (const progress of imports.progress.values()) {
    if (progress.state === "queued") progress.state = "skipped";
  }
  render();
}

function render() {
  mount(importView());
}

export function startImportPage() {
  render();
  loadImports();
}
