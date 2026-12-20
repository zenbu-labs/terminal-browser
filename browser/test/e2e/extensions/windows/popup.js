const web = async () => (await chrome.storage.local.get("web")).web ?? "https://example.com/";
document.getElementById("card").addEventListener("click", () => chrome.windows.create({ type: "popup", url: "card.html", width: 380, height: 300 }));
document.getElementById("webcard").addEventListener("click", async () => {
  const { webcard } = await chrome.storage.local.get("webcard");
  chrome.windows.create({ type: "popup", url: webcard ?? (await web()), width: 420, height: 320 });
});
document.getElementById("pane").addEventListener("click", () => chrome.windows.create({ url: "window.html" }));
document.getElementById("open").addEventListener("click", async () => window.open(await web()));
