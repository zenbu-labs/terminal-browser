chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeText({ text: "7" });
  chrome.action.setBadgeBackgroundColor({ color: "#d93025" });
  chrome.alarms.create("stamp", { delayInMinutes: 1 });
  console.error("stamp worker says hello");
});
