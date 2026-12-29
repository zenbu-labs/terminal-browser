let saved = Promise.resolve();
const remember = (kind) => (details) => {
  if (details.frameId !== 0) return;
  saved = saved.then(async () => {
    const { nav = [] } = await chrome.storage.local.get("nav");
    nav.push(`${kind} ${new URL(details.url).pathname}`);
    await chrome.storage.local.set({ nav: nav.slice(-8) });
  });
};
const local = { url: [{ hostEquals: "127.0.0.1" }] };
chrome.webNavigation.onBeforeNavigate.addListener(remember("onBeforeNavigate"), local);
chrome.webNavigation.onCommitted.addListener(remember("onCommitted"), local);
chrome.webNavigation.onCompleted.addListener(remember("onCompleted"), local);

chrome.notifications.onButtonClicked.addListener(async (id, index) => {
  await chrome.storage.local.set({ clicked: `${id}: button ${index}` });
});
