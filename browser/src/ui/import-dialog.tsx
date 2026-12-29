import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Box, Path, Text } from "@zenbu-labs/pixel";
import type { Rect } from "@zenbu-labs/pixel";
import type { ImportFailure } from "../import";
import { CheckRow, checkSize, RowLayout } from "./check-row";
import { DialogButton } from "./clear-data-dialog";
import { arcPath, Icon } from "./icons";
import { Backdrop } from "./modals";
import { Dropdown, DropdownMenu } from "./settings/dropdown";
import { ScrollPane } from "./settings/scroll-pane";
import { mix } from "./theme";
import type { Theme } from "./theme";
import type {
  ChromeActions,
  ChromeLayout,
  ImportBlocked,
  ImportExtensionsView,
  ImportExtensionView,
  ImportLoginsView,
  ImportStep,
  ImportView,
} from "./types";

const COPY = {
  title: "Import from browser",
  browser: "Browser",
  profile: "Profile",
  empty: "No other browsers were found.",
  logins: "Logins",
  extensions: "Extensions",
  sites: (count: number) => `${count} ${count === 1 ? "site" : "sites"}`,
  notImported: "Not imported",
  counted: (count: number, total: number) => `${count} of ${total}`,
  offIn: (browser: string) => `Off in ${browser.replace(/^(Google|Microsoft) /, "")}`,
  cancel: "Cancel",
  close: "Close",
  confirm: "Import",
  stop: "Stop",
  stopping: "Stopping…",
  hide: "Hide",
  done: "Done",
  retry: "Try again",
  openSettings: "Open System Settings",
};

const BLOCKED: Record<ImportBlocked, (browser: string) => string> = {
  unsupported: (browser) => `Not available from ${browser}`,
  none: () => "None in this profile",
  installed: () => "All already installed",
};

const UNAVAILABLE: Record<NonNullable<ImportExtensionView["blocked"]>, string> = {
  installed: "Already installed",
  unpacked: "Unpacked",
  not_on_store: "Not on the Chrome Web Store",
};

const STEPS: Record<ImportStep, string> = {
  queued: "",
  working: "",
  done: "Installed",
  off: "Installed, off",
  skipped: "Skipped",
  approval: "Needs approval",
  // fixme: placeholder copy
  failed: "Couldn't install",
};

const KEY_STORE = process.platform === "darwin" ? "Keychain" : "keyring";

const FAILURES: Record<ImportFailure | "unknown", string> = {
  fullDiskAccess:
    "Reading Safari needs Full Disk Access. Turn it on for terminal-browser (or the terminal it runs in), then try again.",
  keyDenied: `${KEY_STORE} access was denied, so logins weren't imported. Try again and allow it when asked.`,
  keyMissing: `This browser's encryption key isn't in your ${KEY_STORE}, so its cookies can't be read.`,
  keyUnavailable: `The ${KEY_STORE} couldn't be reached right now.`,
  // fixme: placeholder copy
  wrongKey: `The cookies couldn't be decrypted with this browser's ${KEY_STORE} key. No logins were imported.`,
  unreadable: "This profile's cookies couldn't be read.",
  busy: "The browser is writing its cookies right now. Try again in a moment.",
  // fixme: placeholder copy
  unknown: "Something went wrong. No logins were imported.",
};

const LIST_HEIGHT_REMS = 14.5;
const LIST_ROW_REMS = 1.95;

type MenuKey = "browser" | "profile";

export function ImportDialog({
  view,
  actions,
  layout,
  theme,
}: {
  view: ImportView;
  actions: ChromeActions;
  layout: ChromeLayout;
  theme: Theme;
}) {
  const rem = layout.rem;
  const [menu, setMenu] = useState<{ key: MenuKey; rect: Rect } | null>(null);
  const width = Math.min(rem * 30, layout.width - rem * 2);
  const fieldWidth = width - rem * 2.4;
  const empty = view.browsers.length === 0;
  const top = layout.toolbarHeight + rem * 0.9;
  const picking = view.phase === "pick";
  const browserName = view.browsers.find((browser) => browser.value === view.browser)?.name ?? "";
  const openMenu = (key: MenuKey) => (rect: Rect) => {
    if (picking) setMenu({ key, rect });
  };
  const menuChoices = menu?.key === "browser" ? view.browsers : view.profiles;
  return (
    <>
      <Backdrop layout={layout} onClose={actions.importClose} />
      <Box
        style={{
          position: "absolute",
          inset: { top, left: Math.round((layout.width - width) / 2) },
          width,
          maxHeight: Math.max(0, layout.height - top - rem * 0.9),
          flexDirection: "column",
          gap: rem * 0.9,
          padding: { left: rem * 1.2, right: rem * 1.2, top: rem * 1, bottom: rem * 1.1 },
          background: theme.overlay,
          border: { width: 1, color: theme.fieldBorder },
        }}
        onClick={() => {}}
      >
        <Box style={{ alignItems: "center", gap: rem * 0.5, flexShrink: 0 }}>
          <Text
            style={{ flexGrow: 1, flexBasis: 0, fontSize: rem * 1.15, color: theme.fg, wrap: false, selectable: false }}
          >
            {COPY.title}
          </Text>
          <Box
            style={{
              width: rem * 1.5,
              height: rem * 1.5,
              alignItems: "center",
              justifyContent: "center",
              hoverBackground: theme.hover,
              flexShrink: 0,
            }}
            onClick={actions.importClose}
          >
            <Icon icon="close" size={rem * 1} color={theme.fg} />
          </Box>
        </Box>
        {empty ? (
          <Text style={{ fontSize: rem * 0.95, color: theme.muted, selectable: false }}>{COPY.empty}</Text>
        ) : (
          <>
            <Field label={COPY.browser} rem={rem} theme={theme}>
              <Dropdown
                choices={view.browsers}
                value={view.browser ?? ""}
                open={menu?.key === "browser"}
                width={fieldWidth}
                rem={rem}
                theme={theme}
                onOpen={openMenu("browser")}
              />
            </Field>
            {view.profiles.length > 1 && (
              <Field label={COPY.profile} rem={rem} theme={theme}>
                <Dropdown
                  choices={view.profiles}
                  value={view.profile ?? ""}
                  open={menu?.key === "profile"}
                  width={fieldWidth}
                  rem={rem}
                  theme={theme}
                  onOpen={openMenu("profile")}
                />
              </Field>
            )}
            <Box style={{ flexDirection: "column", gap: rem * 0.2, flexShrink: 1 }}>
              {picking ? (
                <LoginsChoice view={view.logins} browser={browserName} rem={rem} theme={theme} onToggle={actions.importToggleLogins} />
              ) : (
                <LoginsProgress view={view.logins} rem={rem} theme={theme} />
              )}
              {view.extensions && (
                <Extensions view={view.extensions} picking={picking} browser={browserName} actions={actions} rem={rem} theme={theme} />
              )}
            </Box>
          </>
        )}
        {view.failure && (
          <Box
            style={{
              flexDirection: "column",
              flexShrink: 0,
              gap: rem * 0.6,
              padding: { left: rem * 0.8, right: rem * 0.8, top: rem * 0.6, bottom: rem * 0.6 },
              background: mix(theme.overlay, theme.red, 0.14),
            }}
          >
            <Text style={{ fontSize: rem * 0.88, color: theme.fg, selectable: false }}>{FAILURES[view.failure]}</Text>
            {view.failure === "fullDiskAccess" && (
              <Box style={{ justifyContent: "start" }}>
                <DialogButton
                  label={COPY.openSettings}
                  tone="neutral"
                  enabled
                  rem={rem}
                  theme={theme}
                  onClick={actions.importOpenPrivacySettings}
                />
              </Box>
            )}
          </Box>
        )}
        <Box style={{ justifyContent: "end", gap: rem * 0.6, flexShrink: 0 }}>
          <Buttons view={view} actions={actions} rem={rem} theme={theme} />
        </Box>
      </Box>
      {menu && (
        <DropdownMenu
          choices={menuChoices}
          value={(menu.key === "browser" ? view.browser : view.profile) ?? ""}
          rect={menu.rect}
          bounds={{ width: layout.width, height: layout.height }}
          rem={rem}
          theme={theme}
          onPick={(value) => {
            setMenu(null);
            if (menu.key === "browser") actions.importPickBrowser(value);
            else actions.importPickProfile(value);
          }}
          onDismiss={() => setMenu(null)}
        />
      )}
    </>
  );
}

function Field({
  label,
  rem,
  theme,
  children,
}: {
  label: string;
  rem: number;
  theme: Theme;
  children: ReactNode;
}) {
  return (
    <Box style={{ flexDirection: "column", gap: rem * 0.35, flexShrink: 0 }}>
      <Text style={{ fontSize: rem * 0.85, color: theme.muted, wrap: false, selectable: false }}>{label}</Text>
      {children}
    </Box>
  );
}

function Buttons({ view, actions, rem, theme }: { view: ImportView; actions: ChromeActions; rem: number; theme: Theme }) {
  const button = (label: string, onClick: () => void, tone: "neutral" | "primary" = "neutral", enabled = true) => (
    <DialogButton key={label} label={label} tone={tone} enabled={enabled} rem={rem} theme={theme} onClick={onClick} />
  );
  if (view.browsers.length === 0) return button(COPY.close, actions.importClose);
  if (view.phase === "pick") {
    return (
      <>
        {button(COPY.cancel, actions.importClose)}
        {button(COPY.confirm, actions.importStart, "primary", view.canStart)}
      </>
    );
  }
  if (view.phase === "running") {
    return (
      <>
        {view.stop && button(view.stop === "stopping" ? COPY.stopping : COPY.stop, actions.importStop, "neutral", view.stop === "available")}
        {button(COPY.hide, actions.importClose)}
      </>
    );
  }
  return (
    <>
      {view.failure && button(COPY.retry, actions.importRetryLogins)}
      {button(COPY.done, actions.importClose, "primary")}
    </>
  );
}

function LoginsChoice({
  view,
  browser,
  rem,
  theme,
  onToggle,
}: {
  view: ImportLoginsView;
  browser: string;
  rem: number;
  theme: Theme;
  onToggle(): void;
}) {
  return (
    <CheckRow label={COPY.logins} checked={view.checked} enabled={!view.blocked} rem={rem} theme={theme} onToggle={onToggle}>
      {view.blocked && <Note text={BLOCKED[view.blocked](browser)} dimmed rem={rem} theme={theme} />}
    </CheckRow>
  );
}

function LoginsProgress({ view, rem, theme }: { view: ImportLoginsView; rem: number; theme: Theme }) {
  if (!view.step) return null;
  const note = view.step === "done" ? COPY.sites(view.sites) : view.step === "failed" ? COPY.notImported : "";
  return (
    <RowLayout label={COPY.logins} mark={<StepMark step={view.step} rem={rem} theme={theme} />} rem={rem} theme={theme}>
      <Note text={note} rem={rem} theme={theme} />
    </RowLayout>
  );
}

function groupStep(rows: ImportExtensionView[]): ImportStep {
  const has = (step: ImportStep) => rows.some((row) => row.step === step);
  if (has("working")) return "working";
  if (has("queued")) return "queued";
  if (has("approval")) return "approval";
  if (has("failed")) return "failed";
  return has("done") || has("off") ? "done" : "skipped";
}

function Extensions({
  view,
  picking,
  browser,
  actions,
  rem,
  theme,
}: {
  view: ImportExtensionsView;
  picking: boolean;
  browser: string;
  actions: ChromeActions;
  rem: number;
  theme: Theme;
}) {
  if (!picking && view.rows.length === 0) return null;
  const working = view.rows.findIndex((row) => row.step === "working");
  const rowHeight = rem * LIST_ROW_REMS;
  return (
    <>
      {picking ? (
        <CheckRow
          label={COPY.extensions}
          checked={view.checked}
          enabled={!view.blocked && view.total > 0}
          rem={rem}
          theme={theme}
          onToggle={actions.importToggleExtensions}
        >
          {view.blocked ? (
            <Note text={BLOCKED[view.blocked](browser)} dimmed rem={rem} theme={theme} />
          ) : (
            <CountButton view={view} rem={rem} theme={theme} onClick={actions.importToggleList} />
          )}
        </CheckRow>
      ) : (
        <RowLayout
          label={COPY.extensions}
          mark={<StepMark step={groupStep(view.rows)} rem={rem} theme={theme} />}
          rem={rem}
          theme={theme}
        >
          <Note text={COPY.counted(view.selected, view.total)} rem={rem} theme={theme} />
        </RowLayout>
      )}
      {view.open && (
        <Box
          style={{
            flexShrink: 1,
            maxHeight: rem * LIST_HEIGHT_REMS,
            margin: { left: rem * 1.8 },
            gap: rem * 0.4,
          }}
        >
          <Box style={{ width: 1, background: theme.fieldBorder, flexShrink: 0 }} />
          <ScrollPane
            rem={rem}
            resetKey={picking ? 0 : 1}
            showOffset={working < 0 ? undefined : (working - 3) * rowHeight}
            style={{ flexGrow: 1, flexBasis: 0, flexDirection: "column" }}
          >
            {view.rows.map((row) => (
              <ExtensionRow key={row.id} row={row} browser={browser} actions={actions} rem={rem} theme={theme} />
            ))}
          </ScrollPane>
        </Box>
      )}
    </>
  );
}

function ExtensionRow({
  row,
  browser,
  actions,
  rem,
  theme,
}: {
  row: ImportExtensionView;
  browser: string;
  actions: ChromeActions;
  rem: number;
  theme: Theme;
}) {
  if (row.step === null) {
    const note = row.blocked ? UNAVAILABLE[row.blocked] : row.off ? COPY.offIn(browser) : "";
    return (
      <CheckRow
        label={row.name}
        checked={row.checked}
        enabled={!row.blocked}
        icon={row.icon}
        small
        rem={rem}
        theme={theme}
        onToggle={() => actions.importToggleExtension(row.id)}
      >
        <Note text={note} dimmed={row.blocked !== null} rem={rem} theme={theme} />
      </CheckRow>
    );
  }
  return (
    <RowLayout
      label={row.name}
      mark={<StepMark step={row.step} rem={rem} theme={theme} />}
      icon={row.icon}
      small
      rem={rem}
      theme={theme}
      onClick={row.step === "approval" ? () => actions.importApprove(row.id) : undefined}
    >
      <Note text={row.error ?? STEPS[row.step]} color={row.step === "approval" ? theme.accent : undefined} rem={rem} theme={theme} />
    </RowLayout>
  );
}

function CountButton({ view, rem, theme, onClick }: { view: ImportExtensionsView; rem: number; theme: Theme; onClick(): void }) {
  const total = view.total || view.rows.length;
  return (
    <Box
      style={{
        alignItems: "center",
        gap: rem * 0.4,
        padding: { left: rem * 0.4, right: rem * 0.4, top: rem * 0.15, bottom: rem * 0.15 },
        hoverBackground: theme.hoverStrong,
        flexShrink: 0,
      }}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      <Text style={{ fontSize: rem * 0.85, color: theme.muted, wrap: false, selectable: false }}>
        {view.selected === total ? String(total) : COPY.counted(view.selected, total)}
      </Text>
      <Icon icon={view.open ? "up" : "down"} size={rem * 0.75} color={theme.muted} />
    </Box>
  );
}

function Note({
  text,
  dimmed = false,
  color,
  rem,
  theme,
}: {
  text: string;
  dimmed?: boolean;
  color?: Theme["fg"];
  rem: number;
  theme: Theme;
}) {
  if (!text) return null;
  return (
    <Text
      style={{
        flexShrink: 0,
        maxWidth: rem * 15,
        fontSize: rem * 0.82,
        color: color ?? (dimmed ? theme.disabled : theme.muted),
        wrap: false,
        ellipsis: true,
        selectable: false,
      }}
    >
      {text}
    </Text>
  );
}

const MARKS: Record<Exclude<ImportStep, "working">, "tick" | "close" | "minus"> = {
  queued: "minus",
  done: "tick",
  off: "tick",
  skipped: "minus",
  approval: "minus",
  failed: "close",
};

function StepMark({ step, rem, theme }: { step: ImportStep; rem: number; theme: Theme }) {
  const size = checkSize(rem);
  const color = step === "done" || step === "off" ? theme.accent : step === "failed" ? theme.red : theme.muted;
  return (
    <Box style={{ width: size, height: size, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
      {step === "working" ? <Spinner size={size * 0.85} theme={theme} /> : <Icon icon={MARKS[step]} size={size * 0.8} color={color} />}
    </Box>
  );
}

const SPINNER_TICK_MS = 80;
const SPINNER_STEP_DEG = 36;

function Spinner({ size, theme }: { size: number; theme: Theme }) {
  const [angle, setAngle] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setAngle((current) => (current + SPINNER_STEP_DEG) % 360), SPINNER_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return (
    <Path
      d={arcPath(12, 12, 9, angle, angle + 280)}
      viewBox={24}
      stroke={{ width: 2.2, color: theme.muted, cap: "round", join: "round" }}
      style={{ width: size, height: size, flexShrink: 0 }}
    />
  );
}
