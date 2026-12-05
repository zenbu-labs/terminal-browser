import fs from "node:fs";
import path from "node:path";

import { app, ipcMain } from "electron";
import type { IpcMainEvent, Session, WebContents } from "electron";

export type DialogType = "alert" | "confirm" | "prompt" | "beforeunload";

export interface DialogRequest {
  type: DialogType;
  message: string;
  defaultText: string;
  origin: string;
  embedder: string;
  reload: boolean;
  signal: AbortSignal;
}

export interface DialogAnswer {
  accepted: boolean;
  text?: string;
}

export type DialogHandler = (request: DialogRequest) => Promise<DialogAnswer>;

export type DialogQuestion = Pick<DialogRequest, "type" | "message" | "defaultText" | "origin"> & {
  reload?: boolean;
};

export function unansweredDialog(request: Pick<DialogRequest, "type">): DialogAnswer {
  return { accepted: request.type === "beforeunload" };
}

const PROMPT_CHANNEL = "pixel:prompt";

// Electron replaces window.prompt with a function that throws, so pages get one that asks over a blocking IPC call.
const PROMPT_PRELOAD_SOURCE = `const { contextBridge, ipcRenderer } = require("electron");
contextBridge.executeInMainWorld({
  func: (ask) => {
    window.prompt = function prompt(message = "", defaultValue = "") {
      return ask(String(message), String(defaultValue));
    };
  },
  args: [(message, defaultValue) => ipcRenderer.sendSync(${JSON.stringify(PROMPT_CHANNEL)}, message, defaultValue)],
});
`;

type PromptAsker = (event: IpcMainEvent, message: string, defaultText: string) => void;

const promptAskers = new Map<number, PromptAsker>();
let promptPreloadFile: string | null = null;

function promptPreloadPath(): string {
  if (!promptPreloadFile) {
    promptPreloadFile = path.join(app.getPath("userData"), "pixel-prompt-preload.js");
    fs.writeFileSync(promptPreloadFile, PROMPT_PRELOAD_SOURCE);
    ipcMain.on(PROMPT_CHANNEL, (event: IpcMainEvent, message: unknown, defaultText: unknown) => {
      const ask = promptAskers.get(event.sender.id);
      if (ask) ask(event, String(message), String(defaultText));
      else event.returnValue = null;
    });
  }
  return promptPreloadFile;
}

export function enablePagePrompts(target: Session): void {
  target.registerPreloadScript({ type: "frame", filePath: promptPreloadPath() });
}

interface RunDialogInfo {
  frame: { origin: string } | null;
  dialogType: "alert" | "confirm" | "prompt";
  messageText: string;
  defaultPromptText: string;
}

type RunDialogCallback = (success: boolean, userInput: string) => void;

export class PageDialogs {
  private readonly open = new Map<AbortController, number>();

  constructor(private readonly handler: () => DialogHandler | null) {}

  watch(contents: WebContents) {
    const id = contents.id;
    const electronEvents = contents as unknown as NodeJS.EventEmitter;
    electronEvents.removeAllListeners("-run-dialog");
    electronEvents.on("-run-dialog", (info: RunDialogInfo, callback: RunDialogCallback) => {
      void this.ask(contents, {
        type: info.dialogType,
        message: info.messageText,
        defaultText: info.defaultPromptText,
        origin: info.frame?.origin ?? "",
      }).then((answer) => {
        if (!contents.isDestroyed()) callback(answer.accepted, answer.text ?? "");
      });
    });
    electronEvents.on("-cancel-dialogs", () => this.dismiss(id));
    promptAskers.set(id, (event, message, defaultText) => {
      void this.ask(contents, {
        type: "prompt",
        message,
        defaultText,
        origin: event.senderFrame?.origin ?? "",
      }).then((answer) => {
        if (!contents.isDestroyed()) event.returnValue = answer.accepted ? (answer.text ?? "") : null;
      });
    });
    contents.once("destroyed", () => {
      promptAskers.delete(id);
      this.dismiss(id);
    });
  }

  ask(contents: WebContents, question: DialogQuestion): Promise<DialogAnswer> {
    const handler = this.handler();
    if (!handler) return Promise.resolve(unansweredDialog(question));
    const cancel = new AbortController();
    this.open.set(cancel, contents.id);
    return new Promise<DialogAnswer>((resolve) => {
      let answered = false;
      const answer = (result: DialogAnswer) => {
        if (answered) return;
        answered = true;
        this.open.delete(cancel);
        resolve(result);
      };
      cancel.signal.addEventListener("abort", () => answer({ accepted: false }));
      handler({
        type: question.type,
        message: question.message,
        defaultText: question.defaultText,
        origin: question.origin,
        embedder: originOf(contents.getURL()),
        reload: question.reload ?? false,
        signal: cancel.signal,
      }).then(answer, () => answer({ accepted: false }));
    });
  }

  dismiss(contentsId?: number) {
    for (const [cancel, id] of [...this.open]) {
      if (contentsId === undefined || id === contentsId) cancel.abort();
    }
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}
