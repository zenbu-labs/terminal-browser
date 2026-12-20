let own = null;
chrome.windows.getCurrent().then((window) => {
  own = window.id;
  document.getElementById("who").textContent = `${window.type} window ${window.id}`;
});
const showEvents = async () => {
  const { events = [] } = await chrome.storage.local.get("events");
  document.getElementById("events").replaceChildren(...events.map((line) => Object.assign(document.createElement("li"), { textContent: line })));
};
chrome.storage.onChanged.addListener(showEvents);
showEvents();
document.getElementById("other").addEventListener("click", async () => {
  const all = await chrome.windows.getAll();
  const first = all.find((window) => window.id !== own);
  try {
    await chrome.windows.remove(first.id);
    document.getElementById("error").textContent = "closed";
  } catch (error) {
    document.getElementById("error").textContent = error.message;
  }
});
document.getElementById("self").addEventListener("click", () => chrome.windows.remove(own));
