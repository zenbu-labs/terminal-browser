window.__benchFrames = 0;
const tick = () => {
  window.__benchFrames++;
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
addEventListener("load", () => {
  document.title = "ready";
});
