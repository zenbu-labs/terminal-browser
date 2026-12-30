import { site } from "./calibrate-site.mjs";

const home = await site(4848);
export const urls = [`${home}/docs/start`];

export default async ({ term, screen, snap }) => {
  await screen.settledNode("localhost:4848");
  await snap("one-tab");
  await term.press(process.platform === "darwin" ? "cmd+p" : "ctrl+k");
  await screen.node("Record page");
  await snap("palette");
  await term.press("Escape");
  await screen.waitForGone("Record page");
  await term.press(process.platform === "darwin" ? "cmd+shift+f" : "ctrl+f");
  await term.type("example");
  await screen.waitForText("0/0");
  await snap("find");
  await term.press("Escape");
  await term.press("ctrl+t");
  await screen.node("localhost:4848/docs/start");
  await snap("new-tab");
};
