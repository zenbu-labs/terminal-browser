/// <reference path="../../electron/electron.d.ts" preserve="true" />
import electron = require("electron");
import { provideBrowserHost } from "../web/provider";
import { PageHost } from "../web/host";
import { clearFavicons } from "../web/favicon";
import * as session from "../web/session";

provideBrowserHost({ app: electron.app, screen: electron.screen, clipboard: electron.clipboard, PageHost, clearFavicons, ...session });
export = electron;
