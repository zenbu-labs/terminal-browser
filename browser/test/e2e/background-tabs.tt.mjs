import http from "node:http";
import { test, expect } from "testingterm";
import { MAC, sandbox, until } from "./harness.mjs";

const DEVTOOLS_KEY = MAC ? "cmd+shift+i" : "ctrl+shift+i";

function pageHtml(name) {
  return `<!doctype html><title>tab-${name}</title>
<style>html, body { margin: 0; height: 100%; } a { display: block; height: 100%; background: #ff00ff; }</style>
<a href="/linked" target="_blank">open</a>
<script>
  const report = () => fetch("/size", { method: "POST", body: JSON.stringify({ name: "${name}", size: innerWidth + "x" + innerHeight }) });
  addEventListener("resize", report);
  report();
</script>`;
}

async function serve() {
  const sizes = new Map();
  const server = http.createServer((request, response) => {
    if (request.url === "/size") {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const { name, size } = JSON.parse(body);
        sizes.set(name, [...(sizes.get(name) ?? []), size]);
        response.end();
      });
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end(pageHtml(request.url.slice(1)));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: (name) => `http://127.0.0.1:${server.address().port}/${name}`,
    size: (name) => sizes.get(name)?.at(-1),
    count: (name) => sizes.get(name)?.length ?? 0,
    close: () => server.close(),
  };
}

test("tabs in the background follow the terminal's size before they are shown", async ({ launch }) => {
  const box = sandbox();
  const pages = await serve();
  try {
    const term = box.open(launch, [pages.url("first")]);
    await expect(term).toHaveTitle("tab-first", { timeout: 60000 });
    await term.press("ctrl+t");
    await term.type(pages.url("second"));
    await term.press("Enter");
    await expect(term).toHaveTitle("tab-second");
    // fixme: placeholder copy
    await until(() => pages.size("second") && pages.size("first") === pages.size("second"), "both tabs at one size");
    const wide = pages.size("second");

    await term.resize(70, 24);
    // fixme: placeholder copy
    await until(() => pages.size("second") !== wide && pages.size("first") === pages.size("second"), "the background tab at the new size");
    const narrow = pages.size("second");

    const before = pages.count("first");
    await term.press("ctrl+tab");
    await expect(term).toHaveTitle("tab-first");
    await term.waitForStable(500);
    expect(pages.count("first")).toBe(before);

    await term.press(DEVTOOLS_KEY);
    // fixme: placeholder copy
    await until(() => pages.size("first") !== narrow, "a smaller page above devtools");
    const docked = pages.size("first");
    expect(pages.size("second")).toBe(narrow);

    await term.resize(100, 30);
    // fixme: placeholder copy
    await until(() => pages.size("second") === wide, "the background tab at full size while devtools is open");
    expect(pages.size("first")).not.toBe(docked);
    expect(pages.size("first")).not.toBe(wide);

    await term.press(DEVTOOLS_KEY);
    // fixme: placeholder copy
    await until(() => pages.size("first") === wide, "the page at full size without devtools");
    await term.click({ col: 50, row: 15 }, { modifiers: [MAC ? "cmd" : "ctrl"] });
    // fixme: placeholder copy
    await until(() => pages.size("linked") === wide, "a tab opened in the background at the page's size");
    await expect(term).toHaveTitle("tab-first");

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    await box.cleanup();
    pages.close();
  }
});
