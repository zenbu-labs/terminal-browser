const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { afterEach, beforeEach, test } = require("node:test");

const { linkSkills } = require("../dist/setup.js");

const VARIABLES = ["HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_STATE_HOME", "AGENT_SKILLS_HOME", "TERMINAL_BROWSER_DIST_ROOT"];
const saved = Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]]));
let tmp;
let home;
let skillLink;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tb-setup-")));
  home = path.join(tmp, "home");
  const dist = path.join(tmp, "dist");
  fs.mkdirSync(path.join(dist, "skills", "default", "terminal-browser"), { recursive: true });
  fs.writeFileSync(path.join(dist, "skills", "manifest"), "agent claude .claude/skills\nskill terminal-browser\n");
  fs.mkdirSync(home);
  for (const name of VARIABLES) delete process.env[name];
  process.env.HOME = home;
  process.env.XDG_STATE_HOME = path.join(tmp, "state");
  process.env.AGENT_SKILLS_HOME = path.join(tmp, "shared");
  process.env.TERMINAL_BROWSER_DIST_ROOT = dist;
  skillLink = (dir) => path.join(dir, "skills", "terminal-browser");
});

afterEach(() => {
  for (const name of VARIABLES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("skips a default config dir that does not exist", () => {
  linkSkills();
  assert.equal(fs.existsSync(path.join(home, ".claude")), false);
});

test("creates a missing config dir named by CLAUDE_CONFIG_DIR", () => {
  const profile = path.join(home, ".claude-work");
  process.env.CLAUDE_CONFIG_DIR = profile;
  assert.deepEqual(linkSkills().linkedAgents, ["claude"]);
  assert.equal(fs.lstatSync(skillLink(profile)).isSymbolicLink(), true);
});

test("does not create a relative CLAUDE_CONFIG_DIR under the working directory", () => {
  const cwd = process.cwd();
  process.chdir(tmp);
  try {
    process.env.CLAUDE_CONFIG_DIR = "~/.claude-work";
    assert.deepEqual(linkSkills().linkedAgents, []);
    assert.equal(fs.existsSync(path.join(tmp, "~")), false);
  } finally {
    process.chdir(cwd);
  }
});

test("keeps a link reached through an alias of a recorded path", () => {
  const real = path.join(home, "profiles", "work");
  fs.mkdirSync(path.join(real, "skills"), { recursive: true });
  fs.symlinkSync(real, path.join(home, ".claude"));
  const state = path.join(tmp, "state", "terminal-browser");
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "skills.links"), skillLink(path.join(home, ".claude")) + "\n");
  fs.symlinkSync(path.join(tmp, "dist", "skills", "default", "terminal-browser"), skillLink(real));

  process.env.CLAUDE_CONFIG_DIR = real;
  linkSkills();
  assert.equal(fs.lstatSync(skillLink(real)).isSymbolicLink(), true);
});
