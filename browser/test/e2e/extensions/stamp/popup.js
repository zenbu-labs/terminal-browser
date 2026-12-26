chrome.storage.local.get({ visits: 0 }, ({ visits }) => {
  chrome.storage.local.set({ visits: visits + 1 });
  document.getElementById("count").textContent = `visits: ${visits + 1}`;
});
chrome.alarms.getAll(async (alarms) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.title });
  document.getElementById("title").textContent = `${alarms.length} alarm, page: ${result.result}`;
});
document.getElementById("grow").addEventListener("click", () => {
  const extra = document.getElementById("extra");
  for (let i = 0; i < 4; i++) {
    const row = document.createElement("div");
    row.className = "row";
    row.textContent = `grown row ${extra.children.length + 1}`;
    extra.appendChild(row);
  }
  document.body.style.width = "360px";
});
document.getElementById("close").addEventListener("click", () => window.close());
