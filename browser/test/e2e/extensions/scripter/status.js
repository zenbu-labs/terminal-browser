const api = typeof chrome.userScripts;
document.getElementById("api").textContent = `chrome.userScripts: ${api}`;
document.body.classList.toggle("on", api === "object");

async function register() {
  await chrome.userScripts.unregister();
  await chrome.userScripts.register([
    {
      id: "paint",
      matches: ["http://127.0.0.1/*"],
      js: [{ code: 'document.body.style.background = "#2d6a4f"; document.body.textContent = "user script ran"; document.documentElement.dataset.userScript = "ran";' }],
    },
  ]);
  const scripts = await chrome.userScripts.getScripts();
  return `registered: ${scripts.map((script) => script.id).join(", ")}`;
}

if (api === "object") {
  register().then(
    (text) => (document.getElementById("registered").textContent = text),
    (error) => (document.getElementById("registered").textContent = `error: ${error.message}`),
  );
}
