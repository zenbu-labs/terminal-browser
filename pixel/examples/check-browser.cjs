const { createInterface } = require("node:readline/promises");

async function confirmProfile() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    // fixme: placeholder copy
    const answer = await prompt.question("Install an AppArmor profile for the example browser using sudo? [y/N] ");
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    prompt.close();
  }
}

async function checkBrowser(browser = require("../packages/pixel/dist/browser"), confirm = confirmProfile, downloads = false) {
  let support = browser.checkMachineWebViewSupport({ sandbox: true });
  if (!support.available && support.needsAppArmor && await confirm()) {
    support = browser.installAppArmorProfile();
  }
  if (!support.available && !(downloads && support.reason === "missing")) throw new Error(support.message);
}

module.exports = checkBrowser;

if (require.main === module) {
  checkBrowser(undefined, undefined, true).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
