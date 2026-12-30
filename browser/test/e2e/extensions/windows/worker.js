const log = async (line) => {
  const { events = [] } = await chrome.storage.local.get("events");
  await chrome.storage.local.set({ events: [...events, line].slice(-8) });
};
chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeText({ text: "win" });
  chrome.action.setBadgeBackgroundColor({ color: "#6a1b9a" });
});
chrome.windows.onCreated.addListener((window) => log(`created ${window.id} ${window.type}`));
chrome.windows.onRemoved.addListener((id) => log(`removed ${id}`));
chrome.windows.onFocusChanged.addListener((id) => log(`focus ${id}`));
