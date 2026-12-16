import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { MAC, page, sandbox, until } from "./harness.mjs";

const CLOSE_TAB_KEY = MAC ? "cmd+w" : "ctrl+w";
const DOWNLOAD = { col: 50, row: 12 };
const NEW_TAB = { col: 50, row: 19 };
const NOTIFY = { col: 50, row: 26 };
const NOTIFY_COLOR_AT = { x: 0.5, y: 0.9 };
const DOWNLOADED = "downloaded by the terminal-browser e2e test\n";

async function serve(downloadName) {
  const server = http.createServer((request, response) => {
    const html = (body) => response.writeHead(200, { "content-type": "text/html" }).end(body);
    if (request.url === "/submit") {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => html(`<title>submitted:${new URLSearchParams(body).get("name")}</title>`));
    } else if (request.url === "/download") {
      response
        .writeHead(200, { "content-type": "text/plain", "content-disposition": `attachment; filename="${downloadName}"` })
        .end(DOWNLOADED);
    } else if (request.url === "/other") {
      html("<title>other</title>");
    } else {
      html(fs.readFileSync(page("web.html")));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

function downloadPlaces(term, name) {
  return [
    path.join(term.home, "Downloads", name),
    path.join(term.home, name),
    path.join(os.userInfo().homedir, "Downloads", name),
  ];
}

test("a person submits a form, downloads a file, opens a link in a new tab and answers a permission prompt", async ({ launch }) => {
  const downloadName = `terminal-browser-e2e-${process.pid}-${Date.now()}.txt`;
  const site = await serve(downloadName);
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const screen = new Screen(screenSocket);
  let downloaded = null;
  try {
    const term = box.open(launch, [`${site.url}/`], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
    await expect(term).toHaveTitle(/^web 1$/, { timeout: 60000 });
    const { padding } = await term.info();
    const clickNode = (node) => term.click({ x: padding + node.x + node.w / 2, y: padding + node.y + node.h / 2 });

    await term.type("rob");
    await expect(term).toHaveTitle(/^typed:rob$/);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^submitted:rob$/);
    await term.press("ctrl+[");
    await expect(term).toHaveTitle(/^web \d+$/);

    await term.click(DOWNLOAD);
    await screen.waitForText(`${downloadName} saved`);
    // fixme: placeholder copy
    downloaded = await until(() => downloadPlaces(term, downloadName).find((place) => fs.existsSync(place)), `${downloadName} on disk`);
    expect(fs.readFileSync(downloaded, "utf8")).toBe(DOWNLOADED);

    await term.click(NEW_TAB);
    await expect(term).toHaveTitle(/^other$/);
    const [{ tabs }] = await box.browsers();
    expect(tabs.map((tab) => [tab.url, tab.active])).toEqual([
      [`${site.url}/`, false],
      [`${site.url}/other`, true],
    ]);
    await term.press(CLOSE_TAB_KEY);
    await expect(term).toHaveTitle(/^web \d+$/);
    const loads = Number((await term.screen()).title.split(" ")[1]);
    await waitForColor(term, NOTIFY_COLOR_AT, "#00ff00");

    await term.click(NOTIFY);
    await expect(term).toHaveTitle(/^asking$/);
    await screen.waitForText("Show notifications");
    await clickNode(await screen.node("Allow"));
    await expect(term).toHaveTitle(/^notifications:granted$/);
    await screen.waitForGone("Show notifications");

    await term.press("ctrl+r");
    await expect(term).toHaveTitle(new RegExp(`^web ${loads + 1}$`));
    await term.click(NOTIFY);
    await expect(term).toHaveTitle(/^notifications:granted$/);

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
    site.close();
    if (downloaded) fs.rmSync(downloaded, { force: true });
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    await box.cleanup();
  }
}, { timeout: 60000 });
