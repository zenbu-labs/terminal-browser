import { useEffect, useRef, useState } from "react";
import { Box, Image, Input, Text, useRect } from "@zenbu-labs/pixel";
import type { ContextMenuEvent, DragEvent, NodeHandle, Rect, Rgba, WheelEvent } from "@zenbu-labs/pixel";
import { Icon } from "./icons";
import type { IconName } from "./icons";
import { usePulse } from "./pulse";
import { mix, veil, withAlpha } from "./theme";
import type { Theme } from "./theme";
import type { ChromeActions, TabRow } from "./types";

const ANIM_MS = 200;
export const PATH_SHRINK = 1000;
const SCROLL_TAB_REMS = 14;
const ACTIVE_TAB_ALPHA = 0.13;
const HOVER_TAB_ALPHA = 0.064;
export const TAB_RADIUS_REMS = 0.25;
const WHEEL_NOTCH_SCALE = 4;
const DRAG_EDGE_ZONE_REMS = 2;
const DRAG_EDGE_MIN_STEP_REMS = 0.25;
const DRAG_EDGE_MAX_STEP_REMS = 0.6;
const DRAG_EDGE_INTERVAL_MS = 16;
const easeOut = (t: number) => 1 - (1 - t) ** 3;

interface Entry {
  tab: TabRow;
  ghost: boolean;
  from: number;
  to: number;
  start: number;
}

function widthOf(entry: Entry, now: number): number {
  const t = (now - entry.start) / ANIM_MS;
  if (t >= 1) return entry.to;
  return entry.from + (entry.to - entry.from) * easeOut(Math.max(0, t));
}

function useCompactTabs(
  tabs: TabRow[],
  targetFor: (tab: TabRow) => number,
  pointerIn: { current: boolean },
  dropped: Set<number>,
): { entries: { tab: TabRow; width: number; ghost: boolean }[]; unfreeze: () => void } {
  const s = useRef({
    entries: new Map<number, Entry>(),
    order: [] as number[],
    frozen: null as Map<number, number> | null,
    lastActive: null as number | null,
    alone: false,
    mounted: false,
    timer: null as ReturnType<typeof setInterval> | null,
  }).current;
  const [, bump] = useState(0);
  const now = Date.now();
  const live = new Set(tabs.map((tab) => tab.id));
  const activeId = tabs.find((tab) => tab.active)?.id ?? null;
  if (activeId !== s.lastActive) s.frozen = null;
  const added = s.mounted && tabs.some((tab) => !s.entries.has(tab.id));
  if (added) s.frozen = null;
  for (const entry of s.entries.values()) {
    if (live.has(entry.tab.id) || entry.ghost) continue;
    if (pointerIn.current && !s.frozen) {
      s.frozen = new Map(
        [...s.entries.values()]
          .filter((e) => !e.ghost && live.has(e.tab.id))
          .map((e) => [e.tab.id, widthOf(e, now)]),
      );
    }
    if (dropped.delete(entry.tab.id)) {
      s.entries.delete(entry.tab.id);
      s.order = s.order.filter((id) => id !== entry.tab.id);
      continue;
    }
    entry.ghost = true;
  }
  for (const tab of tabs) {
    const entry = s.entries.get(tab.id);
    if (entry) {
      entry.tab = tab;
      entry.ghost = false;
    } else {
      const target = targetFor(tab);
      s.entries.set(tab.id, {
        tab,
        ghost: false,
        from: target,
        to: target,
        start: now - ANIM_MS,
      });
      s.order.push(tab.id);
    }
  }
  const liveOrder = tabs.map((tab) => tab.id).values();
  s.order = s.order.map((id) => (live.has(id) ? liveOrder.next().value! : id));
  s.mounted = true;
  s.lastActive = activeId;
  const alone = tabs.length === 1 && !s.frozen;
  const stayedAlone = alone && s.alone;
  s.alone = alone;
  for (const entry of s.entries.values()) {
    const target = entry.ghost
      ? 0
      : s.frozen?.get(entry.tab.id) ?? targetFor(entry.tab);
    if (stayedAlone && !entry.ghost) {
      entry.to = target;
    } else if (Math.round(target) !== Math.round(entry.to)) {
      entry.from = added ? target : widthOf(entry, now);
      entry.to = target;
      entry.start = added ? now - ANIM_MS : now;
    }
  }
  useEffect(() => {
    const settled = [...s.entries.values()].every(
      (entry) => !entry.ghost && widthOf(entry, Date.now()) === entry.to,
    );
    if (settled || s.timer) return;
    s.timer = setInterval(() => {
      const tick = Date.now();
      let moving = false;
      for (const [id, entry] of s.entries) {
        if (widthOf(entry, tick) !== entry.to) moving = true;
        else if (entry.ghost) {
          s.entries.delete(id);
          s.order = s.order.filter((o) => o !== id);
        }
      }
      bump((n) => n + 1);
      if (!moving && s.timer) {
        clearInterval(s.timer);
        s.timer = null;
      }
    }, 16);
  });
  useEffect(
    () => () => {
      if (s.timer) clearInterval(s.timer);
    },
    [],
  );
  return {
    entries: s.order
      .map((id) => s.entries.get(id))
      .filter((entry): entry is Entry => entry != null)
      .map((entry) => ({
        tab: entry.tab,
        width: Math.round(widthOf(entry, now)),
        ghost: entry.ghost,
      })),
    unfreeze: () => {
      if (s.frozen) {
        s.frozen = null;
        bump((n) => n + 1);
      }
    },
  };
}

function Indicator({
  icon,
  color,
  rem,
  slot,
  hover,
  onClick,
}: {
  icon: IconName;
  color: Rgba;
  rem: number;
  slot: number;
  hover?: Rgba;
  onClick?(): void;
}) {
  return (
    <Box
      style={{
        width: slot,
        height: slot,
        alignItems: "center",
        justifyContent: "center",
        hoverBackground: hover,
        flexShrink: 0,
      }}
      onClick={
        onClick &&
        ((event) => {
          event.stopPropagation();
          onClick();
        })
      }
    >
      <Icon icon={icon} size={rem * 0.8} color={color} />
    </Box>
  );
}

interface TabMetrics {
  gap: number;
  radius: number;
  rem: number;
  stroke: number;
  separatorColor: Rgba;
  tabH: number;
  slotW: number;
  padX: number;
  innerGap: number;
}

function isCompact(tab: TabRow, width: number, single: boolean, { rem, slotW, padX, innerGap }: TabMetrics): boolean {
  return !tab.active && !single && !tab.renaming && width - padX * 2 - slotW - innerGap < rem * 1.5;
}

function closeButtonOffset(tab: TabRow, width: number, single: boolean, metrics: TabMetrics): number {
  return isCompact(tab, width, single, metrics) ? (width - metrics.slotW) / 2 : Math.min(metrics.padX, width * 0.25);
}

function TabLeading({
  tab,
  width,
  sidePad,
  compact,
  dotPulse,
  armed,
  showClose,
  metrics: { rem, slotW, radius },
  theme,
  onClose,
}: {
  tab: TabRow;
  width: number;
  sidePad: number;
  compact: boolean;
  dotPulse: number;
  armed: boolean;
  showClose: boolean;
  metrics: TabMetrics;
  theme: Theme;
  onClose?(): void;
}) {
  return (
    <Box
      style={{
        width,
        height: "100%",
        padding: { left: showClose ? 0 : sidePad },
        alignItems: "center",
        justifyContent: showClose || compact ? "center" : undefined,
        cornerRadius: { topLeft: radius, bottomLeft: radius },
        background: showClose && armed ? theme.hoverStrong : undefined,
        hoverBackground: showClose ? theme.hoverStrong : undefined,
        flexShrink: 0,
      }}
      onClick={
        onClose
          ? (event) => {
              event.stopPropagation();
              onClose();
            }
          : undefined
      }
    >
      {showClose ? (
        <Icon icon="close" size={rem * 0.8} color={theme.muted} />
      ) : tab.agentControlled && !tab.active ? (
        <Box
          style={{
            width: slotW,
            height: slotW,
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Box
            style={{
              width: slotW * 0.5,
              height: slotW * 0.5,
              background: withAlpha(theme.accent, Math.round(255 * dotPulse)),
            }}
          />
        </Box>
      ) : tab.favicon ? (
        <Image
          src={tab.favicon}
          error={<Box />}
          style={{
            width: slotW,
            height: slotW,
            flexShrink: 0,
          }}
        />
      ) : null}
    </Box>
  );
}

function TabFace({
  tab,
  width: slotWidth,
  ghost,
  separator,
  lifted,
  floating,
  scrolling,
  closing,
  armed = false,
  single,
  hovered,
  label,
  detail,
  capturing,
  dotPulse,
  metrics,
  theme,
  actions,
  inset,
  onRect,
  onClick,
  onClose,
  onDrag,
  onHover,
  onContextMenu,
}: {
  tab: TabRow;
  width: number;
  ghost: boolean;
  separator: boolean;
  lifted: boolean;
  floating: boolean;
  scrolling?: boolean;
  closing?: boolean;
  armed?: boolean;
  single: boolean;
  hovered: boolean;
  label: string;
  detail?: string;
  capturing: boolean;
  dotPulse: number;
  metrics: TabMetrics;
  theme: Theme;
  actions: ChromeActions;
  inset?: { left: number; top: number };
  onRect?(rect: Rect): void;
  onClick?(): void;
  onClose?(): void;
  onDrag?(event: DragEvent): void;
  onHover?(hovering: boolean): void;
  onContextMenu?(event: ContextMenuEvent): void;
}) {
  const { rem, slotW, padX, innerGap, stroke, separatorColor, tabH, gap, radius } = metrics;
  const spacing = Math.min(gap, slotWidth);
  const width = slotWidth - spacing;
  const node = useRef<NodeHandle | null>(null);
  const rect = useRect(node);
  if (rect) onRect?.({ ...rect, width: rect.width + spacing });
  const visible = !ghost && !lifted;
  const compact = isCompact(tab, width, single, metrics);
  const closable = !floating && (!compact || closing);
  const sidePad = compact ? 0 : Math.min(padX, width * 0.25);
  const raised = floating || (!single && tab.active && visible);
  const fill = floating
    ? mix(theme.overlay, theme.fg, ACTIVE_TAB_ALPHA)
    : raised
      ? veil(theme, theme.fg, ACTIVE_TAB_ALPHA)
      : hovered && visible
        ? veil(theme, theme.fg, HOVER_TAB_ALPHA)
        : null;
  return (
    <Box
      ref={node}
      style={{
        width,
        minWidth: 0,
        height: tabH,
        margin: { right: spacing },
        alignItems: "center",
        justifyContent: compact ? "center" : undefined,
        gap: innerGap,
        padding: { right: sidePad },
        position: floating ? "absolute" : undefined,
        pointerEvents: floating ? "none" : undefined,
        inset,
        cornerRadius: radius,
        background: single ? undefined : fill ?? undefined,
        hoverBackground: single && visible ? theme.hover : undefined,
        flexShrink: !ghost && !floating && !scrolling ? 1 : 0,
        overflow: "hidden",
      }}
      onClick={onClick}
      onDrag={onDrag}
      onContextMenu={onContextMenu}
      onMouseEnter={onHover && (() => onHover(true))}
      onMouseLeave={onHover && (() => onHover(false))}
    >
      {separator && (
        <Box
          style={{
            position: "absolute",
            inset: { left: 0, top: (tabH - rem * 0.8) / 2 },
            width: stroke,
            height: rem * 0.8,
            background: separatorColor,
          }}
        />
      )}
      {!lifted && !ghost && (
        <>
          <TabLeading
            tab={tab}
            width={compact ? width : sidePad + slotW}
            sidePad={sidePad}
            compact={compact}
            dotPulse={dotPulse}
            armed={armed}
            showClose={Boolean(hovered && closable)}
            metrics={metrics}
            theme={theme}
            onClose={closable ? (onClose ?? (() => actions.tabClose(tab.id))) : undefined}
          />
          {tab.renaming && visible && !floating ? (
            <RenameInput tab={tab} actions={actions} rem={rem} theme={theme} />
          ) : compact ? null : (
            <Text
              style={{
                fontSize: rem * 0.82,
                color:
                  tab.agentControlled && !ghost
                    ? tab.active
                      ? theme.accent
                      : mix(theme.muted, theme.accent, 0.6)
                    : tab.active && !ghost
                      ? theme.fg
                      : theme.muted,
                wrap: false,
                ellipsis: true,
                selectable: false,
                flexShrink: 1,
                overflow: "hidden",
              }}
            >
              {label}
            </Text>
          )}
          {detail && !compact && (
            <Text
              style={{
                fontSize: rem * 0.82,
                color: theme.muted,
                margin: { left: -innerGap },
                wrap: false,
                ellipsis: true,
                selectable: false,
                flexShrink: PATH_SHRINK,
                overflow: "hidden",
              }}
            >
              {detail}
            </Text>
          )}
          {!ghost && !compact && capturing && (
            <Box
              style={{
                width: slotW,
                height: slotW,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Box
                style={{
                  width: slotW * 0.5,
                  height: slotW * 0.5,
                  background: theme.red,
                }}
              />
            </Box>
          )}
          {!ghost && !compact && (tab.audible || tab.muted) && (
            <Indicator
              icon={tab.muted ? "volumeOff" : "volume"}
              color={tab.muted ? theme.disabled : theme.muted}
              rem={rem}
              slot={slotW}
              hover={theme.hoverStrong}
              onClick={() => actions.tabMute(tab.id)}
            />
          )}
        </>
      )}
    </Box>
  );
}

function RenameInput({
  tab,
  actions,
  rem,
  theme,
}: {
  tab: TabRow;
  actions: ChromeActions;
  rem: number;
  theme: Theme;
}) {
  const [value, setValue] = useState(tab.title);
  const input = useRef<NodeHandle | null>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.selectAll();
  }, []);
  return (
    <Box
      style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, alignItems: "center", overflow: "hidden" }}
      onClickOutside={() => actions.tabRenameSubmit(tab.id, value)}
    >
      <Input
        ref={input}
        autoFocus
        value={value}
        style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem * 0.82, color: theme.fg }}
        caretColor={theme.accent}
        selectionColor={theme.selection}
        onChange={setValue}
        onSubmit={(text) => actions.tabRenameSubmit(tab.id, text)}
      />
    </Box>
  );
}

interface CloseAnchor {
  index: number;
  count: number;
  left: number;
  scroll: number;
  view: number;
  previous: CloseAnchor | null;
}

interface TabDrag {
  id: number;
  startX: number;
  pointerX: number;
  grabOffset: number;
  width: number;
  moved: boolean;
}

export function TabStrip({
  tabs,
  address,
  actions,
  rem,
  width,
  theme,
  scroll,
  stroke,
}: {
  tabs: TabRow[];
  address: { host: string; rest: string };
  actions: ChromeActions;
  rem: number;
  stroke: number;
  width: number;
  theme: Theme;
  scroll: boolean;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [drag, setDrag] = useState<TabDrag | null>(null);
  const [scrolledX, setScrolledX] = useState(0);
  const scrollX = scroll ? scrolledX : 0;
  const [anchor, setAnchor] = useState<CloseAnchor | null>(null);
  const dropped = useRef(new Set<number>()).current;
  const dragRef = useRef<TabDrag | null>(null);
  const pointerIn = useRef(false);
  const glide = useRef({
    shown: 0,
    from: 0,
    start: 0,
    wasAnchored: false,
    count: tabs.length,
  });
  const [, tick] = useState(0);
  const strip = useRef<NodeHandle | null>(null);
  const stripRect = useRect(strip);
  const bar = useRef<NodeHandle | null>(null);
  const barRect = useRect(bar);
  const tabRects = useRef(new Map<number, Rect>()).current;
  const dotPulse = usePulse(tabs.some((tab) => tab.agentControlled && !tab.active));
  const capturing = (tab: TabRow) =>
    tab.capturing.video || tab.capturing.audio || tab.capturing.display;
  const indicatorCount = (tab: TabRow) =>
    (capturing(tab) ? 1 : 0) + (tab.audible || tab.muted ? 1 : 0);
  const charW = rem * 0.82 * 0.6;
  const slotW = rem * 0.85;
  const innerGap = rem * 0.35;
  const single = tabs.length <= 1;
  const padX = single ? rem * 0.7 : rem * 0.55;
  const metrics: TabMetrics = {
    gap: single ? 0 : rem * 0.25,
    radius: rem * TAB_RADIUS_REMS,
    rem,
    stroke,
    separatorColor: theme.frame,
    tabH: rem * 1.6,
    slotW,
    padX,
    innerGap,
  };
  const avail = Math.max(0, (barRect?.width ?? width) - rem * 1.75);
  const minInactive = padX * 2 + slotW;
  const scrollTabWidth = Math.min(rem * SCROLL_TAB_REMS, avail);
  // A lone tab has no resting background, so a box wider than its label would
  // appear from nowhere on hover; it fits its content instead of taking the cap.
  const active = tabs.find((tab) => tab.active);
  const titleOf = (tab: TabRow) => (single && !tab.renaming ? address.host + address.rest : tab.title);
  const intrinsicActive =
    padX * 2 +
    slotW +
    innerGap +
    (active ? titleOf(active).length + 1 : 0) * charW +
    (active ? indicatorCount(active) * (slotW + innerGap) : 0);
  const sharedWidth = Math.max(scroll ? scrollTabWidth : minInactive, Math.floor(avail / Math.max(1, tabs.length)));
  const activeWidth = single ? Math.max(rem * 4, Math.min(intrinsicActive, avail)) : sharedWidth;
  const { entries, unfreeze } = useCompactTabs(
    tabs,
    () => activeWidth,
    pointerIn,
    dropped,
  );
  const showSeparator = (index: number) => {
    const entry = entries[index];
    const before = entries.slice(0, index).filter((e) => !e.ghost).at(-1);
    if (single || !entry || entry.ghost || !before) return false;
    const highlighted = (tab: TabRow) => tab.active || (tab.id === hovered && !dragged);
    return !highlighted(entry.tab) && !highlighted(before.tab);
  };
  const contentWidth = entries.reduce((total, entry) => total + entry.width, 0);
  const scrolling = scroll && stripRect != null && contentWidth > avail + 0.5;
  // After a close, the tab that takes its place is pinned to the same left edge, so the
  // next close button sits under the cursor until the pointer leaves the strip.
  const anchored = single ? null : [anchor, anchor?.previous].find((held) => held?.count === tabs.length) ?? null;
  const anchorTab = anchored ? tabs[anchored.index] ?? tabs[anchored.index - 1] : null;
  let lead = 0;
  let trail = 0;
  if (anchored && anchorTab && stripRect) {
    const at = entries.findIndex((entry) => entry.tab.id === anchorTab.id);
    const before = entries.slice(0, at).reduce((total, entry) => total + entry.width, 0);
    const entry = entries[at];
    const offset = entry ? closeButtonOffset(anchorTab, entry.width - metrics.gap, single, metrics) : 0;
    lead = Math.max(0, anchored.left + anchored.scroll - before - offset);
    trail = Math.max(0, anchored.scroll + Math.min(anchored.view, avail) - lead - contentWidth);
  } else if (stripRect && single) {
    lead = Math.max(0, (stripRect.width - contentWidth) / 2);
  }
  // Leaving the pinned layout, or losing a tab, eases the row to its new offset instead of jumping.
  const g = glide.current;
  const now = Date.now();
  if (anchored) {
    g.from = 0;
  } else if (g.wasAnchored || g.count > tabs.length) {
    g.from = g.shown - lead;
    g.start = now;
  }
  const glideT = Math.min(1, (now - g.start) / ANIM_MS);
  const gliding = !anchored && glideT < 1 && Math.abs(g.from) > 0.5;
  if (gliding) lead = Math.max(0, lead + g.from * (1 - easeOut(glideT)));
  const viewWidth = Math.min(avail, anchored ? anchored.view : lead + contentWidth);
  g.shown = lead;
  g.wasAnchored = anchored != null;
  g.count = tabs.length;
  useEffect(() => {
    if (!gliding) return;
    const timer = setTimeout(() => tick((n) => n + 1), 16);
    return () => clearTimeout(timer);
  });
  const wheelSideways = (event: WheelEvent) => {
    if (event.mods.shift || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    strip.current?.scrollBy(event.deltaY * (event.precise ? 1 : WHEEL_NOTCH_SCALE), true, "x");
  };
  const enterStrip = () => {
    pointerIn.current = true;
  };
  const leaveStrip = () => {
    pointerIn.current = false;
    setAnchor(null);
    dropped.clear();
    unfreeze();
  };
  const closeTab = (tab: TabRow) => {
    const index = tabs.findIndex((t) => t.id === tab.id);
    const rect = tabRects.get(tab.id);
    const next = tabs[index + 1] ?? tabs[index - 1];
    if (!stripRect || !rect || !next || !pointerIn.current) {
      actions.tabClose(tab.id);
      return;
    }
    const keep = anchored && anchorTab?.id === tab.id;
    dropped.add(tab.id);
    setAnchor({
      index,
      count: tabs.length - 1,
      left: keep ? anchored.left : rect.x - stripRect.x + closeButtonOffset(tab, rect.width - metrics.gap, single, metrics),
      scroll: keep ? anchored.scroll : scrollX,
      view: anchored?.view ?? stripRect.width,
      previous: anchored && { ...anchored, previous: null },
    });
    actions.tabClose(tab.id);
  };
  const renaming = tabs.find((tab) => tab.renaming);
  const target = renaming ?? active;
  const targetRect = target && tabRects.get(target.id);
  const revealedCount = useRef(tabs.length);
  const revealedActive = useRef<string | null>(null);
  const revealedRename = useRef<string | null>(null);
  const revealKey = target && stripRect ? `${target.id}:${tabs.length}:${Math.round(stripRect.width)}` : null;
  useEffect(() => {
    if (!renaming) revealedRename.current = null;
    const revealed = renaming ? revealedRename : revealedActive;
    if (anchored && !renaming) revealed.current = revealKey;
    if (!scrolling || !stripRect || !targetRect || revealed.current === revealKey) return;
    const settled = Math.abs(targetRect.width - activeWidth) < 1;
    if (settled) revealed.current = revealKey;
    const left = targetRect.x - stripRect.x + scrollX;
    const right = left + activeWidth;
    const offset = left < scrollX ? left : right > scrollX + stripRect.width ? right - stripRect.width : null;
    const opened = tabs.length > revealedCount.current;
    if (settled) revealedCount.current = tabs.length;
    if (offset != null) strip.current?.scrollTo(offset, settled && !opened, false, "x");
  });
  const floatingLeftOf = (current: TabDrag) =>
    stripRect
      ? Math.max(
          0,
          Math.min(
            stripRect.width - current.width,
            current.pointerX - current.grabOffset - stripRect.x,
          ),
        )
      : 0;
  const placeOf = (id: number) => {
    if (!scroll) {
      const rect = tabRects.get(id);
      return rect && stripRect ? { left: rect.x - stripRect.x, width: rect.width } : null;
    }
    const at = entries.findIndex((entry) => entry.tab.id === id);
    if (at < 0) return null;
    return { left: entries.slice(0, at).reduce((total, entry) => total + entry.width, lead), width: entries[at].width };
  };
  const dropIndexOf = (current: TabDrag) => {
    const left = floatingLeftOf(current) + scrollX;
    const right = left + current.width;
    const source = tabs.findIndex((tab) => tab.id === current.id);
    return tabs.filter((tab, index) => {
      const place = placeOf(tab.id);
      if (tab.id === current.id || !place) return false;
      const center = place.left + place.width / 2;
      return index < source ? left >= center : right > center;
    }).length;
  };
  const dragged = drag?.moved ? tabs.find((tab) => tab.id === drag.id) ?? null : null;
  const others = tabs.filter((tab) => tab.id !== dragged?.id);
  const floatingLeft = drag ? floatingLeftOf(drag) : 0;
  const dropIndex = dragged && drag ? dropIndexOf(drag) : -1;
  const sourceIndex = dragged ? tabs.indexOf(dragged) : -1;
  const markerX = (() => {
    if (!dragged || dropIndex === sourceIndex) return null;
    const after = others[dropIndex] && placeOf(others[dropIndex].id);
    if (after) return after.left;
    const before = others[dropIndex - 1] && placeOf(others[dropIndex - 1].id);
    return before ? before.left + before.width : null;
  })();
  const tabHeight = metrics.tabH;
  const top = !stripRect ? 0 : (stripRect.height - tabHeight) / 2;
  const markerW = Math.max(2, rem * 0.12);
  const edgeStep = (() => {
    if (!scrolling || !dragged || !drag || !stripRect) return 0;
    const zone = rem * DRAG_EDGE_ZONE_REMS;
    const left = drag.pointerX - drag.grabOffset - stripRect.x;
    const right = left + drag.width;
    const towardStart = zone - left;
    const towardEnd = right - (stripRect.width - zone);
    const depth = Math.max(towardStart, towardEnd);
    if (depth <= 0) return 0;
    const ease = Math.min(1, depth / zone);
    const step = rem * (DRAG_EDGE_MIN_STEP_REMS + (DRAG_EDGE_MAX_STEP_REMS - DRAG_EDGE_MIN_STEP_REMS) * ease);
    return towardStart > towardEnd ? -step : step;
  })();
  const edgeStepRef = useRef(0);
  edgeStepRef.current = edgeStep;
  const edgeScrolling = edgeStep !== 0;
  useEffect(() => {
    if (!edgeScrolling) return;
    const timer = setInterval(() => {
      strip.current?.scrollBy(edgeStepRef.current, false, "x");
      tick((n) => n + 1);
    }, DRAG_EDGE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [edgeScrolling]);
  const press = (tab: TabRow) => {
    if (!tab.active) actions.tabSwitch(tab.id);
    else actions.urlEdit();
  };
  const dragTab = (tab: TabRow, event: DragEvent) => {
    if (event.phase === "start") {
      const rect = tabRects.get(tab.id);
      dragRef.current = {
        id: tab.id,
        startX: event.x,
        pointerX: event.x,
        grabOffset: rect ? event.x - rect.x : 0,
        width: rect?.width ?? 0,
        moved: false,
      };
      setDrag(dragRef.current);
      return;
    }
    const current = dragRef.current;
    if (!current || current.id !== tab.id) return;
    const next = {
      ...current,
      pointerX: event.x,
      moved: current.moved || Math.abs(event.x - current.startX) > rem * 0.3,
    };
    if (event.phase === "move") {
      dragRef.current = next;
      setDrag(next);
      return;
    }
    dragRef.current = null;
    setDrag(null);
    if (!next.moved) {
      const rect = tabRects.get(tab.id);
      const released =
        rect != null &&
        event.x >= rect.x &&
        event.x < rect.x + rect.width &&
        event.y >= rect.y &&
        event.y < rect.y + rect.height;
      if (!tab.active || released) press(tab);
      return;
    }
    const index = dropIndexOf(next);
    if (index >= 0 && index !== tabs.findIndex((t) => t.id === tab.id)) actions.tabMove(tab.id, index);
  };
  return (
    <Box
      ref={bar}
      style={{
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 0,
        height: "100%",
        alignItems: "center",
        gap: rem * 0.25,
      }}
    >
      <Box
        style={{
          ...(single ? { flexGrow: 1, flexBasis: 0 } : { width: viewWidth, flexShrink: 0 }),
          height: "100%",
          overflow: "hidden",
        }}
        onMouseEnter={enterStrip}
        onMouseLeave={leaveStrip}
      >
        <Box
          ref={strip}
          style={{
            width: "100%",
            height: "100%",
            alignItems: "center",
            justifyContent: stripRect ? "start" : "center",
            overflow: "hidden",
            overflowX: scroll ? "scroll" : undefined,
          }}
          onScroll={scroll ? (event) => setScrolledX(event.offsetX) : undefined}
          onWheel={scroll ? wheelSideways : undefined}
        >
          {lead > 0 && <Box style={{ width: lead, height: "100%", flexShrink: 0 }} />}
          {entries.map(({ tab, width: tabWidth, ghost }, index) => (
            <TabFace
              key={tab.id}
              tab={tab}
              width={tabWidth}
              ghost={ghost}
              separator={showSeparator(index)}
              lifted={tab.id === dragged?.id}
              floating={false}
              scrolling={scrolling || anchored != null}
              closing={tab.id === anchorTab?.id}
              armed={tab.id === anchorTab?.id && !tabs.some((t) => t.id === hovered)}
              single={single}
              hovered={
                !dragged && (hovered === tab.id || (tab.id === anchorTab?.id && !tabs.some((t) => t.id === hovered)))
              }
              label={single && !tab.renaming ? address.host : tab.title}
              detail={single && !tab.renaming ? address.rest : undefined}
              capturing={capturing(tab)}
              dotPulse={dotPulse}
              metrics={metrics}
              theme={theme}
              actions={actions}
              onRect={ghost ? undefined : (rect) => tabRects.set(tab.id, rect)}
              onClick={ghost || !single || tab.renaming ? undefined : () => press(tab)}
              onClose={() => closeTab(tab)}
              onDrag={ghost || single || tab.renaming ? undefined : (event) => dragTab(tab, event)}
              onContextMenu={ghost ? undefined : (event) => actions.tabContextMenu(tab.id, event.x, event.y)}
              onHover={(hovering) => setHovered((id) => (hovering ? tab.id : id === tab.id ? null : id))}
            />
          ))}
          {trail > 0 && <Box style={{ width: trail, height: "100%", flexShrink: 0 }} />}
          {markerX != null && (
            <Box
              style={{
                position: "absolute",
                inset: { left: markerX - markerW / 2, top },
                width: markerW,
                height: tabHeight,
                background: theme.accent,
              }}
            />
          )}
        </Box>
        {dragged && drag && (
          <TabFace
            tab={dragged}
            width={drag.width}
            ghost={false}
            separator={false}
            lifted={false}
            floating
            single={false}
            hovered={false}
            label={dragged.title}
            capturing={capturing(dragged)}
            dotPulse={dotPulse}
            metrics={metrics}
            theme={theme}
            actions={actions}
            inset={{ left: floatingLeft, top }}
          />
        )}
      </Box>
      <Box
        style={{
          width: rem * 1.5,
          height: rem * 1.5,
          alignItems: "center",
          justifyContent: "center",
          hoverBackground: theme.hover,
          flexShrink: 0,
        }}
        onClick={actions.tabNew}
      >
        <Icon icon="plus" size={rem * 1} color={theme.muted} />
      </Box>
    </Box>
  );
}
