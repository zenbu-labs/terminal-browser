const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createPage } = require("../dist/web/client");
const { checkMachineWebViewSupport } = require("../dist/browser");
const { requireBinding } = require("../dist/react/binding");
require("../dist/react/node-binding");

test("two pages share a host, keep separate frames and release their handles", { timeout: 20000 }, async t => {
  const support = checkMachineWebViewSupport();
  assert.ok(support.available, support.message);
  const opened = t.mock.method(requireBinding(), "openFrameChannel");
  const views = [];
  t.after(() => { for (const view of views) view.stop(); });
  async function animate(id) {
    const { promise, resolve, reject } = Promise.withResolvers();
    const frames = [];
    const surface = {
      clear() {},
      close() {},
      present(frame) {
        if ("bgra" in frame) return;
        if ("shm" in frame) frame.released();
        else assert.ok(frame.ioSurface.readBigUInt64LE() > 0n);
        frames.push(performance.now());
        if (frames.length === 100) resolve();
      },
    };
    const html = `<title>${id}</title><body><script>let n=0;function tick(){document.body.style.background='rgb(32,'+(++n%240)+',80)';requestAnimationFrame(tick)}tick()</script>`;
    const view = createPage({ x: 0, y: 0, width: 1280, height: 720, scale: 1 }, {
      url: "data:text/html," + encodeURIComponent(html), background: "#ffffff",
      clipboardRead: false, proxy: null, browserWindowOptions: {},
    }, { theme: null, onError: reject });
    view.show({ page: surface, popup: surface });
    views.push(view);
    await promise;
    assert.equal(await view.executeJavaScript("document.title"), id);
    view.hide(null);
    assert.equal(await view.executeJavaScript("document.title"), id);
    const resumed = Promise.withResolvers();
    view.onFrameSubmitted = resumed.resolve;
    view.show({ page: surface, popup: surface });
    await resumed.promise;
    const fps = 99000 / (frames[99] - frames[0]);
    t.diagnostic(`${id} delivered ${fps.toFixed(1)} shared frames per second`);
  }
  await Promise.all([animate("first"), animate("second")]);
  assert.equal(opened.mock.callCount(), 1);
  views.pop().stop();
  assert.equal(await views[0].executeJavaScript("document.title"), "first");
});
