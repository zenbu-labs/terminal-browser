chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeText({ text: "dock" });
  chrome.action.setBadgeBackgroundColor({ color: "#2e7d32" });
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
