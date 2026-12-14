const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const { afterEach, test } = require("node:test");

const { agentSkillsDir } = require("../dist/agent-dirs.js");

const VARIABLES = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"];
const saved = Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of VARIABLES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

test("defaults to the home directory", () => {
  for (const name of VARIABLES) delete process.env[name];
  assert.equal(agentSkillsDir("claude", ".claude/skills"), path.join(os.homedir(), ".claude", "skills"));
  assert.equal(agentSkillsDir("codex", ".codex/skills"), path.join(os.homedir(), ".codex", "skills"));
});

test("CLAUDE_CONFIG_DIR replaces ~/.claude", () => {
  process.env.CLAUDE_CONFIG_DIR = path.resolve("/tmp/claude-alt");
  assert.equal(agentSkillsDir("claude", ".claude/skills"), path.resolve("/tmp/claude-alt/skills"));
});

test("CODEX_HOME replaces ~/.codex", () => {
  process.env.CODEX_HOME = path.resolve("/tmp/codex-alt");
  assert.equal(agentSkillsDir("codex", ".codex/skills"), path.resolve("/tmp/codex-alt/skills"));
});

test("an empty variable is ignored", () => {
  process.env.CLAUDE_CONFIG_DIR = "";
  assert.equal(agentSkillsDir("claude", ".claude/skills"), path.join(os.homedir(), ".claude", "skills"));
});

test("other agents ignore both variables", () => {
  process.env.CLAUDE_CONFIG_DIR = path.resolve("/tmp/claude-alt");
  process.env.CODEX_HOME = path.resolve("/tmp/codex-alt");
  assert.equal(agentSkillsDir("cursor", ".cursor/skills"), path.join(os.homedir(), ".cursor", "skills"));
});
