const show = (id, text) => (document.getElementById(id).textContent = text);

async function run() {
  const tabs = await chrome.tabs.query({});
  const created = await chrome.tabs.create({ url: "https://example.com/" }).then(() => "opened a tab", (error) => error.message);
  show("tabs", `${tabs.length} tab: ${tabs[0].title}`);
  show("create", created);
  await chrome.scripting.executeScript({
    target: { tabId: tabs[0].id },
    args: [`tabs:${tabs.length} create:${created}`],
    func: (title) => (document.title = title),
  });
}

document.getElementById("close").addEventListener("click", () => window.close());
void run();
