import { site } from "./calibrate-site.mjs";

const home = await site(4849);
export const urls = [`${home}/docs/start`];

export default async ({ term, screen, snap, click }) => {
  await screen.settledNode("localhost:4849");
  await term.press("ctrl+t");
  await screen.node("localhost:4849/docs/start");
  await term.type(`${home}/`);
  await term.press("Enter");
  await screen.settledNode("localhost:4849");
  await screen.settledNode("localhost:4849/docs/start");
  await snap("two-tabs");
  const { cols } = await term.info();
  await term.click({ col: cols - 2, row: 2 });
  await screen.node("Settings");
  await snap("menu");
  await click("Settings");
  await screen.waitForText("Search engine");
  await snap("settings");
  await click("Browser UI");
  await screen.waitForText("Scrollable tabs");
  await snap("settings-toggles");
};
