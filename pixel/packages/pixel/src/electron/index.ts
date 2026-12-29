/// <reference path="../../electron/electron.d.ts" preserve="true" />
import electron = require("electron");
import { provideBrowserHost } from "../web/provider";
import { PageHost } from "../web/host";
import { clearFavicons } from "../web/favicon";
import * as session from "../web/session";
import type { StartEngine } from "../extensions/link";

const startExtensions: StartEngine = (...args) => {
  const { startEngine } = require("../extensions/engine") as typeof import("../extensions/engine");
  return startEngine(...args);
};

provideBrowserHost({ app: electron.app, screen: electron.screen, clipboard: electron.clipboard, PageHost, clearFavicons, startExtensions, ...session });
export = electron;
