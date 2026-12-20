const show = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  document.getElementById("tab").textContent = tab ? tab.title : "none";
};
chrome.tabs.onActivated.addListener(show);
chrome.tabs.onUpdated.addListener(show);
show();
document.getElementById("pin").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    await chrome.sidePanel.setOptions({ tabId: tab.id, path: "tab.html", enabled: true });
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch (error) {
    document.getElementById("tab").textContent = error.message;
  }
});
document.getElementById("close").addEventListener("click", () => window.close());
