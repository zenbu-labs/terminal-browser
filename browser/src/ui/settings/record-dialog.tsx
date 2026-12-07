import { Box, Text, cancelable } from "@zenbu-labs/pixel";
import type { WheelEvent } from "@zenbu-labs/pixel";
import { Backdrop } from "../modals";
import type { Theme } from "../theme";
import type { ChromeLayout } from "../types";
import { copy } from "./copy";

export function RecordDialog({
  keys,
  layout,
  theme,
  onCancel,
}: {
  keys: string;
  layout: ChromeLayout;
  theme: Theme;
  onCancel(): void;
}) {
  const rem = layout.rem;
  const width = Math.round(Math.min(layout.width - rem * 4, rem * 46));
  const height = Math.round(rem * 7.5);
  const areaTop = layout.toolbarHeight;
  return (
    <>
      <Backdrop layout={layout} onClose={onCancel} />
      <Box
        style={{
          position: "absolute",
          inset: {
            top: Math.round(areaTop + (layout.height - areaTop - height) / 2),
            left: Math.round((layout.width - width) / 2),
          },
          width,
          height,
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: rem * 0.9,
          padding: { left: rem * 1.2, right: rem * 1.2 },
          background: theme.overlay,
          border: { width: 1, color: theme.fieldBorder },
        }}
        onClick={() => {}}
        onWheel={cancelable((event: WheelEvent) => event.preventDefault())}
      >
        <Text style={{ fontSize: rem * 0.92, wrap: false, selectable: false }}>
          {copy.recordPrompt}
        </Text>
        <Box
          style={{
            width: "100%",
            height: rem * 2.2,
            alignItems: "center",
            justifyContent: "center",
            background: theme.field,
            border: { width: 1, color: theme.accent },
          }}
        >
          <Text style={{ fontSize: rem * 1, wrap: false, selectable: false }}>{keys}</Text>
        </Box>
      </Box>
    </>
  );
}
