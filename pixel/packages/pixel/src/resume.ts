import { createHash } from "node:crypto";
import path from "node:path";

export const RESUME_TOKEN_ENV = "OSC7577_TOKEN";
export const RESUME_LAUNCHER_ENV = "PIXEL_RESUME_LAUNCHER";

const MAX_REPORT_BYTES = 2048;
const MAX_ARGS = 64;
const TOKEN = /^[A-Za-z0-9_-]{22,64}$/;

export interface ResumeLauncher {
  pid: number;
  command: string[];
  cwd: string;
}

export type ResumeResult = "reported" | "unsupported" | "too-large" | "invalid";

export interface ResumeReporter {
  readonly supported: boolean;
  report(args: string[] | null): ResumeResult;
  clear(): void;
}

export function parseResumeLauncher(text: string | undefined): ResumeLauncher | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<ResumeLauncher>;
    if (!Number.isInteger(parsed.pid) || typeof parsed.cwd !== "string") return null;
    if (!Array.isArray(parsed.command) || !parsed.command.every((part) => typeof part === "string")) return null;
    return { pid: parsed.pid!, command: parsed.command, cwd: parsed.cwd };
  } catch {
    return null;
  }
}

const hasControl = (text: string) => /[\u0000-\u001f\u007f-\u009f]/.test(text);
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

function signed(token: string, pairs: string[]): string {
  const body = pairs.join(":");
  const mac = createHash("sha256").update(`${body}:${token}`).digest("hex");
  return `${body}:mac=${mac}`;
}

export function resumeReportBody(
  token: string,
  launcher: ResumeLauncher,
  args: string[] | null,
  now = Math.floor(Date.now() / 1000),
): { body: string } | { error: "too-large" | "invalid" } {
  const head = [`pid=${launcher.pid}`, `time=${now}`];
  if (args === null) return { body: signed(token, [...head, "clear=1"]) };
  const argv = [...launcher.command, ...args];
  const program = argv[0] ?? "";
  const programOk = program !== "" && !program.startsWith("-") && (!program.includes("/") || path.isAbsolute(program));
  if (!programOk || !path.isAbsolute(launcher.cwd) || [...argv, launcher.cwd].some(hasControl)) return { error: "invalid" };
  if (argv.length > MAX_ARGS) return { error: "too-large" };
  const body = signed(token, [...head, `argv=${argv.map(b64).join(",")}`, `cwd=${b64(launcher.cwd)}`]);
  if (`\x1b]7577;${body}\x1b\\`.length > MAX_REPORT_BYTES) return { error: "too-large" };
  return { body };
}

export function createResumeReporter(
  token: string | undefined,
  launcher: ResumeLauncher | null,
  write: (body: string) => void,
): ResumeReporter {
  const usable = token && TOKEN.test(token) ? token : null;
  const send = (args: string[] | null): ResumeResult => {
    if (!usable || !launcher) return "unsupported";
    const result = resumeReportBody(usable, launcher, args);
    if ("error" in result) {
      send(null);
      return result.error;
    }
    write(result.body);
    return "reported";
  };
  return {
    supported: usable != null && launcher != null,
    report: send,
    clear() {
      send(null);
    },
  };
}
