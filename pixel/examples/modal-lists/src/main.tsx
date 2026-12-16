import fs from "node:fs";
import { useEffect, useState } from "react";
import { Box, Text, createRoot } from "@zenbu-labs/pixel";
import type { Color } from "@zenbu-labs/pixel";

const BACKGROUND_ROWS = 600;
const MODAL_ROWS = 200;
const COLUMNS = Number(process.env.MODAL_LISTS_COLUMNS ?? 0);
const ACCENTS: Color[] = [
  [122, 162, 247, 255],
  [158, 206, 106, 255],
  [224, 175, 104, 255],
  [187, 154, 247, 255],
];

let toggleModal = () => {};
let profiles = 0;

const root = createRoot({
  name: "modal-lists",
  onKey(event) {
    if (event.kind === "release") return;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "m" || event.key === "escape") {
      toggleModal();
      return true;
    }
    if (event.key === "p") {
      root.startProfile();
      return true;
    }
    if (event.key === "o") {
      void root.stopProfile().then((path) => {
        profiles += 1;
        if (path && process.env.MODAL_LISTS_PROFILE) fs.copyFileSync(path, `${process.env.MODAL_LISTS_PROFILE}.${profiles}.json`);
      });
      return true;
    }
  },
});

function Row({ index, prefix, shade }: { index: number; prefix: string; shade: number }) {
  const accent = ACCENTS[index % ACCENTS.length];
  return (
    <Box style={{ flexDirection: "row", gap: 12, padding: { left: 16, right: 16, top: 6, bottom: 6 }, background: index % 2 ? [shade, shade, shade + 6, 255] : [shade + 5, shade + 5, shade + 12, 255] }}>
      <Box style={{ width: 6, background: accent, cornerRadius: 3 }} />
      <Text style={{ color: accent, fontSize: 15, flexShrink: 0 }}>{`${prefix} ${String(index).padStart(3, "0")}`}</Text>
      {/* fixme: placeholder copy */}
      <Text style={{ color: [205, 210, 225, 255], fontSize: 15, flexShrink: 1, minWidth: 0, wrap: false, ellipsis: true }}>
        {`the quick brown fox jumps over the lazy dog, row ${index} of the ${prefix} list`}
      </Text>
    </Box>
  );
}

function Columns() {
  return (
    <Box style={{ width: "100%", height: "100%", background: [18, 19, 26, 255], gap: 4 }}>
      {Array.from({ length: COLUMNS }, (_, column) => (
        <Box key={column} style={{ flexGrow: 1, flexBasis: 0, height: "100%", overflow: "scroll", layout: "list" }}>
          {Array.from({ length: MODAL_ROWS }, (_, i) => (
            // fixme: placeholder copy
            <Row key={i} index={i} prefix={`c${column}`} shade={22 + column * 4} />
          ))}
        </Box>
      ))}
    </Box>
  );
}

function App() {
  const [modal, setModal] = useState(true);
  useEffect(() => {
    toggleModal = () => setModal((open) => !open);
  }, []);
  return (
    <Box style={{ width: "100%", height: "100%", background: [18, 19, 26, 255] }}>
      <Box style={{ width: "100%", height: "100%", overflow: "scroll", layout: "list" }}>
        {Array.from({ length: BACKGROUND_ROWS }, (_, i) => (
          <Row key={i} index={i} prefix="transcript" shade={22} />
        ))}
      </Box>
      {modal && (
        <Box
          style={{
            position: "absolute",
            inset: { left: "12%", top: "10%", right: "12%", bottom: "10%" },
            flexDirection: "column",
            padding: 16,
            gap: 12,
            cornerRadius: 14,
            background: [40, 42, 56, 255],
            border: { width: 1, color: [90, 94, 120, 255] },
          }}
        >
          {/* fixme: placeholder copy */}
          <Text style={{ color: [235, 238, 250, 255], fontSize: 18 }}>Pick a session</Text>
          <Box style={{ flexGrow: 1, flexBasis: 0, overflow: "scroll", layout: "list", cornerRadius: 8 }}>
            {Array.from({ length: MODAL_ROWS }, (_, i) => (
              <Row key={i} index={i} prefix="session" shade={46} />
            ))}
          </Box>
          {/* fixme: placeholder copy */}
          <Text style={{ color: [150, 155, 175, 255], fontSize: 14 }}>m or esc closes this</Text>
        </Box>
      )}
    </Box>
  );
}

root.render(COLUMNS > 0 ? <Columns /> : <App />);
