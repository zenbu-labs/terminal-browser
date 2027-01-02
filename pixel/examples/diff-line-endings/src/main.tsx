import { useEffect, useState } from "react";
import { Box, Text, createRoot, diff } from "@zenbu-labs/pixel";
import type { Color, DiffRow } from "@zenbu-labs/pixel";

const ENDINGS = { n: "\n", r: "\r" };
type Ending = keyof typeof ENDINGS;

// fixme: placeholder copy
const log = (progress: string[], result: string, ending: string) => progress.map((line) => line + ending).join("") + `${result}\n`;
const before = (ending: string) => log(["downloading 10%", "downloading 60%", "downloading 100%"], "installed 1.0.0", ending);
const after = (ending: string) => log(["downloading 10%", "downloading 75%", "downloading 100%"], "installed 1.1.0", ending);

const STYLES: Record<DiffRow["kind"], { mark: string; color: Color; background: Color }> = {
  context: { mark: " ", color: [200, 205, 220, 255], background: [24, 25, 34, 255] },
  del: { mark: "-", color: [255, 160, 160, 255], background: [70, 30, 38, 255] },
  add: { mark: "+", color: [165, 235, 175, 255], background: [28, 62, 42, 255] },
  gap: { mark: "~", color: [130, 135, 155, 255], background: [24, 25, 34, 255] },
};

let chooseEnding = (_: Ending) => {};

const root = createRoot({
  name: "diff-line-endings",
  onKey(event) {
    if (event.kind === "release") return;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "n" || event.key === "r") {
      chooseEnding(event.key);
      return true;
    }
  },
});

function Row({ row }: { row: DiffRow }) {
  const { mark, color, background } = STYLES[row.kind];
  return (
    <Box style={{ width: "100%", padding: { left: 12, right: 12, top: 4, bottom: 4 }, background }}>
      <Text style={{ color }}>{`${String(row.oldLine ?? "").padStart(2)} ${String(row.newLine ?? "").padStart(2)} ${mark} ${row.text}`}</Text>
    </Box>
  );
}

function App() {
  const [ending, setEnding] = useState<Ending>("n");
  useEffect(() => {
    chooseEnding = setEnding;
  }, []);
  const rows = diff(before(ENDINGS[ending]), after(ENDINGS[ending]));
  return (
    <Box style={{ width: "100%", height: "100%", flexDirection: "column", gap: 12, padding: 20, background: [18, 19, 26, 255] }}>
      {/* fixme: placeholder copy */}
      <Text style={{ color: [235, 238, 250, 255] }}>{`progress lines end with ${JSON.stringify(ENDINGS[ending])}`}</Text>
      <Box style={{ width: "100%", flexDirection: "column" }}>
        {rows.map((row, index) => (
          <Row key={index} row={row} />
        ))}
      </Box>
      {/* fixme: placeholder copy */}
      <Text style={{ color: [150, 155, 175, 255] }}>{"n ends them with \\n, r ends them with a lone \\r, ctrl+c quits"}</Text>
    </Box>
  );
}

root.render(<App />);
