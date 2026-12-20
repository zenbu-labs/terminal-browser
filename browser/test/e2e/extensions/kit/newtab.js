const log = document.getElementById("log");
const show = (...lines) => (log.textContent = lines.join("\n"));
const add = (line) => (log.textContent += `${log.textContent ? "\n" : ""}${line}`);
const on = (id, run) =>
  document.getElementById(id).addEventListener("click", () => run().catch((error) => add(`error: ${error.message}`)));

on("notify", async () => {
  const id = await chrome.notifications.create("build", {
    type: "basic",
    iconUrl: "icon.png",
    title: "Build finished",
    message: "All 42 tests passed",
    buttons: [{ title: "Open report" }],
  });
  show(`notification ${id} created`);
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.clicked) add(`clicked ${changes.clicked.newValue}`);
});

on("native", async () => {
  const reply = await chrome.runtime.sendNativeMessage("com.terminal_browser.echo", { text: "ping" });
  show(`sendNativeMessage replied ${JSON.stringify(reply)}`);
});

on("port", async () => {
  show("connectNative com.terminal_browser.echo");
  const port = chrome.runtime.connectNative("com.terminal_browser.echo");
  let replies = 0;
  port.onMessage.addListener((message) => {
    add(`port got ${JSON.stringify(message)}`);
    if (++replies === 2) {
      port.disconnect();
      add("port disconnected");
    }
  });
  port.onDisconnect.addListener(() => add(`host closed the port: ${chrome.runtime.lastError?.message ?? "no error"}`));
  port.postMessage({ text: "one" });
  port.postMessage({ text: "two" });
});

on("speak", async () => {
  const voices = await chrome.tts.getVoices();
  show(`voices: ${voices.map((voice) => voice.voiceName).join(", ")}`);
  chrome.tts.speak("Hello from terminal browser", {
    onEvent: (event) => add(`tts ${event.type} ${event.charIndex ?? ""}`.trim()),
  });
});

on("nav", async () => {
  const { nav = [] } = await chrome.storage.local.get("nav");
  show("webNavigation:", ...nav);
});

on("cookies", async () => {
  await chrome.cookies.set({ url: "http://127.0.0.1/", name: "from_kit", value: "hello" });
  const cookies = await chrome.cookies.getAll({ domain: "127.0.0.1" });
  show("cookies on 127.0.0.1:", ...cookies.map((cookie) => `${cookie.name}=${cookie.value}`).sort());
});

on("top", async () => {
  const sites = await chrome.topSites.get();
  show("topSites:", ...sites.map((site) => `${site.title} ${site.url}`));
});
