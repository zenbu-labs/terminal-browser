let clicks = 0;
chrome.action.onClicked.addListener((tab) => {
  clicks += 1;
  chrome.action.setBadgeText({ text: String(clicks) });
  chrome.action.setBadgeBackgroundColor({ color: "#1a73e8" });
  chrome.action.setTitle({ title: `Counter: ${clicks} on ${tab.title}` });
});
