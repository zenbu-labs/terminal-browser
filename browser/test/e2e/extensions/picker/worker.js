const COLORS = { orange: "#ff9800", teal: "#009688", purple: "#9c27b0" };
let color = "orange";
let bold = false;

function banner(tabId, text) {
  return chrome.scripting.executeScript({
    target: { tabId },
    args: [text, COLORS[color], bold],
    func: (text, background, bold) => {
      let node = document.getElementById("picker");
      if (!node) {
        node = document.createElement("div");
        node.id = "picker";
        document.documentElement.appendChild(node);
      }
      node.style.cssText = `position:fixed;left:0;right:0;top:0;height:150px;z-index:99999;display:flex;align-items:center;justify-content:center;color:#fff;font:${bold ? "900" : "400"} 44px sans-serif;background:${background}`;
      node.textContent = text;
    },
  });
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

chrome.action.setBadgeText({ text: "M1" });

chrome.contextMenus.removeAll(() => {
  chrome.contextMenus.create({ id: "paint", title: "Paint page", contexts: ["page"] });
  chrome.contextMenus.create({ id: "sep", type: "separator", contexts: ["page"] });
  chrome.contextMenus.create({ id: "color", title: "Color", contexts: ["page"] });
  for (const name of Object.keys(COLORS)) {
    chrome.contextMenus.create({ id: name, parentId: "color", type: "radio", title: name[0].toUpperCase() + name.slice(1), checked: name === color, contexts: ["page"] });
  }
  chrome.contextMenus.create({ id: "bold", type: "checkbox", title: "Bold text", contexts: ["page"] });
  chrome.contextMenus.create({ id: "link", title: "Open this link with Picker", contexts: ["link"], targetUrlPatterns: ["file:///*"] });
  chrome.contextMenus.create({ id: "https-only", title: "Only on https pages", contexts: ["page"], documentUrlPatterns: ["https://*/*"] });
  chrome.contextMenus.create({ id: "from-action", title: "Picker action item", contexts: ["action"] });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId in COLORS) {
    color = info.menuItemId;
    return banner(tab.id, `Color: ${color}`);
  }
  if (info.menuItemId === "bold") {
    bold = info.checked;
    return banner(tab.id, `Bold: ${bold ? "on" : "off"}`);
  }
  if (info.menuItemId === "link") return banner(tab.id, `Link: ${info.linkUrl.split("/").pop()}`);
  if (info.menuItemId === "from-action") {
    chrome.action.setBadgeText({ text: "A" });
    return banner(tab.id, "From the action menu");
  }
  return banner(tab.id, `Painted ${color}`);
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  const all = await chrome.commands.getAll();
  const shortcut = all.find((entry) => entry.name === command)?.shortcut ?? "";
  banner((tab ?? (await activeTab())).id, `Shortcut ${shortcut}: ${command}`);
});

chrome.action.onClicked.addListener((tab) => banner(tab.id, "Action clicked"));

chrome.omnibox.setDefaultSuggestion({ description: "Paint <match>%s</match> with Picker" });
chrome.omnibox.onInputChanged.addListener((text, suggest) => {
  const typed = text.replace(/[&<>"']/g, "");
  suggest([
    { content: `teal ${text}`, description: `<match>teal</match> <dim>banner saying</dim> ${typed}` },
    { content: `purple ${text}`, description: `<match>purple</match> <dim>banner saying</dim> ${typed}` },
    { content: "docs", description: "<url>https://developer.chrome.com/docs/extensions/reference/api/omnibox</url>", deletable: true },
  ]);
});
chrome.omnibox.onInputEntered.addListener(async (text, disposition) => {
  const [first] = text.split(" ");
  if (first in COLORS) color = first;
  banner((await activeTab()).id, `Omnibox: ${text} (${disposition})`);
});
