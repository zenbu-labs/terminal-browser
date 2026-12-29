const { ipcRenderer } = require("electron");

let wheels = 0;
addEventListener("wheel", () => ipcRenderer.send("wheels", { count: ++wheels }), { passive: true });
addEventListener("DOMContentLoaded", () => {
  ipcRenderer.send("pixel:private", 1);
  ipcRenderer.send("ready", null);
});
