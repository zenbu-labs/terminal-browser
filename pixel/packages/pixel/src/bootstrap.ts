import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

const name = process.env.PIXEL_BROWSER_NAME;
delete process.env.PIXEL_BROWSER_NAME;
if (name) app.setName(name);
app.on("window-all-closed", () => {});
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-features", "FedCm");
if (process.env.PIXEL_DISABLE_GPU === "1") app.commandLine.appendSwitch("disable-gpu");
if (process.env.PIXEL_MOCK_KEYCHAIN === "1") app.commandLine.appendSwitch("use-mock-keychain");
try {
  const logs = app.getPath("logs");
  fs.mkdirSync(logs, { recursive: true });
  app.commandLine.appendSwitch("enable-logging", "file");
  app.commandLine.appendSwitch("log-file", path.join(logs, "chromium.log"));
} catch {}

function fatal(error: unknown) {
  fs.writeSync(2, String(error instanceof Error ? error.stack : error) + "\n");
  app.exit(1);
}

process.on("uncaughtException", fatal);
void app.whenReady().then(() => {
  if (process.platform === "darwin") app.dock?.hide();
  require("./web/service");
}).catch(fatal);
