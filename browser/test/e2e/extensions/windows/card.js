chrome.windows.getCurrent().then((window) => {
  document.getElementById("who").textContent = `${window.type} window ${window.id}`;
});
document.getElementById("open").addEventListener("click", async () => {
  const { web } = await chrome.storage.local.get("web");
  window.open(web ?? "https://example.com/");
});
document.getElementById("close").addEventListener("click", () => window.close());
