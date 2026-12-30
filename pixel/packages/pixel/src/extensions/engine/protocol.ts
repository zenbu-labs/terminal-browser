import type { ArgSpec } from "./validate";

export interface ApiNamespace {
  methods: readonly string[];
  events: readonly string[];
  settings?: Record<string, ArgSpec>;
}

export const API_SPEC = {
  extension: {
    methods: ["isAllowedFileSchemeAccess", "isAllowedIncognitoAccess", "setUpdateUrlData"],
    events: [],
  },
  tabs: {
    methods: [
      "get",
      "getCurrent",
      "query",
      "create",
      "update",
      "remove",
      "reload",
      "duplicate",
      "move",
      "highlight",
      "discard",
      "goBack",
      "goForward",
      "captureVisibleTab",
      "getZoom",
      "setZoom",
      "getZoomSettings",
      "detectLanguage",
      "group",
      "ungroup",
    ],
    events: [
      "onCreated",
      "onUpdated",
      "onActivated",
      "onRemoved",
      "onMoved",
      "onHighlighted",
      "onActiveChanged",
      "onHighlightChanged",
      "onSelectionChanged",
    ],
  },
  windows: {
    methods: ["get", "getCurrent", "getLastFocused", "getAll", "create", "update", "remove", "closeSelf"],
    events: ["onCreated", "onRemoved", "onFocusChanged", "onBoundsChanged"],
  },
  management: {
    methods: [
      "getAll",
      "get",
      "getSelf",
      "getPermissionWarningsById",
      "getPermissionWarningsByManifest",
      "setEnabled",
      "uninstall",
      "uninstallSelf",
      "launchApp",
      "createAppShortcut",
      "setLaunchType",
      "generateAppForLink",
    ],
    events: ["onInstalled", "onUninstalled", "onEnabled", "onDisabled"],
  },
  runtime: {
    methods: [
      "openOptionsPage",
      "setUninstallURL",
      "requestUpdateCheck",
      "watchSenderTabs",
      "getContexts",
      "sendNativeMessage",
      "nativeConnect",
      "nativePost",
      "nativeDisconnect",
    ],
    events: ["onInstalled", "onStartup", "senderTabs", "nativeMessage", "nativeDisconnect"],
  },
  action: {
    methods: [
      "setTitle",
      "getTitle",
      "setIcon",
      "setPopup",
      "getPopup",
      "setBadgeText",
      "getBadgeText",
      "setBadgeBackgroundColor",
      "getBadgeBackgroundColor",
      "setBadgeTextColor",
      "getBadgeTextColor",
      "enable",
      "disable",
      "isEnabled",
      "openPopup",
      "getUserSettings",
    ],
    events: ["onClicked", "onUserSettingsChanged"],
  },
  contextMenus: {
    methods: ["remove", "removeAll", "create", "update"],
    events: ["onClicked", "onclick"],
  },
  commands: {
    methods: ["getAll"],
    events: ["onCommand"],
  },
  omnibox: {
    methods: ["setDefaultSuggestion", "sendSuggestions"],
    events: ["onInputStarted", "onInputChanged", "onInputEntered", "onInputCancelled", "onDeleteSuggestion", "onActionExecuted"],
  },
  sidePanel: {
    methods: ["setOptions", "getOptions", "setPanelBehavior", "getPanelBehavior", "open", "close", "getLayout"],
    events: ["onOpened", "onClosed"],
  },
  notifications: {
    methods: ["create", "update", "clear", "getAll", "getPermissionLevel"],
    events: ["onClosed", "onClicked", "onButtonClicked", "onPermissionLevelChanged", "onShowSettings"],
  },
  permissions: {
    methods: ["contains", "getAll"],
    events: ["onAdded", "onRemoved"],
  },
  cookies: {
    methods: ["get", "getAll", "set", "remove", "getAllCookieStores"],
    events: ["onChanged"],
  },
  webNavigation: {
    methods: ["getFrame", "getAllFrames"],
    events: [
      "onBeforeNavigate",
      "onCommitted",
      "onDOMContentLoaded",
      "onCompleted",
      "onErrorOccurred",
      "onCreatedNavigationTarget",
      "onReferenceFragmentUpdated",
      "onTabReplaced",
      "onHistoryStateUpdated",
    ],
  },
  tabGroups: {
    methods: ["get", "query", "update", "move"],
    events: ["onCreated", "onUpdated", "onMoved", "onRemoved"],
  },
  browsingData: {
    methods: [
      "remove",
      "removeAppcache",
      "removeCache",
      "removeCacheStorage",
      "removeCookies",
      "removeDownloads",
      "removeFileSystems",
      "removeFormData",
      "removeHistory",
      "removeIndexedDB",
      "removeLocalStorage",
      "removePasswords",
      "removePluginData",
      "removeServiceWorkers",
      "removeWebSQL",
      "settings",
    ],
    events: [],
  },
  search: {
    methods: ["query"],
    events: [],
  },
  topSites: {
    methods: ["get"],
    events: [],
  },
  pageCapture: {
    methods: ["saveAsMHTML"],
    events: [],
  },
  declarativeContent: {
    methods: ["addRules", "getRules", "removeRules"],
    events: ["inject"],
  },
  tts: {
    methods: ["speak", "stop", "pause", "resume", "isSpeaking", "getVoices"],
    events: ["onEvent", "onVoicesChanged"],
  },
  ttsEngine: {
    methods: ["updateVoices", "sendTtsEvent", "sendTtsAudio", "updateLanguage"],
    events: [
      "onSpeak",
      "onSpeakWithAudioStream",
      "onStop",
      "onPause",
      "onResume",
      "onInstallLanguageRequest",
      "onUninstallLanguageRequest",
      "onLanguageStatusRequest",
    ],
  },
  identity: {
    methods: [
      "launchWebAuthFlow",
      "getAuthToken",
      "removeCachedAuthToken",
      "clearAllCachedAuthTokens",
      "getProfileUserInfo",
      "getAccounts",
    ],
    events: ["onSignInChanged"],
  },
  privacy: {
    methods: ["get", "set", "clear"],
    events: ["onChange"],
    settings: {
      "services.alternateErrorPagesEnabled": { type: "boolean" },
      "services.autofillAddressEnabled": { type: "boolean" },
      "services.autofillCreditCardEnabled": { type: "boolean" },
      "services.autofillEnabled": { type: "boolean" },
      "services.passwordSavingEnabled": { type: "boolean" },
      "services.safeBrowsingEnabled": { type: "boolean" },
      "services.safeBrowsingExtendedReportingEnabled": { type: "boolean" },
      "services.searchSuggestEnabled": { type: "boolean" },
      "services.spellingServiceEnabled": { type: "boolean" },
      "services.translationServiceEnabled": { type: "boolean" },
    },
  },
} satisfies Record<string, ApiNamespace>;

export type ApiSpec = typeof API_SPEC;

export const API_METHODS = new Set(
  Object.entries(API_SPEC).flatMap(([namespace, api]) => api.methods.map((method) => `${namespace}.${method}`)),
);

export const API_EVENTS = new Set(
  Object.entries(API_SPEC).flatMap(([namespace, api]) => api.events.map((event) => `${namespace}.${event}`)),
);

export const EVENT_CHANNEL = "pixel-ext:event";
export const LISTEN_CHANNEL = "pixel-ext:listen";
export const UNLISTEN_CHANNEL = "pixel-ext:unlisten";
export const READY_CHANNEL = "pixel-ext:ready";

export function channelFor(method: string): string {
  return `pixel-ext:${method}`;
}
