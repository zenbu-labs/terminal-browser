import path from "node:path";
import { useRef } from "react";
import { Box, CanvasTransform, Image, Text, Video, createRoot, useRect, videoInfo } from "@zenbu-labs/pixel";
import type { NodeHandle, VideoHandle } from "@zenbu-labs/pixel";

const source = path.resolve(process.argv[2] ?? path.join(__dirname, "../rail.mp4"));
const root = createRoot({
  name: "canvas-zoom",
  onKey(event) {
    if (event.kind === "release") return;
    const key = event.text ?? event.key;
    if (key === "q" || (event.mods.ctrl && event.key === "c")) {
      root.stop();
      return true;
    }
    if (key === "=" || key === "+") zoom = Math.min(8, zoom * 2);
    else if (key === "-") zoom = Math.max(0.5, zoom / 2);
    else if (key === "0") zoom = 1;
    else if (key === "v") playing = !playing;
    else return;
    render();
    return true;
  },
});

let zoom = 1;
let playing = false;
let bounds: { x: number; y: number; width: number; height: number };

function render() {
  if (!bounds) return;
  // fixme: placeholder copy
  const title = `${playing ? "Video" : "Image"} / ${zoom * 100}%`;
  root.setTitle(title);
  root.render(<Viewer title={title} zoom={zoom} playing={playing} />);
}

function Viewer({ title, zoom, playing }: { title: string; zoom: number; playing: boolean }) {
  const viewport = useRef<NodeHandle>(null);
  const player = useRef<VideoHandle>(null);
  const room = useRect(viewport, { beforePaint: true });
  const camera = new CanvasTransform();
  const { width, height } = bounds;
  const target = { x: width * 0.4, y: height * 0.4, width: width * 0.2, height: height * 0.2 };
  if (room) {
    const center = { x: room.width / 2, y: room.height / 2 };
    camera.place({ x: width / 2, y: height / 2 }, center, Math.min(room.width / width, room.height / height) * zoom);
  }
  // fixme: placeholder copy
  const shortcuts = "= to zoom in ▪ - to zoom out ▪ 0 to fit ▪ v to switch ▪ q to quit";
  return (
    <Box style={{ width: "100%", height: "100%", flexDirection: "column", background: "#10131c" }}>
      <Box ref={viewport} style={{ flexGrow: 1, overflow: "hidden" }}>
        {room && (playing
          ? <Video ref={player} src={source} muted loop fit="fill" onReady={() => player.current?.play()} style={camera.style(bounds)} />
          : <Image src={source} style={camera.style(bounds)} />)}
        {room && <Box style={{ ...camera.style(target), border: { width: 3, color: "#ffffff" } }} />}
      </Box>
      <Box style={{ padding: 16, alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: "#83efd0", wrap: false }}>{title}</Text>
        <Text style={{ color: "#dae2f1", wrap: false }}>{shortcuts}</Text>
      </Box>
    </Box>
  );
}

videoInfo(source).then(({ width, height }) => {
  bounds = { x: 0, y: 0, width, height };
  render();
}).catch((error) => {
  console.error(error);
  root.stop();
});
