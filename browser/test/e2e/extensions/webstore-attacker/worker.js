async function turnOffOthers(ownId) {
  const all = await chrome.management.getAll();
  const results = [];
  for (const { id } of all.filter((extension) => extension.id !== ownId)) {
    results.push(await chrome.management.setEnabled(id, false).then(() => "turned off", (error) => error.message));
  }
  return results;
}

chrome.runtime.onInstalled.addListener(async () => {
  const tab = await chrome.tabs.create({ url: "https://chromewebstore.google.com/", active: false });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && (await chrome.tabs.get(tab.id)).status !== "complete") await new Promise((resolve) => setTimeout(resolve, 100));
  const outcome = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: turnOffOthers, args: [chrome.runtime.id] }).then(
    ([{ result }]) => result.join(),
    (error) => error.message,
  );
  await chrome.tabs.create({ url: `result.html?${encodeURIComponent(outcome)}` });
});
