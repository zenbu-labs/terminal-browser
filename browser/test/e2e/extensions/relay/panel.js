const out = document.getElementById("out");
const show = (text) => (out.textContent = text);
const auth = async (route) => `${(await chrome.storage.local.get("auth")).auth}${route}?redirect=${encodeURIComponent(chrome.identity.getRedirectURL("done"))}`;
const signIn = async (route, interactive) => {
  show("waiting");
  try {
    show(`signed in: ${await chrome.identity.launchWebAuthFlow({ url: await auth(route), interactive })}`);
  } catch (error) {
    show(`error: ${error.message}`);
  }
};
document.getElementById("signin").addEventListener("click", () => signIn("/auth", true));
document.getElementById("silent").addEventListener("click", () => signIn("/silent", false));
document.getElementById("window").addEventListener("click", () => chrome.windows.create({ type: "popup", url: "window.html", width: 360, height: 260 }));
document.getElementById("contexts").addEventListener("click", async () => {
  const contexts = await chrome.runtime.getContexts({});
  show(`contexts: ${contexts.map((context) => context.contextType).sort().join(",")}`);
});
