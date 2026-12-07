import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "webview-close");

test("closing the only web view leaves the app running", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 15000 });

  await expect(term).toHaveTitle(/web:off page:(?!none)/);

  await term.press("a");
  await expect(term).toHaveTitle(/web:off .* key:a/);

  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
