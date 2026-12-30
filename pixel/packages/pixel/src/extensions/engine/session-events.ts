import { app, ipcMain } from "electron";
import type { IpcMainEvent, IpcMainInvokeEvent, Session, WebContents } from "electron";

type Invoked = (event: IpcMainInvokeEvent, ...args: any[]) => unknown;
type Sent = (event: IpcMainEvent, ...args: any[]) => void;
type Created = (contents: WebContents) => void;

const invoked = new Map<string, WeakMap<Session, Invoked>>();
const sent = new Map<string, WeakMap<Session, Sent>>();
let created: WeakMap<Session, Created[]> | null = null;

export function handleFrom(session: Session, channel: string, handler: Invoked) {
  let handlers = invoked.get(channel);
  if (!handlers) {
    const bySession = (handlers = new WeakMap<Session, Invoked>());
    invoked.set(channel, bySession);
    ipcMain.handle(channel, (event, ...args) => {
      const run = bySession.get(event.sender.session);
      if (!run) throw new Error(`${channel} is only available to extensions`);
      return run(event, ...args);
    });
  }
  handlers.set(session, handler);
}

export function listenFrom(session: Session, channel: string, listener: Sent) {
  let listeners = sent.get(channel);
  if (!listeners) {
    const bySession = (listeners = new WeakMap<Session, Sent>());
    sent.set(channel, bySession);
    ipcMain.on(channel, (event, ...args) => bySession.get(event.sender.session)?.(event, ...args));
  }
  listeners.set(session, listener);
}

export function onContentsCreated(session: Session, listener: Created) {
  if (!created) {
    const bySession = (created = new WeakMap<Session, Created[]>());
    app.on("web-contents-created", (_event, contents) => {
      for (const run of bySession.get(contents.session) ?? []) run(contents);
    });
  }
  created.set(session, [...(created.get(session) ?? []), listener]);
}
