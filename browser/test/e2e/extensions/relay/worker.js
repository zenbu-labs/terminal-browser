chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeText({ text: "auth" });
  chrome.action.setBadgeBackgroundColor({ color: "#4e342e" });
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
