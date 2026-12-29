import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { Box, DevTools, Text, WebView } from "@zenbu-labs/pixel";
import type { EngineInfo, KeyEvent, NodeHandle, Rgba, Surface } from "@zenbu-labs/pixel";
import type { WebViewState } from "@zenbu-labs/pixel";
import { Icon } from "./icons";
import type { IconName } from "./icons";
import { ClearDataDialog } from "./clear-data-dialog";
import { ImportDialog } from "./import-dialog";
import { PageContextMenu } from "./context-menu";
import { ExtensionsMenu } from "./extension-menu";
import { SidePanel } from "./extension-panel";
import { ActionPopups, PopupWindows } from "./extension-popup";
import { ExtensionPrompt } from "./extension-prompt";
import { ExtensionToolbar, ToolbarTooltip, toolbarActions } from "./extension-toolbar";
import type { TooltipView } from "./extension-toolbar";
import type { ExtensionsView } from "./extension-types";
import { MarkupCanvas } from "./markup-canvas";
import { NewTabCard, PaletteCard, UrlCard } from "./modals";
import { DownloadHud, FindBar, Toast, ZoomHud } from "./overlays";
import { PageDialog } from "./page-dialog";
import { PermissionPrompt } from "./permission-prompt";
import { SettingsCard } from "./settings";
import {
  RecordBar,
  RecordCornerButton,
  RecordToolbarPill,
  ReviewToolbar,
} from "./record-bar";
import { AddressField, splitAddress } from "./address-field";
import { TabStrip } from "./tab-strip";
import { makeTheme, mix, veilExponentFor, withAlpha } from "./theme";
import type { Theme } from "./theme";
import { usePulse } from "./pulse";
import { REX_ZOOM_BUTTONS_POINTS, useInsideRexZoom } from "./rex-zoom";
import type { RecordView } from "../record/types";
import type {
  ChromeActions,
  ChromeLayout,
  ClearDataView,
  DialogView,
  DownloadView,
  ImportView,
  KeywordView,
  NewTabView,
  DevtoolsView,
  PageMenuView,
  PaletteView,
  PermissionPromptView,
  SettingsView,
  ToastView,
  TabActions,
  TabRow,
  TabView,
} from "./types";

export function Chrome({
  state,
  actions,
  layout,
  colors,
  findOpen,
  agentGlow,
  tabScroll,
  palette,
  tabs,
  newTab,
  urlEdit,
  urlText,
  keyword,
  zoomHud,
  download,
  toast,
  pageMenu,
  permissionPrompt,
  dialog,
  settings,
  clearData,
  browserImport,
  dividerEngaged,
  record,
  recordSurface,
  tabViews,
  tabActions,
  devtools,
  profiling,
  grabActive,
  env,
  displayScale,
  onKeyCapture,
  extensions,
}: {
  state: WebViewState;
  actions: ChromeActions;
  layout: ChromeLayout;
  colors: EngineInfo["colors"];
  findOpen: boolean;
  agentGlow: boolean;
  tabScroll: boolean;
  palette: PaletteView | null;
  tabs: TabRow[];
  newTab: NewTabView | null;
  urlEdit: boolean;
  urlText: string;
  keyword: KeywordView | null;
  zoomHud: number | null;
  download: DownloadView | null;
  toast: ToastView | null;
  pageMenu: PageMenuView | null;
  permissionPrompt: PermissionPromptView | null;
  dialog: DialogView | null;
  settings: SettingsView | null;
  clearData: ClearDataView | null;
  browserImport: ImportView | null;
  dividerEngaged: boolean;
  record: RecordView | null;
  recordSurface: Surface | null;
  tabViews: TabView[];
  tabActions: TabActions;
  devtools: DevtoolsView | null;
  profiling: boolean;
  grabActive: boolean;
  env: NodeJS.ProcessEnv;
  displayScale: number;
  onKeyCapture?: (event: KeyEvent) => void;
  extensions: ExtensionsView | null;
}) {
  const theme = useMemo(() => makeTheme(colors, veilExponentFor(env)), [colors, env]);
  const popupAnchor = useRef<NodeHandle | null>(null);
  const puzzleAnchor = useRef<NodeHandle | null>(null);
  const root = useRef<NodeHandle | null>(null);
  const [tooltip, setTooltip] = useState<TooltipView | null>(null);
  const progress = useProgress(state.loading);
  const agentActive = tabs.some((tab) => tab.active && tab.agentControlled);
  const glowPulse = usePulse(agentActive);
  const safeRight = useInsideRexZoom(env) ? Math.round(REX_ZOOM_BUTTONS_POINTS * displayScale) : 0;
  const pageSafeRight = layout.toolbarHeight > 0 ? 0 : safeRight;
  return (
    <Box
      ref={root}
      onKeyCapture={onKeyCapture}
      style={{
        width: layout.width,
        height: layout.height,
        flexDirection: "column",
        background: theme.bg,
        color: theme.fg,
        fontSize: layout.rem,
      }}
    >
      {layout.toolbarHeight > 0 &&
        (record?.stopped ? (
          <ReviewToolbar view={record} actions={actions} layout={layout} theme={theme} safeRight={safeRight} />
        ) : (
          <Toolbar
            state={state}
            actions={actions}
            layout={layout}
            theme={theme}
            tabs={tabs}
            tabScroll={tabScroll}
            record={record}
            profiling={profiling}
            grabActive={grabActive}
            safeRight={safeRight}
            extensions={extensions}
            extensionAnchors={{ popup: popupAnchor, puzzle: puzzleAnchor, onTooltip: setTooltip }}
          />
        ))}
      <BrowserTabContents
        layout={layout}
        theme={theme}
        tabs={tabViews}
        tabActions={tabActions}
        agentActive={agentActive}
        coveredByReview={record?.canvas != null}
      />
      {agentActive && agentGlow && <AgentGlow layout={layout} theme={theme} intensity={glowPulse} />}
      {layout.devtools && devtools && (
        <DevtoolsPane
          layout={layout}
          theme={theme}
          target={tabViews.find((tab) => tab.active)?.ref ?? null}
          devtools={devtools}
          actions={actions}
          dividerEngaged={dividerEngaged}
        />
      )}
      {extensions?.sidePanel && (
        <SidePanel extensions={extensions.extensions} panel={extensions.sidePanel} layout={layout} theme={theme} actions={actions.extensions} />
      )}
      {record?.canvas && recordSurface && (
        <MarkupCanvas
          view={record.canvas}
          surface={recordSurface}
          actions={actions}
          layout={layout}
          theme={theme}
        />
      )}
      {record && layout.recordBarHeight > 0 && (
        <RecordBar view={record} actions={actions} layout={layout} theme={theme} />
      )}
      {record && layout.toolbarHeight === 0 && (
        <RecordCornerButton view={record} actions={actions} layout={layout} theme={theme} safeRight={pageSafeRight} />
      )}
      {extensions && extensions.popupWindows.length > 0 && (
        <PopupWindows extensions={extensions.extensions} windows={extensions.popupWindows} scale={extensions.scale} layout={layout} theme={theme} actions={actions.extensions} />
      )}
      {extensions && (
        <ActionPopups
          extensions={extensions.extensions}
          popup={extensions.popup}
          anchor={popupAnchor}
          chrome={root}
          iconToggles={extensions.onToolbar}
          scale={extensions.scale}
          layout={layout}
          theme={theme}
          actions={actions.extensions}
        />
      )}
      {extensions?.menuOpen && (
        <ExtensionsMenu view={extensions} anchor={puzzleAnchor} chrome={root} layout={layout} theme={theme} actions={actions.extensions} />
      )}
      {pageMenu && (
        <PageContextMenu view={pageMenu} actions={actions} layout={layout} theme={theme} />
      )}
      {findOpen && (
        <FindBar state={state} actions={actions} layout={layout} theme={theme} safeRight={pageSafeRight} />
      )}
      {permissionPrompt && !record?.canvas && (
        <PermissionPrompt view={permissionPrompt} actions={actions} layout={layout} theme={theme} />
      )}
      {dialog && !record?.canvas && (
        <PageDialog key={dialog.id} view={dialog} actions={actions} layout={layout} theme={theme} />
      )}
      {zoomHud != null && (
        <ZoomHud factor={zoomHud} layout={layout} theme={theme} findOpen={findOpen} />
      )}
      {download && <DownloadHud download={download} layout={layout} theme={theme} />}
      {toast && <Toast toast={toast} actions={actions} layout={layout} theme={theme} safeRight={pageSafeRight} />}
      {progress != null && layout.radius === 0 && (
        <Box
          style={{
            position: "absolute",
            inset: { top: layout.page.y - layout.frame, left: layout.page.x },
            width: Math.round(Math.min(1, progress) * layout.page.width),
            height: Math.max(layout.frame, layout.stroke),
            background: theme.accent,
            pointerEvents: "none",
          }}
        />
      )}
      {progress != null && layout.radius > 0 && (
        <Box
          style={{
            position: "absolute",
            inset: { top: layout.page.y - layout.frame, left: layout.page.x - layout.frame },
            width: Math.round(Math.min(1, progress) * (layout.page.width + layout.frame * 2)),
            height: Math.max(2, Math.round(layout.rem * 0.12)),
            overflow: "hidden",
            pointerEvents: "none",
          }}
        >
          <Box
            style={{
              width: layout.page.width + layout.frame * 2,
              height: Math.round(layout.rem * 2),
              flexShrink: 0,
              cornerRadius: layout.radius + layout.frame,
              border: {
                width: Math.max(2, Math.round(layout.rem * 0.12)),
                color: theme.accent,
              },
            }}
          />
        </Box>
      )}
      {newTab && <NewTabCard view={newTab} keyword={keyword} actions={actions} layout={layout} theme={theme} />}
      {urlEdit && <UrlCard text={urlText} keyword={keyword} actions={actions} layout={layout} theme={theme} />}
      {palette && <PaletteCard view={palette} actions={actions} layout={layout} theme={theme} />}
      {settings && (
        <SettingsCard view={settings} actions={actions.settings} layout={layout} theme={theme} />
      )}
      {clearData && <ClearDataDialog view={clearData} actions={actions} layout={layout} theme={theme} />}
      {browserImport && <ImportDialog view={browserImport} actions={actions} layout={layout} theme={theme} />}
      {extensions?.prompt && (
        <ExtensionPrompt
          key={extensions.prompt.key}
          prompt={extensions.prompt}
          overDialog={browserImport !== null}
          layout={layout}
          theme={theme}
          onAnswer={actions.extensions.answerPrompt}
          onFullyShown={actions.extensions.promptFullyShown}
        />
      )}
      {tooltip && !pageMenu && !extensions?.menuOpen && !extensions?.popup && (
        <ToolbarTooltip tip={tooltip} rem={layout.rem} maxWidth={layout.width} theme={theme} />
      )}
    </Box>
  );
}

const RAMP_S = 1.4;
const DONE_GRACE_MS = 250;
const LINGER_MS = 200;

function useProgress(loading: boolean): number | null {
  const [progress, setProgress] = useState<number | null>(null);
  const s = useRef({
    start: 0,
    doneAt: 0,
    timer: null as ReturnType<typeof setInterval> | null,
  }).current;
  if (loading) {
    if (!s.start) s.start = Date.now();
    s.doneAt = 0;
  } else if (s.start && !s.doneAt) {
    s.doneAt = Date.now();
  }
  useEffect(() => {
    if (!s.start || s.timer) return;
    s.timer = setInterval(() => {
      const now = Date.now();
      if (s.doneAt && now - s.doneAt >= DONE_GRACE_MS + LINGER_MS) {
        s.start = 0;
        s.doneAt = 0;
        clearInterval(s.timer!);
        s.timer = null;
        setProgress(null);
        return;
      }
      if (s.doneAt && now - s.doneAt >= DONE_GRACE_MS) {
        setProgress(1);
        return;
      }
      const elapsed = (now - s.start) / 1000;
      setProgress(0.08 + 0.87 * (1 - Math.exp(-elapsed / RAMP_S)));
    }, 16);
  });
  useEffect(
    () => () => {
      if (s.timer) clearInterval(s.timer);
    },
    [],
  );
  return progress;
}

const STOP_ICON_MIN_MS = 250;

function useStopIcon(loading: boolean): boolean {
  const [show, setShow] = useState(loading);
  const since = useRef(0);
  useEffect(() => {
    if (loading) {
      since.current = Date.now();
      setShow(true);
      return;
    }
    const left = STOP_ICON_MIN_MS - (Date.now() - since.current);
    if (left <= 0) {
      setShow(false);
      return;
    }
    const timer = setTimeout(() => setShow(false), left);
    return () => clearTimeout(timer);
  }, [loading]);
  return show;
}

function Toolbar({
  state,
  actions,
  layout,
  theme,
  tabs,
  tabScroll,
  record,
  profiling,
  grabActive,
  safeRight,
  extensions,
  extensionAnchors,
}: {
  state: WebViewState;
  actions: ChromeActions;
  layout: ChromeLayout;
  theme: Theme;
  tabs: TabRow[];
  tabScroll: boolean;
  record: RecordView | null;
  profiling: boolean;
  grabActive: boolean;
  safeRight: number;
  extensions: ExtensionsView | null;
  extensionAnchors: {
    popup: RefObject<NodeHandle | null>;
    puzzle: RefObject<NodeHandle | null>;
    onTooltip(tip: TooltipView | null): void;
  };
}) {
  const rem = layout.rem;
  const stopIcon = useStopIcon(state.loading);
  const rowHeight = Math.min(layout.toolbarRow, layout.toolbarHeight);
  const last = layout.sidePanel ?? (layout.devtools?.dock === "right" ? layout.devtools : layout.page);
  const tabRowLeft = layout.page.x - layout.frame;
  const tabRowRight = Math.max(safeRight, layout.width - last.x - last.width - layout.frame);
  const strip = (
    <TabStrip
      tabs={tabs}
      address={splitAddress(state.url)}
      actions={actions}
      rem={rem}
      width={layout.width - tabRowLeft - tabRowRight}
      theme={theme}
      scroll={tabScroll}
      stroke={layout.stroke}
    />
  );
  const actionRoom =
    layout.width -
    rem * 24.6 -
    (record ? rem * 7.25 : 0) -
    (profiling ? rem * 6.5 : 0) -
    (layout.tabRow ? 0 : safeRight);
  const extensionSlots = toolbarActions(extensions, rem, actionRoom);
  return (
    <>
      {layout.tabRow && (
        <Box style={{ height: rowHeight, flexShrink: 0, padding: { left: tabRowLeft, right: tabRowRight } }}>{strip}</Box>
      )}
      <Box
        style={{
          height: rowHeight,
          flexShrink: 0,
          alignItems: "center",
          gap: rem * 0.25,
          padding: { left: rem * 0.4, right: rem * 0.4 + (layout.tabRow ? 0 : safeRight) },
        }}
      >
        <ToolbarButton icon="back" enabled={state.canGoBack} rem={rem} theme={theme} onClick={actions.back} />
        <ToolbarButton icon="forward" enabled={state.canGoForward} rem={rem} theme={theme} onClick={actions.forward} />
        <ToolbarButton icon={stopIcon ? "close" : "reload"} enabled rem={rem} theme={theme} onClick={actions.reload} />
        {layout.tabRow ? <AddressField url={state.url} actions={actions} rem={rem} theme={theme} /> : strip}
        {extensions?.onToolbar && extensions.actions.length > 0 && (
          <ExtensionToolbar
            view={extensions}
            shown={extensionSlots.shown}
            actions={actions.extensions}
            anchor={extensionAnchors.popup}
            puzzle={extensionAnchors.puzzle}
            onTooltip={extensionAnchors.onTooltip}
            rem={rem}
            theme={theme}
          />
        )}
        <ToolbarButton
          icon="select"
          iconSize={rem * 0.95}
          enabled
          active={grabActive}
          rem={rem}
          theme={theme}
          onClick={actions.grab}
        />
        <ToolbarButton
          icon="more"
          enabled
          rem={rem}
          theme={theme}
          nodeRef={extensions && !extensions.onToolbar ? extensionAnchors.popup : undefined}
          onClick={actions.tabMenu}
        />
        {record && <RecordToolbarPill view={record} actions={actions} rem={rem} theme={theme} />}
        {profiling && <ProfilingPill actions={actions} rem={rem} theme={theme} />}
      </Box>
    </>
  );
}

function ProfilingPill({ actions, rem, theme }: { actions: ChromeActions; rem: number; theme: Theme }) {
  const height = rem * 1.55;
  return (
    <Box
      style={{
        height,
        alignItems: "center",
        gap: rem * 0.4,
        padding: { left: rem * 0.7, right: rem * 0.7 },
        margin: { left: rem * 0.3 },
        background: mix(theme.red, theme.bg, 0.12),
        hoverBackground: theme.red,
        border: { width: 1, color: [255, 255, 255, 70] },
        flexShrink: 0,
      }}
      onClick={actions.profileStop}
    >
      <Box
        style={{
          width: rem * 0.55,
          height: rem * 0.55,
          background: [255, 255, 255, 255],
        }}
      />
      <Text style={{ fontSize: rem * 0.75, color: [255, 255, 255, 255], wrap: false, selectable: false }}>
        Profiling
      </Text>
    </Box>
  );
}


function seamRadius(radius: number, dock: "bottom" | "right" | null, side: "page" | "devtools") {
  if (!dock) return radius;
  if (side === "page") {
    return dock === "bottom"
      ? { topLeft: radius, topRight: radius, bottomLeft: 0, bottomRight: 0 }
      : { topLeft: radius, bottomLeft: radius, topRight: 0, bottomRight: 0 };
  }
  return dock === "bottom"
    ? { bottomLeft: radius, bottomRight: radius, topLeft: 0, topRight: 0 }
    : { topRight: radius, bottomRight: radius, topLeft: 0, bottomLeft: 0 };
}

const GLOW_PEAK_ALPHA = 140;

function AgentGlow({
  layout,
  theme,
  intensity,
}: {
  layout: ChromeLayout;
  theme: Theme;
  intensity: number;
}) {
  const dock = layout.devtools?.dock ?? null;
  const page = layout.page;
  const depth = Math.min(
    Math.max(12, Math.round(layout.rem * 1.6)),
    Math.floor(Math.min(page.width, page.height) / 2),
  );
  const base = seamRadius(layout.radius, dock, "page");
  const r =
    typeof base === "number"
      ? { topLeft: base, topRight: base, bottomRight: base, bottomLeft: base }
      : base;
  const level = (peak: number) =>
    withAlpha(theme.accent, Math.round(GLOW_PEAK_ALPHA * intensity * peak));
  const fade = (from: [number, number], to: [number, number]) => ({
    from,
    to,
    stops: [
      { at: 0, color: level(1) },
      { at: 0.35, color: level(0.42) },
      { at: 0.7, color: level(0.09) },
      { at: 1, color: level(0) },
    ],
  });
  const strip = (
    key: string,
    inset: { top: number; left: number },
    width: number,
    height: number,
    cornerRadius: Record<string, number>,
    axis: [[number, number], [number, number]],
  ) => (
    <Box
      key={key}
      style={{
        position: "absolute",
        inset,
        width,
        height,
        cornerRadius,
        background: fade(axis[0], axis[1]),
        pointerEvents: "none",
      }}
    />
  );
  return (
    <>
      {strip(
        "top",
        { top: page.y, left: page.x },
        page.width,
        depth,
        { topLeft: r.topLeft, topRight: r.topRight },
        [[0, 0], [0, 1]],
      )}
      {strip(
        "bottom",
        { top: page.y + page.height - depth, left: page.x },
        page.width,
        depth,
        { bottomLeft: r.bottomLeft, bottomRight: r.bottomRight },
        [[0, 1], [0, 0]],
      )}
      {strip(
        "left",
        { top: page.y, left: page.x },
        depth,
        page.height,
        { topLeft: r.topLeft, bottomLeft: r.bottomLeft },
        [[0, 0], [1, 0]],
      )}
      {strip(
        "right",
        { top: page.y, left: page.x + page.width - depth },
        depth,
        page.height,
        { topRight: r.topRight, bottomRight: r.bottomRight },
        [[1, 0], [0, 0]],
      )}
    </>
  );
}

function BrowserTabContents({
  layout,
  theme,
  tabs,
  tabActions,
  agentActive,
  coveredByReview,
}: {
  layout: ChromeLayout;
  theme: Theme;
  tabs: TabView[];
  tabActions: TabActions;
  agentActive: boolean;
  coveredByReview: boolean;
}) {
  const dock = layout.devtools?.dock ?? null;
  const frame = layout.frame;
  const pageRadius = layout.radius;
  return (
    <>
      {!coveredByReview && frame > 0 && (
        <Box
          style={{
            position: "absolute",
            inset: { top: layout.page.y - frame, left: layout.page.x - frame },
            width: layout.page.width + frame * 2,
            height: layout.page.height + frame * 2,
            cornerRadius: seamRadius(pageRadius + frame, dock, "page"),
            border: { width: frame, color: agentActive ? theme.accent : theme.frame },
          }}
        />
      )}
      {tabs.map((tab) => {
        const hidden = !tab.active || coveredByReview;
        const rect = hidden ? tab.rect : layout.page;
        return (
          <WebView
            key={tab.id}
            ref={tab.ref}
            src={tab.url}
            page={tab.page ?? undefined}
            hidden={hidden}
            backgroundThrottling={!tab.agentControlled}
            autoFocus={tab.active}
            devtools={false}
            partition={tab.partition ?? undefined}
            proxy={tab.proxy ?? undefined}
            preload={tab.preload ?? undefined}
            clipboardRead={tab.clipboardRead}
            extensions={tab.extensions ?? undefined}
            tab={tab.tab ?? undefined}
            browserWindowOptions={tab.transparent ? TRANSPARENT_WINDOW : undefined}
            style={{
              position: "absolute",
              inset: { top: rect.y, left: rect.x },
              width: rect.width,
              height: rect.height,
              cornerRadius: seamRadius(pageRadius, dock, "page"),
              background: theme.bg,
            }}
            onChange={(state) => tabActions.state(tab.id, state)}
            onOpenWindow={(details) => tabActions.openWindow(tab.id, details)}
            onContextMenu={(params) => tabActions.contextMenu(tab.id, params)}
            onDownload={(progress) => tabActions.download(progress)}
            onPointer={(event) => tabActions.pointer(tab.id, event)}
            onPermissionRequest={(request) => tabActions.permissionRequest(tab.id, request)}
            onPermissionCheck={(check) => tabActions.permissionCheck(check)}
            onDialog={(request) => tabActions.dialog(tab.id, request)}
            onClose={() => tabActions.closed(tab.id)}
          />
        );
      })}
    </>
  );
}

const TRANSPARENT_WINDOW = { transparent: true, backgroundColor: "#00000000" };

const DIVIDER_ACTIVE = [58, 96, 168, 255] as const;
const DIVIDER_GRIP = [118, 122, 132, 255] as const;

function DevtoolsPane({
  layout,
  theme,
  target,
  devtools,
  actions,
  dividerEngaged,
}: {
  layout: ChromeLayout;
  theme: Theme;
  target: TabView["ref"] | null;
  devtools: DevtoolsView;
  actions: ChromeActions;
  dividerEngaged: boolean;
}) {
  const rect = layout.devtools!;
  const frame = layout.frame;
  const pageRadius = layout.radius;
  const horizontal = rect.dock === "bottom";
  const grab = Math.max(8, Math.round(layout.rem * 0.5));
  const divider = horizontal
    ? { x: rect.x, y: rect.y - grab + 2, width: rect.width, height: grab }
    : { x: rect.x - grab + 2, y: rect.y, width: grab, height: rect.height };
  const gripAlong = (offset: number) =>
    horizontal
      ? { top: Math.round(divider.height / 2) - 1, left: Math.round(divider.width / 2) + offset - 1 }
      : { top: Math.round(divider.height / 2) + offset - 1, left: Math.round(divider.width / 2) - 1 };
  return (
    <>
      <Box
        style={{
          position: "absolute",
          inset: { top: rect.y - frame, left: rect.x - frame },
          width: rect.width + frame * 2,
          height: rect.height + frame * 2,
          cornerRadius: seamRadius(pageRadius + frame, rect.dock, "devtools"),
          border: { width: frame, color: theme.frame },
        }}
      />
      {target && (
        <DevTools
          target={target}
          dock={devtools.dock}
          panel={devtools.panel ?? undefined}
          onAction={actions.devtoolsAction}
          style={{
            position: "absolute",
            inset: { top: rect.y, left: rect.x },
            width: rect.width,
            height: rect.height,
            cornerRadius: seamRadius(pageRadius, rect.dock, "devtools"),
            background: theme.bg,
          }}
        />
      )}
      <Box
        id="devtools-divider"
        style={{
          position: "absolute",
          inset: { top: divider.y, left: divider.x },
          width: divider.width,
          height: divider.height,
          background: dividerEngaged ? [...DIVIDER_ACTIVE] : undefined,
          pointerShape: horizontal ? "ns-resize" : "ew-resize",
        }}
        onDrag={actions.devtoolsDividerDrag}
        onMouseEnter={() => actions.devtoolsDividerHover(true)}
        onMouseLeave={() => actions.devtoolsDividerHover(false)}
      >
        {[-7, 0, 7].map((offset) => (
          <Box
            key={offset}
            style={{
              position: "absolute",
              inset: gripAlong(offset),
              width: 2,
              height: 2,
              background: dividerEngaged ? [235, 238, 245, 255] : [...DIVIDER_GRIP],
            }}
          />
        ))}
      </Box>
    </>
  );
}

const GRAB_ACTIVE: Rgba = [0xb3, 0x45, 0xa0, 255];

function ToolbarButton({
  icon,
  iconSize,
  enabled,
  active = false,
  rem,
  theme,
  nodeRef,
  onClick,
}: {
  icon: IconName;
  iconSize?: number;
  enabled: boolean;
  active?: boolean;
  rem: number;
  theme: Theme;
  nodeRef?: RefObject<NodeHandle | null>;
  onClick(): void;
}) {
  const color = !enabled ? theme.disabled : active ? GRAB_ACTIVE : theme.muted;
  return (
    <Box
      ref={nodeRef}
      style={{
        width: rem * 1.5,
        height: rem * 1.5,
        alignItems: "center",
        justifyContent: "center",
        background: active ? theme.hover : undefined,
        hoverBackground: enabled ? theme.hover : undefined,
        flexShrink: 0,
      }}
      onClick={enabled ? onClick : undefined}
    >
      <Icon icon={icon} size={iconSize ?? rem * 1.1} color={color} />
    </Box>
  );
}

