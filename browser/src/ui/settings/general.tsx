import { Box, Input, Text } from "@zenbu-labs/pixel";
import type { Rect } from "@zenbu-labs/pixel";
import { withAlpha } from "../theme";
import type { Theme } from "../theme";
import type { ReleaseView, SettingGroup, SettingRow, SettingsActions, SettingsView } from "../types";
import { ScrollPane } from "./scroll-pane";
import { IconButton, TextButton, Toggle } from "./controls";
import { CUSTOM, Dropdown, withCustom } from "./dropdown";
import type { OpenDropdown } from "./dropdown";
import { PANE_PADDING_REMS } from "./index";
import { copy } from "./copy";
import { ConfigFiles } from "./config-files";

export function GeneralPane({
  group,
  view,
  actions,
  menu,
  onOpenDropdown,
  customKeys,
  dropdownWidth,
  stacked,
  rem,
  theme,
}: {
  group: SettingGroup;
  view: SettingsView;
  actions: SettingsActions;
  menu: OpenDropdown | null;
  onOpenDropdown(key: string, rect: Rect): void;
  customKeys: ReadonlySet<string>;
  dropdownWidth: number;
  stacked: boolean;
  rem: number;
  theme: Theme;
}) {
  const rows = view.settings.filter((row) => row.group === group);
  return (
    <ScrollPane
      rem={rem}
      resetKey={rows.length}
      style={{ flexGrow: 1, flexBasis: 0, flexDirection: "column", padding: { bottom: rem * 1 } }}
    >
      {group === "general" && <VersionLine release={view.release} onReload={actions.reloadToUpdate} rem={rem} theme={theme} />}
      {rows.map((row, index) => (
        <SettingLine
          key={row.key}
          row={row}
          last={group !== "general" && index === rows.length - 1}
          actions={actions}
          menu={menu}
          onOpenDropdown={onOpenDropdown}
          customPicked={customKeys.has(row.key)}
          dropdownWidth={dropdownWidth}
          stacked={stacked}
          rem={rem}
          theme={theme}
        />
      ))}
      {group === "general" && <ConfigFiles view={view} actions={actions} rem={rem} theme={theme} />}
    </ScrollPane>
  );
}

function VersionLine({
  release,
  onReload,
  rem,
  theme,
}: {
  release: ReleaseView;
  onReload(): void;
  rem: number;
  theme: Theme;
}) {
  return (
    <Box
      style={{
        flexDirection: "column",
        flexShrink: 0,
        gap: rem * 0.45,
        padding: { left: rem * PANE_PADDING_REMS, right: rem * PANE_PADDING_REMS, top: rem * 1.1, bottom: rem * 1.1 },
        border: { bottom: [1, theme.hairline] },
      }}
    >
      <Box style={{ alignItems: "center", gap: rem * 0.6 }}>
        <Text style={{ flexGrow: 1, flexBasis: 0, fontSize: rem * 1, wrap: false, selectable: false }}>
          {copy.version}
        </Text>
        <Text style={{ fontSize: rem * 0.9, color: theme.muted, wrap: false, selectable: true }}>{release.version}</Text>
      </Box>
      {release.ready ? (
        <Box style={{ alignItems: "center", gap: rem * 0.6 }}>
          <Text style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, fontSize: rem * 0.85, color: theme.green, selectable: false }}>
            {copy.updateReady(release.ready)}
          </Text>
          <TextButton label={copy.updateReload} rem={rem} theme={theme} onClick={onReload} />
        </Box>
      ) : (
        release.latest && (
          <Text style={{ fontSize: rem * 0.85, color: theme.green, selectable: false }}>
            {copy.update(release.latest, release.upgrade)}
          </Text>
        )
      )}
    </Box>
  );
}

export function SettingLine({
  row,
  last,
  actions,
  menu,
  onOpenDropdown,
  customPicked,
  dropdownWidth,
  stacked,
  rem,
  theme,
}: {
  row: SettingRow;
  last: boolean;
  actions: SettingsActions;
  menu: OpenDropdown | null;
  onOpenDropdown(key: string, rect: Rect): void;
  customPicked: boolean;
  dropdownWidth: number;
  stacked: boolean;
  rem: number;
  theme: Theme;
}) {
  const preset = row.kind === "choice" && row.choices.some((choice) => choice.value === row.value);
  const customShown = row.kind === "choice" && row.custom && (customPicked || !preset);
  const reset = (
    <Box style={{ width: rem * 1.6, height: rem * 1.6, flexShrink: 0 }}>
      {row.modified && <IconButton icon="reload" rem={rem} theme={theme} onClick={() => actions.reset(row.key)} />}
    </Box>
  );
  const control =
    row.kind === "choice" ? (
      <Dropdown
        choices={row.custom ? withCustom(row.choices) : row.choices}
        value={customShown || !preset ? CUSTOM : row.value}
        open={menu?.key === row.key}
        width={dropdownWidth}
        rem={rem}
        theme={theme}
        onOpen={(rect) => onOpenDropdown(row.key, rect)}
      />
    ) : row.kind === "string" ? (
      <TemplateField row={row} value={row.value} actions={actions} width={dropdownWidth} rem={rem} theme={theme} />
    ) : null;
  return (
    <Box
      style={{
        flexDirection: "column",
        flexShrink: 0,
        minWidth: 0,
        gap: rem * 0.45,
        padding: { left: rem * PANE_PADDING_REMS, right: rem * PANE_PADDING_REMS, top: rem * 1.1, bottom: rem * 1.1 },
        border: last ? undefined : { bottom: [1, theme.hairline] },
      }}
    >
      <Box style={{ alignItems: "center", gap: rem * 0.6 }}>
        <Text style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, fontSize: rem * 1, selectable: false }}>
          {row.label}
        </Text>
        {reset}
        {row.kind === "toggle" && (
          <Toggle
            on={(row.value === "on") !== row.inverted}
            rem={rem}
            theme={theme}
            onChange={(on) => actions.set(row.key, on !== row.inverted ? "on" : "off")}
          />
        )}
        {!stacked && control}
      </Box>
      {stacked && control}
      {row.hint && <Text style={{ fontSize: rem * 0.85, color: theme.muted, selectable: false }}>{row.hint}</Text>}
      {customShown && (
        <Box style={{ justifyContent: "end" }}>
          <TemplateField
            row={row}
            value={preset ? "" : row.value}
            unit={row.unit}
            actions={actions}
            width={dropdownWidth}
            rem={rem}
            theme={theme}
          />
        </Box>
      )}
    </Box>
  );
}

function TemplateField({
  row,
  value,
  unit,
  actions,
  width,
  rem,
  theme,
}: {
  row: SettingRow;
  value: string;
  unit?: string | null;
  actions: SettingsActions;
  width: number;
  rem: number;
  theme: Theme;
}) {
  return (
    <Box
      style={{
        width,
        height: rem * 2.1,
        alignItems: "center",
        gap: rem * 0.5,
        padding: { left: rem * 0.7, right: rem * 0.7 },
        background: theme.field,
        border: { width: 1, color: row.modified ? withAlpha(theme.accent, 150) : theme.fieldBorder },
      }}
    >
      <Input
        key={value}
        defaultValue={value}
        style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem * 0.9 }}
        caretColor={theme.accent}
        selectionColor={theme.selection}
        onChange={(text) => actions.draft(row.key, text)}
        onSubmit={(text) => {
          if (row.kind === "choice" && text.trim() === "") return;
          actions.set(row.key, text);
        }}
      />
      {unit && (
        <Text style={{ flexShrink: 0, fontSize: rem * 0.9, color: theme.muted, wrap: false, selectable: false }}>
          {unit}
        </Text>
      )}
    </Box>
  );
}
