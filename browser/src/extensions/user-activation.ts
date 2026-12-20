import { app, webContents as allWebContents } from "electron";
import type { WebContents } from "electron";

// Chrome's transient user activation lasts five seconds.
export const USER_ACTIVATION_MS = 5_000;
const ACTIVATING_INPUT = new Set(["mouseDown", "mouseUp", "rawKeyDown", "keyDown", "touchEnd", "gestureTap"]);

const lastInput = new WeakMap<WebContents, number>();
const watched = new WeakSet<WebContents>();
let listening = false;

function watchInput(contents: WebContents) {
  if (watched.has(contents)) return;
  watched.add(contents);
  contents.on("input-event", (_event, input) => {
    if (ACTIVATING_INPUT.has(input.type)) lastInput.set(contents, Date.now());
  });
}

// Whether the user clicked or typed anywhere in this page in the last five
// seconds. Stock Electron can't tell which frame got the input.
export function hadRecentInput(contents: WebContents): boolean {
  return Date.now() - (lastInput.get(contents) ?? 0) <= USER_ACTIVATION_MS;
}

export function listenForUserActivation() {
  if (listening) return;
  listening = true;
  for (const contents of allWebContents.getAllWebContents()) watchInput(contents);
  app.on("web-contents-created", (_event, contents) => watchInput(contents));
}
