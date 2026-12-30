import fs from "node:fs";

let held = false;

const write = (text: string) => {
  try {
    fs.writeSync(1, text);
  } catch {}
};

function ownsScreen(): boolean {
  return process.stdout.isTTY === true && !process.env.PIXEL_EMBED;
}

export function releaseScreen(): void {
  if (!held) return;
  held = false;
  write("\x1b[?25h\x1b[?1049l");
}

export function handScreenOver(): void {
  held = false;
}

export function keepHeldScreen(): void {
  if (!ownsScreen()) return;
  held = true;
  process.on("exit", releaseScreen);
}

export function holdScreen(): void {
  if (!ownsScreen()) return;
  // fixme: placeholder copy
  const text = "Reloading terminal-browser…";
  const row = Math.max(1, Math.round(process.stdout.rows / 2));
  const col = Math.max(1, Math.round((process.stdout.columns - text.length) / 2) + 1);
  write(`\x1b[?1049h\x1b[?25l\x1b[2J\x1b[${row};${col}H\x1b[2m${text}\x1b[22m`);
  keepHeldScreen();
}
