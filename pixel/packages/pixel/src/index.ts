/// <reference path="../electron/electron.d.ts" preserve="true" />
export { displayHz } from "./scale";
export { createRoot } from "./root";
export type { ProxySetting } from "./web/browser-session";
export type { LoadOptions, Root, RootOptions } from "./root";
export type { RelaunchRequest } from "./relaunch";
export type { ResumeLauncher, ResumeResult } from "./resume";
export { WebView } from "./webview";
export { createPage, zoomPages } from "./page";
export type { Page, PageHandle, PageHandlers, PageOptions } from "./page";
export { initialWebViewState } from "./web/types";
export type {
  DialogAnswer,
  DialogRequest,
  DialogType,
  DownloadProgress,
  OpenWindowDecision,
  OpenWindowPolicy,
  PermissionCheck,
  PermissionCheckAnswer,
  PermissionRequest,
  MediaCapture,
  BrowserWindowOptions,
  WebViewHandle,
  WebViewProps,
  WebViewRecording,
  WebViewState,
} from "./webview";
export * from "./extensions";
export { ExtensionView, useExtensionActions } from "./extensions/view";
export type { ExtensionViewProps, PopupLayout } from "./extensions/view";
export { DevTools } from "./devtools";
export { useRect, type RectOptions } from "./layout";
export { useTerminalVisible } from "./registry";
export { Video, useVideoInfo, useVideoState, useVideoTime } from "./video";
export type { SeekOptions, VideoFit, VideoHandle, VideoProps, VideoRange } from "./video";
export type { Rect } from "./devtools-layout";
export type { DevToolsProps } from "./devtools";
export type { DevtoolsDock } from "./web/types";
export type { ZoomDirection } from "./web/zoom";
export type { TerminalTheme } from "./web/session";
export { QUIT_URL, defaultOpenWindow } from "./web/policy";
export { clearFavicons } from "./web/client";
export { browserSupport, installBrowser, installBrowserLibraries, installBrowserSandbox, libraryInstallCommand, type BrowserSupport } from "./browser";

export {
  Box,
  Text,
  Input,
  Image,
  MarkedText,
  Path,
  PasteEvent,
  Markdown,
  MARKDOWN_LAYOUT,
  Link,
  appLog,
  useTerminalColors,
  setClipboard,
  requestClipboardImage,
  requestIdle,
  highlight,
  shader,
  ShaderError,
  diff,
  parseMarkdown,
  prepareFonts,
  HIGHLIGHT_CAPTURES,
  Surface,
  SurfaceCapture,
  videoInfo,
  videoStill,
  captureFilmstrip,
  encodeRecording,
  engineLogs,
  useStore,
  cancelable,
} from "./react";
export type { LogRow, LogBuffer, Idle } from "./react";
export type { TerminalStream, TrackpadHelper } from "./react/native";
export { STREAM_ENV, STREAM_SIZE_ENV, TERMINAL_ENV, streamFromEnv, streamed, terminalFromEnv } from "./terminal/stream";
export type {
  BoxProps,
  TextProps,
  TextSpan,
  Shader,
  ShaderParam,
  ShaderParamType,
  ShaderUse,
  InputProps,
  InputGutter,
  ImageProps,
  ImageAdvancedProps,
  MarkedTextProps,
  MarkRef,
  PathProps,
  ShapeStroke,
  ClickEvent,
  ContextMenuEvent,
  DragEvent,
  EventMods,
  MouseMoveEvent,
  MouseDownEvent,
  KeyEvent,
  PointerHandlers,
  PropagatingEvent,
  ScrollEvent,
  WheelEvent,
  PointerEvent,
  PastedImage,
  PasteSource,
  CaretInfo,
  CaretShape,
  ChangeInfo,
  InputLine,
  ChangeSource,
  ContainerSelection,
  CopyEvent,
  CopyPart,
  SelectionPart,
  NodeHandle,
  Color,
  Edges,
  Ellipsis,
  Filter,
  LinearGradient,
  Mask,
  MaskStop,
  InsetEdges,
  InsetValue,
  BlendMode,
  PointerShape,
  ScrollbarStyle,
  Style,
  FontFace,
  FontFamily,
  ProgramStatus,
  DeviceInfo,
  EngineInfo,
  DefaultMenu,
  DefaultMenuEntry,
  EngineKeyEvent,
  KeyMods,
  Rgba,
  TerminalColors,
  SurfaceFrame,
  SurfaceTexture,
  StillOptions,
  VideoInfo,
  VideoState,
  VideoStats,
  VideoStill,
  CaptureStats,
  CaptureFrameMeta,
  CaptureIndex,
  MarkdownLabels,
  MarkdownLayout,
  MarkdownProps,
  MarkdownShader,
  MarkdownTheme,
  LinkProps,
  MarkdownBlock,
  HighlightSpan,
  DiffRow,
} from "./react";
export { makeTheme } from "./theme";
export type { Theme } from "./theme";
export { CanvasTransform } from "./canvas-transform";
