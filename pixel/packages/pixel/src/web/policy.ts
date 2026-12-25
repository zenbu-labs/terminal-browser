import type { DialogRequest, DialogAnswer } from "./dialogs";
export const QUIT_URL = "pixel://quit";

export type OpenWindowDecision = "popup" | "deny" | "navigate";
export type OpenWindowPolicy = OpenWindowDecision | ((details: Electron.HandlerDetails) => OpenWindowDecision);

export function defaultOpenWindow(details: Electron.HandlerDetails): OpenWindowDecision {
  return details.disposition === "new-window" ? "popup" : "navigate";
}

export function decideOpenWindow(policy: OpenWindowPolicy | undefined, details: Electron.HandlerDetails) {
  if (typeof policy === "function") return policy(details);
  return policy ?? defaultOpenWindow(details);
}

export function persistentPartition(partition: string): string {
  return partition.startsWith("persist:") ? partition : `persist:${partition}`;
}

export function memoryPartition(partition: string): string {
  return partition.replace(/^persist:/, "");
}

export function unansweredDialog(request: Pick<DialogRequest, "type">): DialogAnswer {
  return { accepted: request.type === "beforeunload" };
}
