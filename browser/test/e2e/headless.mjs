import { expect } from "testingterm";
import { AGENT, CLI } from "./harness.mjs";

export async function openHeadless(launch, box, args, options = {}) {
  const term = box.run(launch, ["node", CLI, "--headless", ...args], { capabilities: "xterm", ...options });
  await expect(term).toHaveExited({ code: 0 }, { timeout: 60000 });
  await expect(term).toHaveText(/browser id: \S+/);
  const key = (await term.screen()).text.match(/browser id: (\S+)/)[1];
  return {
    key,
    term,
    action: (...command) => box.cli(["action", "--browser", key, "--", ...command], { TERMINAL_BROWSER_AGENT: AGENT }),
    evaluate: async (source) =>
      JSON.parse(await box.cli(["action", "--browser", key, "--", "eval", source], { TERMINAL_BROWSER_AGENT: AGENT })),
  };
}

export const only = async (box) => (await box.browsers())[0];
