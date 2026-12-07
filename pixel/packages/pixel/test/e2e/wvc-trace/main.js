const { app } = require("electron");
const log = (what) => require("node:fs").writeSync(2, `[trace] ${what} ${new Error().stack}\n`);
for (const [target, name] of [[app, "exit"], [app, "quit"], [process, "exit"], [process, "reallyExit"], [process, "abort"]]) {
  const original = target[name].bind(target);
  target[name] = (...args) => {
    log(`${name}(${args.join(",")})`);
    return original(...args);
  };
}
process.on("exit", (code) => require("node:fs").writeSync(2, `[trace] process exit event ${code}\n`));
app.on("will-quit", () => require("node:fs").writeSync(2, "[trace] will-quit\n"));
app.on("child-process-gone", (_e, d) => require("node:fs").writeSync(2, `[trace] child-process-gone ${JSON.stringify(d)}\n`));
app.on("render-process-gone", (_e, _w, d) => require("node:fs").writeSync(2, `[trace] render-process-gone ${JSON.stringify(d)}\n`));
require("../webview-close/main.js");
