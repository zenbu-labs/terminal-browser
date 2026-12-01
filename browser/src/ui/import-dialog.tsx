import { useState } from "react";
import { Box, Text } from "@zenbu-labs/pixel";
import type { Rect } from "@zenbu-labs/pixel";
import type { ImportFailure } from "../import";
import { DialogButton } from "./clear-data-dialog";
import { Icon } from "./icons";
import { Backdrop } from "./modals";
import { Dropdown, DropdownMenu } from "./settings/dropdown";
import { mix } from "./theme";
import type { Theme } from "./theme";
import type { ChromeActions, ChromeLayout, ImportView } from "./types";

const COPY = {
  title: "Import logins from another browser",
  browser: "Browser",
  profile: "Profile",
  empty: "No other browsers with saved sign-ins were found.",
  cancel: "Cancel",
  close: "Close",
  confirm: "Import",
  importing: "Importing…",
  openSettings: "Open System Settings",
};

const KEY_STORE = process.platform === "darwin" ? "Keychain" : "keyring";

const FAILURES: Record<ImportFailure | "unknown", string> = {
  fullDiskAccess:
    "Reading Safari needs Full Disk Access. Turn it on for terminal-browser (or the terminal it runs in), then try again.",
  keyDenied: `${KEY_STORE} access was denied. Try again and allow it when asked.`,
  keyMissing: `This browser's encryption key isn't in your ${KEY_STORE}, so its cookies can't be read.`,
  keyUnavailable: `The ${KEY_STORE} couldn't be reached right now.`,
  wrongKey: `The cookies couldn't be decrypted with this browser's ${KEY_STORE} key. Nothing was imported.`,
  unreadable: "This profile's cookies couldn't be read.",
  busy: "The browser is writing its cookies right now. Try again in a moment.",
  unknown: "Import failed. Nothing was changed.",
};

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
  const canConfirm = !empty && view.profile !== null && !view.importing;
  const openMenu = (key: MenuKey) => (rect: Rect) => {
    if (!view.importing) setMenu({ key, rect });
  };
  const menuChoices = menu?.key === "browser" ? view.browsers : view.profiles;
  return (
    <>
      <Backdrop layout={layout} onClose={actions.importCancel} />
      <Box
        style={{
          position: "absolute",
          inset: { top: layout.toolbarHeight + rem * 0.9, left: Math.round((layout.width - width) / 2) },
          width,
          flexDirection: "column",
          gap: rem * 0.9,
          padding: { left: rem * 1.2, right: rem * 1.2, top: rem * 1, bottom: rem * 1.1 },
          background: theme.overlay,
          cornerRadius: rem * 0.8,
          border: { width: 1, color: theme.fieldBorder },
        }}
        onClick={() => {}}
      >
        <Box style={{ alignItems: "center", gap: rem * 0.5 }}>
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
              cornerRadius: rem * 0.3,
              hoverBackground: theme.hover,
              flexShrink: 0,
            }}
            onClick={actions.importCancel}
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
          </>
        )}
        {view.failure && (
          <Box
            style={{
              flexDirection: "column",
              gap: rem * 0.6,
              padding: { left: rem * 0.8, right: rem * 0.8, top: rem * 0.6, bottom: rem * 0.6 },
              cornerRadius: rem * 0.4,
              background: mix(theme.overlay, theme.red, 0.14),
            }}
          >
            <Text style={{ fontSize: rem * 0.88, color: theme.fg, selectable: false }}>{FAILURES[view.failure.kind]}</Text>
            {view.failure.kind === "fullDiskAccess" && (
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
        <Box style={{ justifyContent: "end", gap: rem * 0.6 }}>
          <DialogButton
            label={empty ? COPY.close : COPY.cancel}
            tone="neutral"
            enabled={!view.importing}
            rem={rem}
            theme={theme}
            onClick={actions.importCancel}
          />
          {!empty && (
            <DialogButton
              label={view.importing ? COPY.importing : COPY.confirm}
              tone="primary"
              enabled={canConfirm}
              rem={rem}
              theme={theme}
              onClick={actions.importConfirm}
            />
          )}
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
  children: React.ReactNode;
}) {
  return (
    <Box style={{ flexDirection: "column", gap: rem * 0.35 }}>
      <Text style={{ fontSize: rem * 0.85, color: theme.muted, wrap: false, selectable: false }}>{label}</Text>
      {children}
    </Box>
  );
}
