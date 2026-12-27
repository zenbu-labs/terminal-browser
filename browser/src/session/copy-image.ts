import { ClipboardItem, clipboard } from "electron";

const TO_PNG = `(async (base64) => {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes]));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  return canvas.toDataURL("image/png");
})`;

async function copyFromFrame(contents: Electron.WebContents, frame: Electron.WebFrameMain, url: string) {
  const response = await contents.session.fetch(url, { credentials: "include" });
  // fixme: placeholder copy
  if (!response.ok) throw new Error(`The image could not be loaded (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const dataUrl = (await frame.executeJavaScript(`${TO_PNG}("${bytes.toString("base64")}")`)) as string;
  const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })]);
}

export async function copyImage(contents: Electron.WebContents, params: Electron.ContextMenuParams): Promise<void> {
  const { frame, srcURL, x, y } = params;
  if (frame && frame.processId !== contents.mainFrame.processId) await copyFromFrame(contents, frame, srcURL);
  else contents.copyImageAt(x, y);
}
