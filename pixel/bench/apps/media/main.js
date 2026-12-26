const { pixel, React, h, start, cacheFile, gif } = require("../shared.js");
const { Box, Image, Video } = pixel;

const GIF_FPS = 25;
const count = Number(process.env.BENCH_GIFS ?? 0);
const video = process.env.BENCH_VIDEO;
const file = cacheFile("loop.gif", () => gif(160, 120, 12, 100 / GIF_FPS));

function App({ ready }) {
  const player = React.useRef(null);
  React.useEffect(() => {
    if (!video) ready();
  }, []);
  if (video) {
    return h(
      Box,
      { style: { width: "100%", height: "100%", background: "#000000" } },
      h(Video, {
        ref: player,
        src: video,
        muted: true,
        loop: true,
        fit: "fill",
        onReady: () => {
          player.current?.play();
          ready();
        },
        style: { width: "100%", height: "100%" },
      }),
    );
  }
  const side = Math.ceil(Math.sqrt(count));
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "row", flexWrap: "wrap", background: "#0d1117" } },
    ...Array.from({ length: count }, (_, i) => h(Image, { key: i, src: file, style: { width: `${100 / side}%`, height: `${100 / side}%` } })),
  );
}

start(App, { sourceFps: video ? Number(process.env.BENCH_VIDEO_FPS) : GIF_FPS });
