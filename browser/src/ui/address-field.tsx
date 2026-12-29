import { Box, Text } from "@zenbu-labs/pixel";
import { displayUrl } from "../url";
import { PATH_SHRINK, TAB_RADIUS_REMS } from "./tab-strip";
import type { Theme } from "./theme";
import type { ChromeActions } from "./types";

// fixme: placeholder copy
const EMPTY_ADDRESS = "Search or enter address";

export function splitAddress(url: string): { host: string; rest: string } {
  if (!url) return { host: EMPTY_ADDRESS, rest: "" };
  const shown = displayUrl(url);
  const slash = /^https?:/i.test(url) ? shown.indexOf("/") : -1;
  return slash < 0 ? { host: shown, rest: "" } : { host: shown.slice(0, slash), rest: shown.slice(slash) };
}

export function AddressField({
  url,
  actions,
  rem,
  theme,
}: {
  url: string;
  actions: ChromeActions;
  rem: number;
  theme: Theme;
}) {
  const { host, rest } = splitAddress(url);
  const text = { fontSize: rem * 0.82, wrap: false, selectable: false, ellipsis: true, overflow: "hidden" } as const;
  return (
    <Box style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, alignItems: "center", justifyContent: "center" }}>
      <Box
        style={{
          minWidth: 0,
          flexShrink: 1,
          height: rem * 1.6,
          alignItems: "center",
          padding: { left: rem * 0.7, right: rem * 0.7 },
          cornerRadius: rem * TAB_RADIUS_REMS,
          hoverBackground: theme.hover,
          overflow: "hidden",
        }}
        onClick={actions.urlEdit}
      >
        <Text style={{ ...text, color: url ? theme.fg : theme.muted, flexShrink: 1 }}>{host}</Text>
        {rest && <Text style={{ ...text, color: theme.muted, flexShrink: PATH_SHRINK }}>{rest}</Text>}
      </Box>
    </Box>
  );
}
