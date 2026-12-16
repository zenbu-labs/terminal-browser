window.__benchFrames = 0;
const tick = () => {
  window.__benchFrames++;
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
addEventListener("load", () => {
  document.title = "ready";
});
addEventListener("scroll", () => {
  document.title = `ready scroll:${Math.round(scrollY)} max:${Math.round(document.documentElement.scrollHeight - innerHeight)}`;
});
