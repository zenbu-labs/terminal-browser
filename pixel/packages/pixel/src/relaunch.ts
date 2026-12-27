export const RELAUNCH_FD_ENV = "PIXEL_RELAUNCH_FD";
export const RELAUNCH_FD = 3;

export interface RelaunchRequest {
  args: string[];
  env?: Record<string, string>;
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

function relaunchRequest(parsed: { args?: unknown; env?: unknown }): RelaunchRequest | null {
  if (!strings(parsed.args)) return null;
  const env = parsed.env ?? {};
  if (typeof env !== "object" || env === null || !strings(Object.values(env))) return null;
  return { args: parsed.args, env: env as Record<string, string> };
}

export interface AppReport {
  relaunch: RelaunchRequest | null;
  exited: number | null;
}

export const relaunchLine = (request: RelaunchRequest) => `${JSON.stringify(request)}\n`;
export const exitedLine = (code: number) => `${JSON.stringify({ exited: code })}\n`;

export function readReport(text: string): AppReport {
  const report: AppReport = { relaunch: null, exited: null };
  for (const line of text.split("\n").slice(0, -1)) {
    let parsed: { args?: unknown; env?: unknown; exited?: unknown };
    try {
      parsed = JSON.parse(line) as typeof parsed;
    } catch {
      continue;
    }
    if (typeof parsed.exited === "number") report.exited = parsed.exited;
    else report.relaunch ??= relaunchRequest(parsed);
  }
  return report;
}
