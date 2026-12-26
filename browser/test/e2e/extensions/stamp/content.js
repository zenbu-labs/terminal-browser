const banner = document.createElement("div");
banner.id = "stamped";
banner.textContent = "STAMPED BY EXTENSION";
banner.style.cssText = "position:fixed;left:0;right:0;bottom:0;height:120px;background:#00c853;color:#fff;font:bold 48px sans-serif;display:flex;align-items:center;justify-content:center;z-index:99999";
document.documentElement.appendChild(banner);
