import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { sandbox } from "./harness.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const VIDEO_CHECK = path.resolve(import.meta.dirname, "pages/video-check.html");
const PAGE = { x: 0.5, y: 0.3 };
const BUTTON = { col: 50, row: 25 };

async function waitForEncoded(manifestPath, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let manifest = null;
  while (Date.now() < deadline) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (manifest.status !== "processing") return manifest;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // fixme: placeholder copy
  throw new Error(`expected ${manifestPath} to finish encoding within ${timeout}ms, it is ${manifest?.status}`);
}

async function serveVideoCheck(videoPath) {
  const server = http.createServer((request, response) => {
    const video = request.url === "/video.mp4";
    response.writeHead(200, { "content-type": video ? "video/mp4" : "text/html" });
    fs.createReadStream(video ? videoPath : VIDEO_CHECK).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

test("recording a page writes a video that plays what happened", async ({ launch }) => {
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  let recordingDir = null;
  let videoCheck = null;

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(term, PAGE, "#ff00ff");

    await term.press("ctrl+shift+r");
    await screen.node("Stop");
    await term.click(BUTTON);
    await expect(term).toHaveTitle(/^clicked$/);
    await waitForColor(term, PAGE, "#00ff00");
    await term.press("ctrl+shift+r");
    await screen.node("Complete");
    await term.press("ctrl+Enter");

    const copied = await screen.waitForText(/\S+\/recording\.json/);
    const manifestPath = copied.text.match(/\S+\/recording\.json/)[0];
    recordingDir = path.dirname(manifestPath);
    const manifest = await waitForEncoded(manifestPath);
    expect(manifest.status).toBe("ready");
    expect(manifest.input.clicksMs.length).toBe(1);
    const videoPath = path.join(recordingDir, manifest.video.path);
    expect(fs.statSync(videoPath).size).toBeGreaterThan(0);

    videoCheck = await serveVideoCheck(videoPath);
    await term.press("ctrl+l");
    await term.type(videoCheck.url);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^video \d+x\d+ \d+ms \w+ to \w+$/);
    const [, size, ms, first, last] = (await term.screen()).title.match(/^video (\S+) (\d+)ms (\w+) to (\w+)$/);
    expect(size).toBe(`${manifest.video.width}x${manifest.video.height}`);
    expect(Math.abs(Number(ms) - manifest.video.durationMs)).toBeLessThan(100);
    expect(`${first} to ${last}`).toBe("magenta to green");

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
    videoCheck?.close();
    if (recordingDir) fs.rmSync(recordingDir, { recursive: true, force: true });
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});
