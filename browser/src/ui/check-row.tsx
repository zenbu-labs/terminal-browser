import type { ReactNode } from "react";
import { Box, Image, Text } from "@zenbu-labs/pixel";
import { Icon } from "./icons";
import type { Theme } from "./theme";

export function checkSize(rem: number): number {
  return rem * 1.1;
}

export function CheckRow({
  label,
  checked,
  enabled = true,
  icon,
  small = false,
  rem,
  theme,
  onToggle,
  children,
}: {
  label: string;
  checked: boolean;
  enabled?: boolean;
  icon?: string | null;
  small?: boolean;
  rem: number;
  theme: Theme;
  onToggle(): void;
  children?: ReactNode;
}) {
  const box = checkSize(rem);
  return (
    <RowLayout
      label={label}
      dimmed={!enabled}
      icon={icon}
      small={small}
      rem={rem}
      theme={theme}
      onClick={enabled ? onToggle : undefined}
      mark={
        <Box
          style={{
            width: box,
            height: box,
            alignItems: "center",
            justifyContent: "center",
            background: checked ? theme.accent : theme.field,
            border: { width: 1, color: checked ? theme.accent : enabled ? theme.fieldBorder : theme.field },
            flexShrink: 0,
          }}
        >
          {checked && <Icon icon="check" size={box * 0.8} color={theme.overlay} weight={3} />}
        </Box>
      }
    >
      {children}
    </RowLayout>
  );
}

export function RowLayout({
  label,
  mark,
  dimmed = false,
  icon,
  small = false,
  rem,
  theme,
  onClick,
  children,
}: {
  label: string;
  mark: ReactNode;
  dimmed?: boolean;
  icon?: string | null;
  small?: boolean;
  rem: number;
  theme: Theme;
  onClick?(): void;
  children?: ReactNode;
}) {
  const iconSize = Math.round(rem * 1.15);
  const pad = rem * (small ? 0.35 : 0.45);
  return (
    <Box
      style={{
        alignItems: "center",
        gap: rem * 0.7,
        padding: { left: rem * 0.4, right: rem * 0.4, top: pad, bottom: pad },
        hoverBackground: onClick ? theme.hover : undefined,
        flexShrink: 0,
      }}
      onClick={onClick}
    >
      {mark}
      {icon !== undefined &&
        (icon ? (
          <Image
            src={icon}
            error={<Box style={{ width: iconSize, height: iconSize }} />}
            style={{ width: iconSize, height: iconSize, flexShrink: 0 }}
          />
        ) : (
          <Box style={{ width: iconSize, height: iconSize, background: theme.field, flexShrink: 0 }} />
        ))}
      <Text
        style={{
          flexGrow: 1,
          flexBasis: 0,
          fontSize: rem * (small ? 0.88 : 0.95),
          color: dimmed ? theme.disabled : theme.fg,
          wrap: !small,
          ellipsis: small,
          selectable: false,
        }}
      >
        {label}
      </Text>
      {children}
    </Box>
  );
}
