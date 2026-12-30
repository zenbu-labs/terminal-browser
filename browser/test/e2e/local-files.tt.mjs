import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, expect } from "testingterm";
import { page, sandbox } from "./harness.mjs";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const FRAMES = `<!doctype html><title>waiting</title><link rel="stylesheet" href="look.css"><img src="dot.png"><iframe id="file" src="secret/notes.txt"></iframe><iframe id="folder" src="secret/"></iframe>
<script src="near.js"></script>
<script>
  onload = async () => {
    const read = (id) => {
      const frame = document.getElementById(id).contentDocument;
      return frame ? frame.documentElement.textContent.includes("notes.txt") || frame.body.innerText.includes("TOP SECRET") : false;
    };
    const fetched = await fetch("secret/notes.txt").then(() => true, () => false);
    const near = [window.near, getComputedStyle(document.body).color === "rgb(1, 2, 3)", document.images[0].naturalWidth === 1];
    document.title = "read:" + [read("file"), read("folder"), fetched] + " near:" + near;
  };
</script>`;

function project(dir) {
  fs.mkdirSync(path.join(dir, "secret"), { recursive: true });
  const files = {
    "secret/notes.txt": "TOP SECRET",
    "config.js": 'module.exports = { password: "hunter2" };',
    "look.css": "body { color: rgb(1, 2, 3) }",
    "near.js": "window.near = true",
    "frames.html": FRAMES,
    "readme.md": "# Readme\n\n![dot](dot.png)\n",
  };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  fs.writeFileSync(path.join(dir, "dot.png"), Buffer.from(PIXEL, "base64"));
  return dir;
}

test("a local HTML page shows files next to it but can't read other files or folders", async ({ launch }) => {
  const box = sandbox();
  const dir = project(path.join(box.dir, "project"));
  const term = box.open(launch, [path.join(dir, "frames.html")]);
  try {
    await expect(term).toHaveTitle("read:false,false,false near:true,true,true", { timeout: 60000 });
  } finally {
    await box.cleanup();
  }
});

test("a website can't load local files, and a local Markdown file still shows its images", async ({ launch }) => {
  const box = sandbox();
  const dir = project(path.join(box.dir, "project"));
  const local = (name) => `terminal-browser-file://file${dir}/${name}`;
  const server = http.createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><title>waiting</title><script>
      window.module = {};
      const load = (tag, attribute, url) => new Promise((resolve) => {
        const element = Object.assign(document.createElement(tag), { [attribute]: url, onload: () => resolve(true), onerror: () => resolve(false) });
        document.head.append(element);
      });
      (async () => {
        const script = await load("script", "src", ${JSON.stringify(local("config.js"))});
        const image = await load("img", "src", ${JSON.stringify(local("dot.png"))});
        document.title = "script:" + script + " image:" + image + " password:" + window.module.exports?.password;
      })();
    </script>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const term = box.open(launch, [page("first.html")]);
  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    const [{ key }] = await box.browsers();
    await box.cli(["new-tab", "--browser", key, `http://127.0.0.1:${server.address().port}/`]);
    await expect(term).toHaveTitle("script:false image:false password:undefined");
    await box.cli(["new-tab", "--browser", key, path.join(dir, "readme.md")]);
    await expect(term).toHaveTitle(/readme/i);
    const { url } = JSON.parse(await box.cli(["cdp", "--json"]));
    const target = (await (await fetch(`${url}/json/list`)).json()).find((entry) => entry.url.endsWith("readme.md"));
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve) => (socket.onopen = resolve));
    const width = await new Promise((resolve) => {
      socket.onmessage = ({ data }) => resolve(JSON.parse(data).result.result.value);
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.images[0].decode().then(() => document.images[0].naturalWidth)", awaitPromise: true, returnByValue: true } }));
    });
    socket.close();
    expect(width).toBe(1);
  } finally {
    await box.cleanup();
    server.close();
  }
});
