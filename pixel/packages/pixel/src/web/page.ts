import type { PageHost } from "./host";
import type { DevtoolsWindow } from "./devtools";
import type { PopupWindow } from "./popup";
import type { PageInput } from "./input";
import type { methods } from "./protocol";

type Input = Pick<PageInput, "pointer" | "wheel" | "key" | "pasteEvent" | "selectionText">;
export type Tools = Pick<DevtoolsWindow, "cursorShape" | "resize" | "setDock" | "showPanel"> & { input: Input };
type Popup = Pick<PopupWindow, "cursorShape" | "state" | "close"> & { input: Input };

type Callbacks = Extract<keyof PageHost, `on${string}`>;
type Api = Pick<PageHost, typeof methods[number] | "show" | "closed" | "currentState" | "frameSize" | "stop" | "cursorShape" | "openDevtools" | "devtoolsFocused">;
export type EngineStatus = "downloading" | "ready" | Error;

export type Page = Api & Partial<Pick<PageHost, Callbacks>> & {
  setTheme?(theme: import("./session").TerminalTheme): void;
  engine?: EngineStatus;
  onEngine?: ((status: EngineStatus) => void) | null;
  popup: Popup | null;
  devtools: Tools | null;
};
