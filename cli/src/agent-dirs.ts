import os from "node:os";
import path from "node:path";

const CONFIG_DIR_VARIABLES: Record<string, string> = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
};

export function hasConfigDirOverride(agent: string): boolean {
  const value = process.env[CONFIG_DIR_VARIABLES[agent] ?? ""];
  return !!value && path.isAbsolute(value);
}

export function agentSkillsDir(agent: string, location: string): string {
  const [configDir, ...rest] = location.split("/");
  const override = process.env[CONFIG_DIR_VARIABLES[agent] ?? ""];
  const root = override ? path.resolve(override) : path.join(os.homedir(), configDir);
  return path.join(root, ...rest);
}
