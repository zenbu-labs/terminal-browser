import { BrowserWindow, ClipboardItem, clipboard } from "electron";

const LOAD_TIMEOUT_MS = 15_000;

const LOAD_AS_PNG = `(async ({ src, referrerPolicy, timeout }) => {
  const image = new Image();
  image.referrerPolicy = referrerPolicy;
  image.src = src;
  await Promise.race([
    image.decode(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), timeout)),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas.toDataURL("image/png");
})`;

const IMAGE_REFERRER_POLICY = `((src) =>
  [...document.images].find((image) => image.currentSrc === src && image.referrerPolicy)?.referrerPolicy ?? ""
)`;

function inSeparateProcess(contents: Electron.WebContents, frame: Electron.WebFrameMain | null): boolean {
  return frame !== null && frame.processId !== contents.mainFrame.processId;
}

export function canCopyImage(contents: Electron.WebContents, params: Electron.ContextMenuParams): boolean {
  if (params.mediaType === "image" && !params.hasImageContents) return false;
  return !inSeparateProcess(contents, params.frame) || /^(https?|file|data):/.test(params.srcURL);
}

async function referrerPolicyOf({ frame, srcURL, referrerPolicy }: Electron.ContextMenuParams): Promise<string> {
  const own = await frame?.executeJavaScript(`${IMAGE_REFERRER_POLICY}(${JSON.stringify(srcURL)})`);
  if (typeof own === "string" && own) return own;
  const inherited = referrerPolicy as unknown as Electron.Referrer["policy"];
  return inherited === "default" ? "" : inherited;
}

async function loadAsPng(contents: Electron.WebContents, params: Electron.ContextMenuParams): Promise<Buffer> {
  const request = {
    src: params.srcURL,
    referrerPolicy: await referrerPolicyOf(params),
    timeout: LOAD_TIMEOUT_MS,
  };
  const window = new BrowserWindow({
    show: false,
    webPreferences: { session: contents.session, sandbox: true, webSecurity: false },
  });
  try {
    await window.loadURL("data:text/html,", { baseURLForDataURL: params.frameURL });
    const dataUrl = (await window.webContents.executeJavaScript(`${LOAD_AS_PNG}(${JSON.stringify(request)})`)) as string;
    return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  } finally {
    window.destroy();
  }
}

export async function copyImage(contents: Electron.WebContents, params: Electron.ContextMenuParams): Promise<void> {
  if (!inSeparateProcess(contents, params.frame)) {
    contents.copyImageAt(params.x, params.y);
    return;
  }
  const png = await loadAsPng(contents, params);
  await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })]);
}
