chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  document.getElementById("tab").textContent = `only for: ${tab ? tab.title : "none"}`;
});
