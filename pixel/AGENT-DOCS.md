# pixel: documentation for agents

Paths are relative to this directory (`pixel/`). Source: `packages/pixel/src/`. Public exports: `packages/pixel/src/index.ts`.

## Where things are

| path | contents |
| --- | --- |
| `packages/pixel/src/index.ts` | everything exported from `@zenbu-labs/pixel` |
| `packages/pixel/src/root.tsx` | `createRoot`, `RootOptions`, `Root` |
| `packages/pixel/src/react/core.ts` | engine root (`createEngineRoot`, `RootPlatform`), render settings, key events, clipboard functions; no node |
| `packages/pixel/src/react/index.ts` | the node `createRoot` over `react/core.ts`, loads `pixel.node` |
| `packages/pixel/src/core.ts` | `@zenbu-labs/pixel/core`: everything that runs without node, `setBinding`, `createRoot({ engine })` |
| `packages/pixel/src/react/reconciler-config.ts` | props and event types for `Box`, `Text`, `Input`, `Image`, `Path`, `MarkedText` |
| `packages/pixel/src/react/components.ts` | component definitions, `NodeHandle` |
| `packages/pixel/src/react/styles.ts` | `Style`, `Color`, borders, gradients |
| `packages/pixel/src/react/surface.ts` | `Surface`, `SurfaceCapture` |
| `packages/pixel/src/react/video-files.ts` | `videoInfo`, `videoFrameTimes`, `videoStill`: read a video file without playing it |
| `packages/pixel/src/canvas-transform.ts` | `CanvasTransform` maps world points to local canvas coordinates with `toCanvas` and back with `toWorld`. Use `place(worldPoint, canvasPoint, scale)` to position the view and `zoomTo(canvasPoint, scale)` to keep a point fixed. On each render, `project(rect)` returns the transformed rectangle and `style(rect)` returns absolute layout props for a child of the canvas. |
| `packages/pixel/src/video.tsx` | `Video`, `VideoHandle`, `useVideoTime`, `useVideoState`, `useVideoInfo` |
| `packages/pixel/src/react/native.ts` | `EngineInfo`, `TerminalColors`, `highlight`, `diff`, `parseMarkdown`, recording encoders |
| `packages/pixel/src/react/markdown.tsx` | `Markdown` |
| `packages/pixel/src/webview.tsx` | `WebView`, `WebViewProps`, `WebViewHandle`, `WebViewRecording` |
| `packages/pixel/src/web/` | offscreen rendering, input forwarding, popups, devtools, open-window policy |
| `packages/pixel/src/devtools.tsx` | `DevTools` component |
| `packages/pixel/src/theme.ts` | `makeTheme`, `Theme` |
| `packages/pixel/src/layout.ts` | `useRect` |
| `packages/pixel/src/ssh/index.ts` | `@zenbu-labs/pixel/ssh` |
| `packages/pixel/src/pair/` | `@zenbu-labs/pixel/pair`: `transferToLocalRendering`, `handleLocalRendering` |
| `packages/pixel/src/terminal/stream.ts` | drawing into a stream terminal: the env names, building and reading them |
| `packages/pixel/src/terminal/` | `@zenbu-labs/pixel/terminal`, one file per terminal in `terminals/` |
| `packages/pixel/src/preload/index.ts` | `@zenbu-labs/pixel/preload` types for `window.pixel` |
| `packages/pixel/src/electron/index.ts` | `@zenbu-labs/pixel/electron`, re-exports `electron` |
| `packages/pixel/src/bin.ts` | the `pixel` CLI |
| `engine/crates/pixel-core/` | Rust engine: tree, layout, text, scrolling, input; records each view as a `Scene` (`src/scene.rs`); `src/backend.rs` is the backend trait, `src/device.rs` the device it draws for |
| `engine/crates/pixel-raster/` | turns scenes into pixels: canvas, glyph and image rasterizing, compositing views, damage, opaque areas, scroll-layer canvases |
| `engine/crates/pixel-cells/` | turns scenes into a cell grid and minimal ANSI for terminals without graphics |
| `engine/crates/pixel-terminal/` | the terminal backend's shared layer: tty, input parsing, probing, colors, hosted and embedded panes, tmux wrapper, session env, window size; it holds one renderer (`src/presenter.rs`) |
| `engine/crates/pixel-kitty/` | the pixel kitty renderer: kitty graphics frames for kitty, Ghostty, iTerm2, rex, tmux and herdr, the frame transports (shared memory, files, inline), macOS native scroll |
| `engine/crates/pixel-bridge/` | the JSON op/event protocol between JS and the engine, shared by every host |
| `engine/crates/pixel-node/` | the node addon; `register_backend` adds backends, `PixelEngine.withBackend` makes one |
| `engine/crates/pixel-video/` | video playback: the `Player` trait, the AVFoundation backend (macOS), the in-process H.264 decoder (Linux, `src/linux/`), the GIF player (every platform, `src/gif/`), info and stills, and `Videos`, which the engine thread ticks |

## Examples

| path | shows |
| --- | --- |
| `packages/create-pixel/template` | the `npm create @zenbu-labs/pixel@latest` starter; run it from the repo root with `pnpm starter` |
| `examples/hello` | `createRoot` + `root.loadURL`, one full screen page |
| `examples/composed` | React layout, two `WebView`s, `DevTools`, `Input`, preload script |
| `examples/optional-webview` | an app that ships without the browser engine and installs it as an add-on while running, with error and retry states |
| `examples/transparent` | transparent root and transparent `WebView` |
| `examples/ssh` | `connectSsh` with a remote bundle, proxied `WebView` |
| `examples/daemon` | one Node process serving many terminals via `createRoot({ tty, sessionEnv })` |
| `examples/tui-host-ts` | TypeScript TUI that embeds a pixel app with `PIXEL_EMBED` |
| `examples/tui-host` | the same host in Python |
| `examples/geometry-debug` | WebView with custom chrome and a live panel of engine geometry, resize events and transmits |
| `examples/canvas-zoom` | Run `pixel examples/canvas-zoom` to zoom a still image, video and overlay together. Pass `-- <file>` to try another video. |
| `examples/video-player` | a custom player on `<Video>` and its ref: scrub bar with a `videoStill` filmstrip, rates, frame steps, loop, trim; `pixel examples/video-player -- <file> [--muted]` |
| `../browser` | terminal-browser, the largest pixel app |
| `../claude-code-plugin` | pixel frames rendered inside a Claude Code pane |

## Install and run

```
npm install @zenbu-labs/pixel react@19.2
```

- Run apps with Node or use `pixel <entry|dir> [-- args]` for terminal detection, resume and relaunch. A directory resolves to its package.json main.
- Use `pixel dev <entry|dir>` during development. The first `<WebView>` or `createPage` downloads the browser engine to `node_modules/@zenbu-labs/pixel/electron/dist` without blocking the app. `loadURL`, `executeJavaScript` and other calls wait for the engine; pointer, key and paste input to the page is dropped until the engine runs.
- `pixel <entry|dir>` never downloads. With no engine, `<WebView>` shows the error and calls `onBrowserError`.
- To bundle the engine, run `node node_modules/@zenbu-labs/pixel/scripts/download-engine.mjs <target>` inside the app being bundled. Targets: `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`.
- To install the engine from a running app, spawn `process.execPath` with the path of `scripts/download-engine.mjs` and `${process.platform}-${process.arch}`. Exit code 0 means the engine is installed; stderr has the error otherwise. Then call `checkMachineWebViewSupport()` and mount the `<WebView>` when it returns `available: true`. No restart is needed. The script writes inside the installed `@zenbu-labs/pixel` package and needs `unzip`. Example: `examples/optional-webview`.
- `PIXEL_ELECTRON_MIRROR` is the URL of a folder with the engine zip and `SHASUMS256.txt`. `PIXEL_ELECTRON_APP` is the path of an engine already on the machine.
- `@zenbu-labs/pixel/browser` exports `checkMachineWebViewSupport({ executable?, sandbox? })`, `installSystemLibraries(executable?)` and `installAppArmorProfile(executable?)`. The check changes nothing and returns `{ available: true, executable }` or `{ available: false, reason, message, libraries, packages?, command?, needsAppArmor? }` with `reason` one of `missing`, `libraries`, `loader`, `sandbox`. The installers use sudo unless they run as root, so ask the user first; each returns a new check.
- Args after `--` are `process.argv[2...]`.
- stderr goes to `$XDG_STATE_HOME/pixel/logs/<app>.stderr.log`.
- `PIXEL_SKIP_GRAPHICS_CHECK=1` skips the startup graphics probe.
- The `pixel` command runs the browser engine without Chromium's sandbox (`--no-sandbox`), so on Linux it needs no user namespaces and no AppArmor profile. An app started directly with Node uses the sandbox unless `PIXEL_BROWSER_SANDBOX=0` is set. An app that loads untrusted pages turns the sandbox on in its `package.json` with `"pixel": { "sandbox": true }` (read from the nearest `package.json` above the entry). On Linux the `<WebView>` then checks that Chromium can sandbox, and reports any required AppArmor setup. As root on Linux, WebViews only work with the sandbox off, and extension background workers do not get the APIs that Pixel provides.


Minimal app (`examples/hello/src/main.ts`):

```ts
import { createRoot } from "@zenbu-labs/pixel";

const root = createRoot({
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
  },
});

const page = root.loadURL("https://github.com/zenbu-labs");
page.onChange((state) => root.setTitle(state.title || state.url));
```

Be careful with pages the app doesn't control, like this remote URL. Without `"pixel": { "sandbox": true }`, web pages still get no Node (`nodeIntegration` off, `contextIsolation` on), but nothing contains a page that exploits a Chromium bug: it runs with the user's full permissions, files and credentials included. Apps that load arbitrary or remote pages should turn the sandbox on; apps that only render their own content can leave it off.

## createRoot

`packages/pixel/src/root.tsx:106`

```ts
function createRoot(options?: RootOptions): Root
```

### RootOptions

`packages/pixel/src/root.tsx:42`, engine fields at `packages/pixel/src/react/index.ts:170`

| field | what it does |
| --- | --- |
| `name?: string` | name sent to the embedding host |
| `fonts?: FontFace[]` | font files added before the first frame, see Fonts |
| `onKey?(event: EngineKeyEvent): boolean \| void` | called for every key; return `true` to stop it reaching the focused WebView or Input |
| `onQuit?(view: WebViewHandle \| null)` | called when a page navigates to `pixel://quit` or calls `pixel.quit()`; default stops the root |
| `onExit?(code: number)` | called after the root stops; default `app.exit(code)` |
| `onRightClick?({ x, y })` | right click outside a WebView and outside any Box with `onContextMenu` |
| `onPaste?(event: PasteEvent)` | a paste no focused `Input` took: text pasted while no `Input` has focus, or an image the focused `Input` did not prevent. Call `event.preventDefault()` to keep it from reaching the focused WebView |
| `onCopy?(event: CopyEvent)` | called after pixel writes a copy to the clipboard (cmd+c on macOS and ctrl+c or super+c elsewhere, or the Copy menu item on a selection, a copy or cut in an `Input`, or releasing a mouse selection with `copyOnSelect`), once every `Box` `onCopy` on the way has run and none stopped it. `CopyEvent` is `{ text, parts: CopyPart[] }` plus `stopPropagation()`; each part is `{ key, start, end, rects }`: the `id` of a text node, the byte range copied from it, and one `{ x, y, w, h }` per line the range covers, in the view's device pixels (the space of `useRect` and a shader's `origin`) |
| `copyOnSelect?: boolean` | default `false`. When on, releasing the mouse button after selecting text (a drag, or a double or triple click that selects a word or line), in the page or in an `Input`, copies the selection exactly as cmd+c (ctrl+c outside macOS) does: same clipboard text and rich data, and one `onCopy` with the same parts and rects. A click that leaves no selection and selection changes made with keys copy nothing. Change it at runtime with `root.setCopyOnSelect(on)` |
| `shaderFps?: number` | default `0`, no cap. When above 0, every running shader steps its time `t` in whole frames of `1 / shaderFps` seconds and the engine repaints a shader only when its frame changes, so shaders animate at most that many times a second while everything else keeps the frame rate cap from `setRender`. A shader still ends at its real end time. A shader whose `ShaderUse` sets `fps` follows its own cap instead. Change it at runtime with `root.setShaderFps(fps)` |
| `onFocus?(focused: boolean)` | terminal focus change |
| `onVisible?(visible: boolean)` | pane visibility change |
| `onResize?({ width, height, basePx })` | pane resize, pixel size and base font size |
| `onColors?(colors: TerminalColors)` | terminal color change |
| `devtools?: boolean` | enables built in devtools; default `NODE_ENV !== "production"` |
| `cwd?: string` | base directory for exported devtools profiles |
| `tty?: string` | tty to render to instead of the process's own |
| `wrapper?: "tmux"` | wrap graphics in tmux passthrough |
| `sessionEnv?: NodeJS.ProcessEnv` | environment used for terminal detection |

### Root

`packages/pixel/src/root.tsx:61`, engine methods at `packages/pixel/src/react/index.ts:199`


| member | what it does |
| --- | --- |
| `render(element)` | mounts a React tree |
| `loadURL(url, options?: LoadOptions): WebViewHandle` | renders a full size WebView, or navigates the mounted one |
| `loadFile(path, options?: LoadOptions): WebViewHandle` | same for a local file |
| `stop(code?)` | unmounts, restores the terminal, calls `onExit` |
| `info: EngineInfo` | `{ width, height, cellWidth, cellHeight, basePx, lineHeight, device, renderer?, terminal?, kittyKeyboard, hosted, colors }` (`renderer`: `"kitty"` or `"cells"` in a terminal; `terminal`: with the kitty renderer, the terminal its version reply names, `"ghostty"`, `"libghostty"`, `"kitty"`, `"monstar"`, `"rex"` or `"unknown"`); `device` is `{ name, lattice, colors, pointer }` (`name` `"pixels"` or `"cells"`, `lattice` the step layout edges land on: `[1, 1]` for pixels, the cell size for cells); `cellWidth` and `cellHeight` are the terminal's own cell; `basePx` is the font size whose monospace letters are as wide as that cell, and `lineHeight` is the height of a line of text at that size, so size text rows with `lineHeight` |
| `displayScale: number` | device pixel ratio |
| `hosted: boolean` | true when embedded in a TUI |
| `setTitle(text)` | sets the terminal title |
| `setStatus(status: ProgramStatus)` | tells the terminal what the app is doing via OSC 7501, so a tab can show it; `{ state: "idle" \| "working" \| "done" \| "blocked" \| "error" \| "clear", id?, kind?: "permission" \| "question" \| "auth", progress?, app?, title?, msg? }`. `id` names a record (up to 8 `/` separated parts of letters, digits, `-`, `_`, `.`), so one app can report several, and `clear` removes it; `kind` only applies to `blocked`, `progress` (0 to 100) to `working` and `blocked`. A status with an unknown state or a malformed `id` or `app` is dropped |
| `statusSupported(): boolean` | whether the terminal said it understands `setStatus`. Pixel asks once at startup without waiting, so it starts `false` and turns `true` when the answer arrives. It stays `false` in a terminal that never answers, in tmux unless tmux itself answers, and when hosted |
| `onStatusSupportedChange(listener): () => void` | runs when `statusSupported()` changes; returns the unsubscribe function. In React, `useStatusSupported()` reads the same value |
| `setClipboard(text)` | copies via OSC 52 |
| `requestClipboardImage()` | requests a clipboard image, delivered to `onPaste` as `event.image` |
| `setClearColor(rgba)` | background color behind all content; alpha 0 shows the terminal |
| `setCopyOnSelect(on)` | turns `copyOnSelect` on or off |
| `setShaderFps(fps)` | sets `shaderFps`; `0` removes the cap |
| `registerFont(face: FontFace): Promise<void>` | adds a font file to a family after startup; text laid out afterwards can use it |
| `createSurface(): Surface` | creates a pixel surface for `<Box surface>` |
| `setRender({ maxFps?, highlightTransmits?, frameEvents?, tiles? })` | frame rate cap and render debug options; `tiles` (`"auto"`, `"on"`, `"off"`) sends image updates as non overlapping tiles instead of overlaid patches; `"auto"` tiles in rex |
| `openDevtools(tab?)` / `closeDevtools()` | built in devtools for the React UI |
| `startProfile()` / `stopProfile(): Promise<string \| null>` | records a profile, returns its path |
| `setLogFile(path \| null)` | writes engine logs to a file |
| `nudgeResize()` | re-reads the pane size |
| `queryLayout()` | returns the current layout tree |
| `surfaceStats()` | surface transmit statistics |

### Fonts

Text names fonts by family, as in CSS. `FontFace` is `{ family, src, weight?, style?: "normal" | "italic" }`; several faces can share a family, e.g. Regular, Bold and Italic files of one typeface. `"monospace"` (the bundled JetBrains Mono, the default for all text) and `"sans-serif"` (the system UI font, else the bundled Inter) always exist; `"ui-monospace"` and `"system-ui"` are aliases.

- `style.fontFamily` is a family or a list in order of preference. `fontWeight` and `fontStyle` pick the closest face in each family, as CSS font matching does. All three inherit separately, so a child that sets only `fontWeight` keeps its parent's family.
- Bold and italic spans use the family's bold or italic face. A family without one is emboldened with a second offset pass or slanted with a shear.
- A character the first family lacks comes from the next family in the list, then from the system fonts (CoreText on macOS, fontconfig on Linux), including color emoji. With a monospace first family, borrowed glyphs keep its cell grid: wide characters such as CJK and emoji take two cells and combining marks take none.

`LoadOptions` = `WebViewProps` without `src`, `style`, `hidden`, `autoFocus`.

## Style

`packages/pixel/src/react/styles.ts:48`. Flexbox, row by default. Numbers are pixels. Scale off `root.info.basePx`.

| property | type |
| --- | --- |
| `flexDirection` | `"row" \| "column"` |
| `flexWrap` | `"nowrap" \| "wrap"`; wrapped lines pack to the start |
| `flexGrow`, `flexShrink` | `number` |
| `flexBasis`, `width`, `height`, `minWidth`, `maxWidth`, `maxHeight` | `number \| "${n}%" \| "auto"` |
| `aspectRatio` | `number`, width ÷ height. With one side set, the other follows. Fitting media inside a box without measuring it: `{ height: "100%", maxWidth: "100%", aspectRatio }` in a centered row |
| `padding`, `margin` | `number \| { top, right, bottom, left }` |
| `gap` | `number` |
| `position` | `"flow" \| "absolute" \| "sticky"` (sticky: `inset.top` is how close to the top of the scroll area it stops; it stays inside its parent and paints over the parent's other children) |
| `zIndex` | `number`, whole numbers, default `0`. Only affects `absolute` and `sticky` nodes: higher paints and hit-tests above lower within the same stacking ancestor (see Stacking), equal values keep tree order, negative values paint under that ancestor's normal-flow children |
| `inset` | `{ top, right, bottom, left }`, numbers or percents |
| `overflow` | `"visible" \| "hidden" \| "scroll"` (scrolls up and down) |
| `overflowX` | `"visible" \| "hidden" \| "scroll"` (scrolls sideways, with its bar along the bottom; trackpads scroll it with a sideways swipe and mouse wheels with shift held; the box keeps its own width and its content can be wider. For rows that all run as wide as the longest one, put them in a column with `flexShrink: 0, minWidth: "100%"` inside it) |
| `layout` | `"flex" \| "list"`, see Long lists |
| `scrollAnchor` | `"auto" \| "end"` (`"end"`: a scroll box at its end stays at its end as its content grows. On an `overflow: "hidden"` box, `"end"` keeps its content scrolled to the end the same way, with no scrollbar and without taking the wheel, so a clipped tail of growing content can follow with `scrollFollow` while the wheel scrolls whatever is behind it) |
| `scrollFollow` | `"snap" \| { smooth: ms }` (how `scrollAnchor: "end"` follows growth: `"snap"`, the default, jumps to the new end in the same frame; `{ smooth: ms }` glides there with a time constant of `ms` milliseconds, and jumps straight there when the end is more than a screen away. Following is decided by where the scroll is headed, so a glide in progress still counts as at the end; scrolling away stops it) |
| `justifyContent` | `"start" \| "center" \| "end" \| "space-between"` |
| `alignItems` | `"start" \| "center" \| "end" \| "stretch"` |
| `background` | `Color \| { from: [x, y], to: [x, y], stops: [{ at, color }] }` |
| `mask` | `{ from: [x, y], to: [x, y], stops: [{ at, alpha }] }`. Fades the box and everything in it: each stop sets how much shows (0 to 1) at that point along `from`→`to`, which are fractions of the box. `at` is a fraction of that line or a pixel distance along it (`"48px"`). Fading a clipped box's top edge: `{ from: [0, 0], to: [0, 1], stops: [{ at: 0, alpha: 0 }, { at: "48px", alpha: 1 }] }`. It fades the box's own pixels, so whatever is behind shows through, a translucent terminal included. In the cell renderer a cell's colors mix toward what was under it |
| `backgroundBlend` | `BlendMode`, canvas `globalCompositeOperation` names (`"source-over"` default, `"copy"`, `"multiply"`, `"destination-out"`, …). Applies only inside the box's shape, to `background` and `hoverBackground`. `"copy"` replaces what is beneath, so a translucent background shows the terminal instead of the content under the box: use it for sticky headers and popovers over a see-through page. The cell renderer draws `"copy"` (it clears the text under the box) and treats every other mode as `"source-over"`. A list still scrolls as a moved terminal image under a blended box that is stuck to its top or lies along its top or bottom edge: the rows the box fills are drawn with the rest of the window and the rows beside them move. A blended box over the middle of a list makes the list repaint on scroll |
| `backdropFilter` | `{ blur }[]`. Blurs what is already drawn under the box (`blur` is the standard deviation in pixels) before the box draws; with a `mask` on the same box the blur fades out along it. Not drawn by the cell renderer |
| `cornerRadius` | `number \| { topLeft, topRight, bottomRight, bottomLeft }` |
| `border` | `{ width, color } \| { top?, right?, bottom?, left?: [width, color] }` |
| `color`, `hoverBackground`, `hoverColor`, `selectionColor` | `Color` |
| `fontSize` | `number` |
| `fontFamily` | `string \| string[]`, see Fonts |
| `fontWeight` | `number \| "normal" \| "bold"` |
| `fontStyle` | `"normal" \| "italic"` |
| `opaque`, `wrap`, `selectable` | `boolean` |
| `ellipsis` | `boolean \| { range?: [start, end], at?: "end" \| "start" \| "middle", marker? }`. A line that doesn't wrap and is too wide for its box is cut and shows `marker` (`"…"` by default) where it was cut. `range` is the part that gives way, as UTF-8 byte offsets into the text (the whole line when unset), and `at` is where in it the cut goes. Text with spans is cut too; the marker takes the look of the text just before the cut. `Bash(` + args + `)` with `range` over the args keeps the closing paren. In a row, text with `ellipsis` shrinks to fit like any clipped box rather than holding the row open at its full width; a `minWidth` still holds |
| `scrollbar` | `ScrollbarStyle`: `width`, `hoverWidth`, `margin`, `minThumb`, `thumbColor`, `thumbHoverColor`, `trackColor`, and `radius` for the corners of the thumb and track (fully round when unset, `0` for square corners) |
| `selectionMode` | `"text" \| "unified"` |
| `pointerShape` | `PointerShape`, CSS cursor names (`"pointer"`, `"text"`, `"grab"`, `"ns-resize"`, ...). Text under a span with a `link` always shows `"pointer"` |
| `pinchZoom` | `{ max }`, a number above 1. A trackpad pinch over the box, or ctrl with the wheel, magnifies what is inside it up to `max` times around the pointer, the way a browser zooms a page. Nothing outside the box changes. The box keeps its size and clips its content, and nothing is laid out again: lines keep their breaks and `useRect` keeps its values. See Zoomable boxes |
| `pointerEvents` | `"auto" \| "none"`, inherited. `"none"` lets the pointer pass through the node and its children; a child can set `"auto"` to take it again |

`Color` = `[r, g, b, a] \| [r, g, b] \| "#rgb" \| "#rgba" \| "#rrggbb" \| "#rrggbbaa"`. There is no `minHeight`.

The engine sets the mouse cursor from whatever is under it. The nearest `pointerShape` on the node or an ancestor wins. Without one, an `Input` or selectable text shows `"text"` (text inside a clickable does not), and everything else shows `"default"`. Anything drawn on top decides, so an overlay above an `Input` needs `pointerShape: "text"`, and `pointerEvents: "none"` for a click on it to focus the `Input`.

### Long lists

A scroll box with `layout: "list"` lays its children out one at a time as rows at its own width, stacked with `gap` inside `padding`, instead of as one flexbox; the box gets its size from its parent like any scroll box. Changing, adding or removing a row only lays out that row, and scrolling only places and draws the rows on screen, so a list of thousands of rows scrolls and streams as fast as a short one. Rows far from the viewport are laid out in idle time; until then they keep their last height (or the average row height). When anything above the viewport changes height, in the rows above or earlier in a row that starts above it, the first text, input, picture or surface in view keeps its place, so what you are reading never jumps. A smooth `scrollIntoView` still lands on its node when content changes height on the way. `scrollIntoView` on a row, and `scrollTo` at or past the end, first lay out the rows around the target, so they land on it even in a list that just opened. Any other `scrollTo` offset counts the estimated heights of rows that are not laid out yet, so scroll to a row with `scrollIntoView`. Use `scrollAnchor: "end"` to keep following new rows at the end, and `position: "sticky"` with `onStick` for headers that stay at the top while their section scrolls by.

Mounting thousands of rows in one commit still costs seconds of React and engine work before anything shows. To open a long list instantly, mount only the rows that fill the screen, then mount older ones a slice at a time with `requestIdle(callback)` (exported from `@zenbu-labs/pixel`, like the browser's `requestIdleCallback`): it calls back once the engine has applied every change made so far and has nothing left to draw, with `applyMs`, how long the engine spent applying changes since the previous idle callback. Size each slice so `applyMs` stays a couple of milliseconds and frames never wait on it. Rows mounted above the viewport don't move what is on screen. It returns a function that cancels the callback.

## Components

Props: `packages/pixel/src/react/reconciler-config.ts`. Definitions: `packages/pixel/src/react/components.ts`. Every component takes `ref` → `NodeHandle` (`components.ts:24`): `focus()`, `blur()`, `scrollTo(offset, smooth?, reveal?, axis?)`, `scrollBy(delta, reveal?, axis?)` (`reveal` flashes the scrollbar when the scroll moves; `axis` is `"y"` or `"x"`, default `"y"`, so a sideways scroll is `scrollBy(delta, false, "x")`), `scrollIntoView(smooth?, reveal?, align?)` (`align` is `"start"`, the default, which puts the node at the top, or `"nearest"`, which scrolls only as far as needed to show the whole node), `splice(start, end, text)`, `selectAll()`, `addMark(mark, offset?)`, `removeMark(mark)`, `toImage()` (draws the node and everything inside it at its current layout size into a PNG `Buffer`, whether or not it is on screen; returns `null` when the native engine is not available).

| component | props (file:line) |
| --- | --- |
| `Box` | `BoxProps` `:123`. `style`, `id`, `hidden`, `onClick(ClickEvent)`, `onClickOutside`, `onContextMenu({ x, y })` (right click on the box or anything inside it; it bubbles like other pointer events, `x`/`y` are window coordinates, and pixel's default menu does not open), `modal` (while shown only this subtree takes clicks, hover, wheel, selection and keys; a click outside lands on it; pointer events stop bubbling at it, but key events from a focused input inside it still reach `onKey`/`onKeyCapture` on its ancestors), `onPointer(PointerEvent)`, `onMouseEnter`, `onMouseLeave` (a layout change under a still pointer fires leave, never enter), `onMouseDown(MouseDownEvent)`, `onKey(KeyEvent)`, the `on…Capture` variants, `onMouseMove({ x, y, offset })` (`offset` is the character under the pointer when it is over text), `onDrag(DragEvent)`, `onScroll(ScrollEvent)` (called when the offset moves and when `max` changes under a still offset, such as content growing, shrinking or the box resizing; `following` is true while a `scrollAnchor: "end"` box follows its end, including during a `scrollFollow` glide), `onStick(stuck)` (sticky boxes: called when one starts or stops being held at the top), `onWheel(WheelEvent)`, `onSelection(ContainerSelection)`, `onCopy(CopyEvent)` (after a copy of a selection inside this box, or from an `Input` inside it; bubbles from the innermost box holding everything copied up to the root option, see `RootOptions.onCopy`), `contentHeight`, `surface: Surface`, `shader: ShaderUse`, `onShaderEnd(id)` (see Shaders) |
| `Text` | `TextProps` `:166`. children must be strings or numbers. `spans: { start, end, color?, background?, bold?, italic?, underline?, strikethrough?, shader? }[]` (a span without `color` only carries its `shader` and leaves the text's look alone), `onShaderEnd(id)`, `onClick`, `onMouseEnter`, `onMouseLeave` |
| `Input` | `InputProps` `:233`. multi-line editor; with `style.wrap: false` it is single-line: Enter (with or without shift) goes to the app instead of the text, line breaks in pasted or spliced text are dropped, and its text is vertically centered when the box is taller than one line. `value`, `defaultValue`, `autoFocus` (only inputs take focus on click; clicking or selecting other content leaves focus where it is, so call `blur()` from `onClickOutside` to drop it), `onChange(text, ChangeInfo)`, `onSubmit(text, marks)`, `onCaret(CaretInfo)` (`CaretInfo` and `ChangeInfo` carry `selection: { start, end } | null`, the selected byte range), `onLines(lines)` (the wrapped visual line ranges `{ start, end }` in byte offsets, sent after layout whenever the text, width, font or marks change), `onPaste(PasteEvent)` (passive by default: it sees the paste after it lands. Wrapped in `cancelable(...)` it runs before pasted text is inserted and `event.preventDefault()` keeps it out; it must be called synchronously. The engine waits for a cancelable handler, and keys typed meanwhile land after the paste), `caretColor`, `caretShape: "bar" | "block" | "underscore"` (block and underscore are one character wide; block redraws the character under it in black or white for contrast), `selectionColor`, `spans` (as on `Text`, `shader` included), `onShaderEnd(id)`, `gutter: { color, activeColor }`, `activeLine`, `defaultMarks`, `renderMark(id)`, `serializeMark(id)` |
| `Image` | `ImageProps` `:270`. `src` path or url; an animated GIF file plays on a loop, muted, from the moment it is shown (the cells renderer shows its first frame); a video file (`.mp4`, `.mov`, `.m4v`) shows its first frame, or the frame at `#t=<seconds>` (`clip.mp4#t=1.5`), decoded at the drawn size like any image, `placeholder`, `error`, `onClick`, `glyph` (the character a device that cannot draw pictures shows instead; without it the cells renderer draws half blocks) |
| `Path` | `PathProps` `:144`. SVG path data (every verb, absolute and relative, including arcs). `d`, `viewBox`, `fill?`, `stroke?: { width, color, cap?, join?, dash? }` (give `fill`, `stroke`, or both; `dash` is a list of on and off lengths in `viewBox` units), `onClick`, `onDrag`, `glyph` (the character a device that draws text, not paths, shows, e.g. `"›"`; without it nothing is drawn there) |
| `MarkedText` | `MarkedTextProps` `:255`. `text`, `marks`, `renderMark`, `serializeMark` |
| `Link` | `packages/pixel/src/react/link.tsx`. `href`, `children`, `style`, `onClick(ClickEvent)`. Opens `href` in the default browser on click (`onClick` replaces that), shows the pointer cursor on hover. String children render as `Text` with `style`; use `style.hoverColor` for a hover state |
| `Markdown` | `packages/pixel/src/react/markdown.tsx:25`. `text`, `theme: MarkdownTheme`, `rem`, `streaming`, `codeFamily` (code blocks, default `"monospace"`), `onLinkClick(href)`, `linkUnderline` (`"always"`, the default, or `"hover"` to underline a link only while the pointer is over it), `onImageClick(src)` (a click on an image block, given the path or url as written), `highlight`, `highlightBg`, `id` (starts the key of every text node it renders: block `i` is `${id}:${i}`, table cell `r`, `c` of block `i` is `${id}:${i}:${r}:${c}`; defaults to an id unique to the instance, so selection and copy parts always say which Markdown they came from), `shaders: MarkdownShader[]` (`{ key, start, end, shader }`: a span shader on bytes `start`..`end` of the text node `key`, the same keys and byte ranges `SelectionPart`s and `CopyEvent` parts report, so a copy's parts can be handed straight back; a range across blocks is one entry per block with the same shader `id`), `layout: Partial<MarkdownLayout>` (sizes in multiples of `rem`, merged over `MARKDOWN_LAYOUT`: `blockGap`, `listGap` (space between two items of a list), `quoteGap`, `quoteBarWidth`, `listIndent`, `markerWidth`, `codePaddingX`, `codePaddingY`, `codeRadius`, `cellPaddingX`, `cellPaddingY`, `imageMaxHeight`, `imageRadius`, `headingScale`), `marker(block)` (the text before a list item), `labels: { copy, copied }` (the code block copy button), `renderBlock(block, index, draw)` (draws a block in place of the default; `undefined` keeps the default and `draw()` returns it for wrapping; list markers, indents and the search highlight still surround the result) |
| `WebView` | see WebView |
| `Video` | `packages/pixel/src/video.tsx`. `src`, `fit: "contain" \| "cover" \| "fill"`, `muted`, `loop`, `rate`, `volume`, `range`, `onReady`, `onTime`, `onState`, `ref` → `VideoHandle`, plus `Box` props except `surface` and `children`. See Video |
| `DevTools` | `packages/pixel/src/devtools.tsx:100`. `target: RefObject<WebViewHandle> \| WebViewHandle`, `dock: "bottom" \| "right"`, `panel`, `onAction("close" \| "dock-bottom" \| "dock-right")`, `style`, `keepFrame` |

### Shaders

A shader is a small program in the pxs language that moves and recolours the pixels of a text span or a box, frame by frame, entirely inside the engine. The normative definition of the language is `engine/crates/pixel-shader/SPEC.md`; this is a summary.

```ts
shader(source: string): Shader            // compiles synchronously; throws ShaderError { kind, line, column, message } on bad source
ShaderUse { program: Shader, id: string, params?: Record<string, number | [number, number] | Color>, time?: number, fps?: number, overflow?: "clip" | "visible", source?: "ink" | "cells", margin?: number }
```

Put a `ShaderUse` on a span (`spans: [{ start, end, color, shader }]` on `Text` or `Input`) or on a `Box` (`shader`). The engine renders what it would draw there once into an offscreen buffer (the span's glyphs, or the box with its subtree, inside the box's rectangle), cuts it into square blocks, and runs the program over the blocks every frame. It knows where the span is through wraps, scrolls and resizes, so the app never measures text. Output may fly outside the source; it is clipped to the nearest clipping ancestor (or only to the window with `overflow: "visible"`) and never changes layout. Only the area the effect covered last frame or covers now is repainted, and nothing runs while no shader is live.

A span shader's `source` says what it reads. `"ink"` (the default) is the span's glyphs alone, drawn on a clear buffer, so output outside the glyphs shows what is behind. `"cells"` is everything drawn in the span's cells up to and including its glyphs: the background, a span `background`, the selection highlight, the glyphs. The cells include a one-space slot after each line break inside the span, where the selection highlight reaches past the line's text, so a moved or scaled span leaves no highlight behind. A pixel of the cells that an output lands on is replaced by it (set back to the view's clear colour, then the output composited over it); a pixel of the cells nothing lands on keeps what was under the span without its glyphs. The program runs only over the span's region, so the cost follows the length of the span. Use `"cells"` for effects behind the letters, like a glint across a copied selection, or a scale that redraws the whole cell area; box shaders always read the box.

`margin` grows a span's region by that many device pixels on every side. For a source of cells the margin reads as transparent but has blocks, so a program can gather into it. With `overflow: "clip"` a cells shader's output stays in its cells; with `overflow: "visible"` it may cover anything in the view, and only what it covers is repainted. `sample(p)` reads the source picture at any point of the region (nearest pixel); `smooth(p)` mixes the four pixels around `p`, which keeps strokes even when the picture is drawn at a fraction of a pixel. `sample` at 1.04 to 1.10 doubles and drops pixel columns, so letters look unevenly bold; use `smooth` when a stage needs to read between pixels.

To move the whole source, set the top-level outputs `scale` and `pivot` (both `vec2`, per frame, so they may depend on `t`): every pixel of the region then shows the source scaled by `scale` about `pivot` (default the region's middle), and a pixel of the cells the scaled source no longer covers is cleared, filtered like `smooth` but done natively, row by row and on several threads, so it costs a few nanoseconds a pixel instead of running the program per pixel. `band` and `across` (`vec2`s) narrow where the `blocks` stage runs: only blocks whose `home.x * across.x + home.y * across.y` is in `[band.x, band.y)` run it, and see the scaled picture as `src`; the rest show the picture unchanged, so a moving stripe costs only its own area. Setting any of the four turns this on. To pop a span by `k` without cropping, use `scale = vec2(k, k)`, `overflow: "visible"` and a `margin` of at least `(k - 1) / 2` times the larger side of the region. A full screen of copied text (1300 × 600 device pixels) scaled every frame with a stripe in a band costs about 2 ms a frame on an M4, so it keeps up with a 120 Hz display; doing the same scale with `smooth` in the stage costs about 100 ms.

A program that never reads `t` and has no `dur` is not animated: it runs when it appears and again only when its source, params, region or the view change, and costs nothing in between. An animated program runs every frame, but frames whose output matches the last one repaint nothing.

`origin` and `view` put a program in window space. `view` is the size of the app's pane and `origin` is where the shader's region starts in it, both in device pixels, in the same coordinates as `useRect` and `CaretInfo` (`origin` is floored to whole pixels). `home + origin` is a block's position on screen, so every run that computes from it draws one continuous pattern across text nodes, Markdown blocks and boxes, whatever each run's region is. Both are read every frame, so they follow scrolling, reflow and resizes while the effect runs; `block` and `dur` cannot depend on them. The region is the box's rectangle for a box shader, and the bounding box of the span's cells for a span (grown by `ceil(font / 4)` when it reads its ink). A diagonal sweep shared by every node of a copied selection:

```
pxs 1
dur = 930
blocks {
  let w = home + origin
  let front = t / 930 * (view.x + view.y)
  let d = front - (w.x + w.y * 0.8)
  tint = if d >= 0 && d < 9 { #4f8cff } else { #00000000 }
}
```

`fps` caps how often that one shader animates, in frames a second, like `shaderFps` does for every shader; `0` removes the cap for it, and leaving it unset follows `shaderFps`. `id` names one run: the engine's clock starts when an id first appears and keeps going while it stays. `time` (milliseconds) fixes the clock instead, for tests and scrubbing. When a program with a `dur` passes it, the source is drawn exactly as without the shader and `onShaderEnd(id)` fires once on that `Text`, `Input` or `Box`; remove the shader then. `params` are matched by name against the program's `param` declarations; an unknown name or a value of the wrong type is a `TypeError`. The cells renderer draws the text plainly and still fires `onShaderEnd`. While a shader runs inside a list, that list is repainted instead of kept as a scroll layer.

A program is `pxs 1` followed by params, settings (`block`, the block size in device pixels, and `dur`), top-level `let`s, sprites, and up to two stages: `blocks { }` runs once per block that has ink (inputs `home`, `src`, `index`, `char`; outputs `pos`, `tint`, `solid`, `alpha`) and `emit N { }` runs for N particles (input `i`; outputs `pos`, `side`, `color`, `alpha`, `shape`, `frame`, `tint`). The top level may also set `scale`, `pivot`, `band` and `across` (see above). Everywhere: `t` (ms), `n` (characters), `size`, `font`, `block`, `dur`, `pi`, `origin` and `view`. Types are `num`, `vec2` and `color` (`#rrggbb[aa]`); there are no loops or user functions, and every builtin is exactly defined, so a program gives the same pixels on every platform. Builtins: `abs floor round fract min max clamp mix mod snap sqrt sin cos len vec2 hsl hash rand cell sample smooth` (`rand`, `sample` and `smooth` only in stages).

```tsx
const rise = shader(`pxs 1
param gap = 40
block = max(1, round(font / 7))
dur = n * gap + 300
blocks {
  let k = clamp((t - char * gap) / 300, 0, 1)
  pos = if k >= 1 { home } else { snap(home + vec2(0, (1 - k) * 6 * block), block) }
  tint = if k >= 1 { #00000000 } else { #ffd166 }
  alpha = if t < char * gap { 0 } else { 1 }
}`);

<Input spans={[{ start: 0, end: 13, color: theme.text, shader: { program: rise, id: `rise-${n}` } }]} onShaderEnd={() => setRising(null)} />
```

A copy glint that sweeps across a copied Markdown selection from its own top-left, behind the letters, while the whole copy pops by up to 6% about its middle. Positions are worked out in view space (`origin` turns them into each block's own region), so every block of the copy scales about the same point and the stripe lines up across them:

```tsx
const glint = shader(`pxs 1
param from = 0
param to = 0
param middle = vec2(0, 0)
dur = 930
let p = t / 930
let k = 1 + 0.06 * sin(p * pi)
scale = vec2(k, k)
pivot = middle - origin
let front = from + p * (to - from + 40) - 20 - (origin.x + origin.y * 0.8)
band = vec2(front - 9, front)
across = vec2(1, 0.8)
blocks {
  tint = if src.a > 0 { #4f8cff } else { src }
  solid = 1
  alpha = src.a
}`);

function copyShaders(copy: CopyEvent): MarkdownShader[] {
  const rects = copy.parts.flatMap((part) => part.rects);
  const left = Math.min(...rects.map((r) => r.x)), top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w)), bottom = Math.max(...rects.map((r) => r.y + r.h));
  const params = { from: left + top * 0.8, to: right + bottom * 0.8, middle: [(left + right) / 2, (top + bottom) / 2] as [number, number] };
  const margin = Math.ceil(0.03 * Math.max(right - left, bottom - top)) + 2;
  return copy.parts.map((part) => ({ ...part, shader: { program: glint, id: "copy", source: "cells", overflow: "visible", margin, params } }));
}

const [copied, setCopied] = useState<CopyEvent | null>(null);
<Box onCopy={setCopied}>
  <Markdown id="answer" text={text} theme={theme} rem={14} shaders={copied ? copyShaders(copied) : undefined} />
</Box>
```

### Events

`packages/pixel/src/react/events.ts`, `packages/pixel/src/react/reconciler-config.ts`

```ts
PropagatingEvent { defaultPrevented, stopPropagation(), preventDefault() } // events.ts:19
ClickEvent       extends PropagatingEvent { x, y, offset?, character? }              // :12
ContextMenuEvent extends PropagatingEvent { x, y }                       // :18
ScrollEvent      { offset, max, offsetX, maxX }                          // :23
WheelEvent       extends PropagatingEvent { x, y, deltaX, deltaY, precise, mods } // :39
PointerEvent     extends PropagatingEvent { kind: "down" | "up" | "move", button: "left" | "middle" | "right" | "none", mods, x, y } // :48
DragEvent        extends PropagatingEvent { phase: "start" | "move" | "end", x, y, mods } // :61
MouseMoveEvent   extends PropagatingEvent { x, y, offset? }                       // :68
MouseDownEvent   extends PropagatingEvent { button: "left" | "middle" | "right" | "none", mods, x, y } // :73
KeyEvent         extends PropagatingEvent { key, kind: "press" | "repeat" | "release", text?, mods } // :80
PastedImage      { path, width, height, source: "clipboard" | "osc" | "file" } // :185
PasteEvent       { text, path, image, defaultPrevented, preventDefault() } // :192. path: the file the text names, when it is one existing file (quotes, `\ ` escapes, file:// and ~/ undone); image: a pasted bitmap or image file, with empty text. A terminal with the kitty clipboard protocol sends the bitmap itself, so an image pasted over ssh arrives the same way, with source `"osc"`
```

Coordinates are pixels relative to the element.

Pointer events (`onClick`, `onContextMenu`, `onWheel`, `onMouseDown`, `onMouseMove`, `onPointer`, `onDrag`) go to the topmost node under the pointer and every ancestor of it, like the DOM: first the `on…Capture` handlers from the outside in, then the `on…` handlers from the target out. Every event has `stopPropagation()` and `preventDefault()`. Nodes drawn over a node block it unless they are its ancestors; `style.pointerEvents: "none"` lets the pointer through a node and its children.

Stacking follows CSS: `position: "absolute"` and `"sticky"` nodes paint and hit-test above normal-flow nodes, even later siblings of their parent, up to the nearest positioned, clipping (`overflow`), masked, backdrop-filtered, surface or modal ancestor. Among those raised nodes, `zIndex` orders them and ties keep tree order, so a pinned sticky header needs a higher `zIndex` than positioned content that scrolls under it. Every positioned node stacks its own children, so `zIndex` only compares nodes that share a stacking ancestor. Normal-flow content that overflows its box stays under later siblings.

`onMouseEnter` / `onMouseLeave` follow the whole path under the pointer and do not bubble: a box stays hovered while the pointer is over its children. Hover only starts when the pointer moves; a layout change under a still pointer can end hover but never start it. `hoverBackground` / `hoverColor` paint from the same state.

Handlers are passive: the engine runs its built-in action (wheel scrolling, focus and text selection on mouse down, inserting a paste, a focused input's key handling) without waiting. Wrap a handler in `cancelable(handler)` to make the engine wait for it, and call `event.preventDefault()` to cancel the built-in action. Only use it where you need to cancel, since the engine holds input until the handler answers.

### Zoomable boxes

`style.pinchZoom: { max }` makes a box zoomable. While it is zoomed:

- The wheel moves the magnified view up, down and sideways. A list inside that is taller than the view moves the view first and scrolls with what is left; a small scroll box that fits in the view scrolls first. `scrollIntoView` and `scrollTo` also move the view.
- Clicks, hover, drags, links and text selection land on what is drawn under the pointer. A selection dragged past the edge moves the view.
- `onClick`, `onContextMenu`, `onMouseDown`, `onMouseMove` and `onDrag` report where the pointer is on screen, so a menu or a drag preview drawn outside the box can use the values as they are. `onWheel` and `onPointer` report the point in the box's own layout, the same space as `useRect`.
- Text and icons are drawn at the larger size, images are decoded at a higher resolution, and surfaces are scaled up.

Pinching back out ends at exactly the original size. Taking `pinchZoom` off the box also returns it to that size. To keep a pinch for yourself, cancel it in `onWheel` (see `cancelable`). The cell renderer ignores `pinchZoom`.

### Keys

`packages/pixel/src/react/index.ts:156`

```ts
EngineKeyEvent { key: string; kind: "press" | "repeat" | "release"; text?: string; mods: KeyMods }
KeyMods        { shift: boolean; alt: boolean; ctrl: boolean; super: boolean }
```

- Key names are lowercase: `"c"`, `"enter"`, `"escape"`, `"backspace"`, `"tab"`, `"up"`, `"f12"`.
- `onKeyCapture` / `onKey` on a focused `Input` or any of its ancestors get presses and repeats first (`KeyEvent`, with `stopPropagation()` and `preventDefault()`). A `cancelable` handler that calls `preventDefault()` keeps the key from the input. Pass the keys to wait for, `cancelable(handler, ["enter", "shift+v"])`, so typing is not held up by the app: a bare name matches only the unmodified key, a chord matches exactly those modifiers, and a bare character also matches the shifted key that types it. Other keys still reach the handler, without waiting.
- Keys the input does not use, and keys while nothing is focused, then go to `RootOptions.onKey`.

### Surface

`packages/pixel/src/react/surface.ts:15`

| member | what it does |
| --- | --- |
| `present({ bgra, width, height, damage? })` | shows a BGRA frame; `damage` rects limit what is sent |
| `present({ ioSurface } \| { shm }, ...)` | shows a shared texture frame |
| `clear()` | clears the surface |
| `startCapture(dir): SurfaceCapture` | records frames to `dir` |
| `close()` | releases the surface |

## Video

`packages/pixel/src/video.tsx`, `packages/pixel/src/react/video-files.ts`, engine side `engine/crates/pixel-video/`.

`<Video>` plays a video file or an animated GIF the way `<video>` does in the DOM: mounting it opens the file in the engine it is rendered in, unmounting closes it, and changing `src` closes the old playback and opens the new one. The engine decodes (AVFoundation on macOS, in hardware where it can; openh264 in software on Linux), keeps the clock, plays the sound (macOS only) and draws each new frame at the size the box lays out to. No video pixels pass through JS. Settings are props; actions are on the ref. Each `<Video>` is its own playback.

```tsx
const video = useRef<VideoHandle>(null);
const [trim, setTrim] = useState<VideoRange | null>(null);

<Video
  ref={video}
  src="/path/clip.mp4"
  fit="contain"
  muted loop rate={1} volume={1} range={trim}
  onReady={() => video.current?.play()}
  style={{ flexGrow: 1 }}
/>
<TimeLabel video={video} />          // useVideoTime(video) inside

video.current?.seek(ms, { exact: true });
video.current?.step(1);
```

### Props

| prop | what it does |
| --- | --- |
| `src: string` | the file; a new value opens a new playback |
| `fit` | `"contain"` (default: the whole frame, the box's background around it), `"cover"` (fills the box and crops), `"fill"` (stretches) |
| `muted`, `loop`, `rate`, `volume` | default `false`, `false`, `1`, `1` (volume `0..1`); `loop` repeats the file, or the range |
| `range: { startMs, endMs } \| null` | trim: playback, looping, seeks and steps stay inside it; setting a range moves a position outside it to its start |
| `scrubbable` | default `false`; keeps small copies of the frames in memory so `scrub` can follow a drag. Set it before the drag starts, for example when the pointer reaches the timeline |
| `onReady(info)` | `VideoInfo` `{ durationMs, width, height, frameRate, hasAudio, rotation }` once the file is open; `width` and `height` are the displayed size, after the file's rotation (`rotation`, clockwise degrees). `hasAudio` is always `false` on Linux, which plays video silently |
| `onTime(ms)` | about 8 times a second while playing, and right after every seek; never per frame |
| `onState(state)` | `"loading" \| "paused" \| "playing" \| "buffering" \| "ended" \| { error }` |

### VideoHandle (the ref)

| member | what it does |
| --- | --- |
| `timeMs`, `state`, `info`, `playing` | the latest values |
| `play()`, `pause()`, `toggle()` | playing past the end, or from outside the range, starts again at the range's start |
| `seek(ms, { exact? })` | without `exact` it lands on a nearby keyframe. Seeks past the end land on the last frame |
| `scrub(ms)` | call it for every move of a dragged scrubber, and `seek(ms, { exact: true })` on release. It shows the kept copy of the frame at once, and the exact frame when the pointer rests. Without a kept copy it shows each exact frame before it goes to the newest position |
| `step(frames)` | pauses and moves by whole frames, frame accurate |
| `currentTimeMs()` | the time now, estimated between updates, for a smoothly moving playhead |
| `stats(): Promise<VideoStats>` | `{ framesShown, firstFrameMs, lastSeek: { exact, ms } }`, for measuring playback |

Hooks for siblings (a scrubber, a time label, a key handler) take the ref: `useVideoTime(ref)`, `useVideoState(ref)`, `useVideoInfo(ref)`. They work before the ref is attached (`0`, `"loading"`, `null`) and follow a new playback when `src` changes. Pass an object ref (`useRef`, `createRef`), not a callback ref.

### Files without a player

`videoInfo(path): Promise<VideoInfo>` and `videoStill(path, ms, { width, height, exact? }): Promise<{ path, width, height }>` take a video file or a GIF and need no `<Video>` and no root: they run on a worker shared by the whole process. `videoFrameTimes(path): Promise<number[]>` lists when each frame starts, in milliseconds from the start of the video. `frameRate` is an average, so use the frame times to find the frame shown at a moment in a video whose frames last different lengths of time. A still is a PNG fitting `width` by `height` (never upscaled, rotation applied) for posters, image pills, filmstrip tiles and export frames; show it with `<Image src={path} />`. `exact: false` takes the nearest keyframe, much faster. `videoStills(path, times, { width, height }): Promise<VideoStill[]>` makes stills for many moments, such as the tiles of a filmstrip. On macOS a video of up to a minute is read once for all of them, a still can be up to 30 ms before its moment, and a `scrubbable` `<Video>` of the same file uses the same read. Files live in a temp folder removed when the process exits. A poster or filmstrip tile can also be an `<Image src="clip.mp4#t=1.5">`: the engine decodes the frame at the drawn size and caches it like an image, with no file written.

### How a frame travels

- `Videos` (`pixel-video/src/hub.rs`) lives on the engine thread (`pixel-node/src/lib.rs` drains its commands and ticks it after each pump). Each tick it polls every player, applies loop and range, and asks the engine for the size its `<Video>` box is laid out at (`Engine::surface_draw_size`).
- The player gives frames at that size: on macOS one `AVPlayerItemVideoOutput` gives frames at the video's own size for as long as the file is open, and a `VTPixelTransferSession` scales each frame to BGRA at the drawn size (`src/avfoundation/scale.rs`). Adding or removing an output stops AVPlayer's picture and sound, so a resize only changes the scaling. A rotated file gets an `AVVideoComposition` built from the asset. On Linux the decoder scales them itself (below). The frame due at the player's clock is copied straight into the view's surface (`Engine::ingest_surface`), so painting never resamples it and only the video's rect is damaged; the kitty presenter sends just that region with its usual transports.
- A `scrubbable` video on macOS fills a `ScrubCache` (`src/avfoundation/scrub.rs`): a thread reads the frames, scales them to fit 1920 by 1200 and encodes each one as an HEVC keyframe, so any frame decodes alone in a few milliseconds. It starts near the last scrubbed moment and covers a minute on each side of it. Frames closer than 15 ms share a copy, and a copy covers at least 1/2000 of the video. There is one cache per file, shared by every `scrubbable` `<Video>` and `videoStills`, and it is freed a minute after the last of them is done. Rotated files have no cache. On Linux and for GIFs `scrub` uses exact seeks.
- While a video plays the engine wakes about twice per source frame; when paused it sleeps. On macOS AVPlayer owns the clock, the sound and A/V sync; on Linux the player keeps the clock itself (`src/linux/player.rs`).
- On Linux there are no system libraries: `mp4parse` reads the container and `openh264`, compiled from source into `pixel.node`, decodes, in the process (`src/linux/`). Each playback has one decoder on its own thread, which decodes a few frames ahead of the playhead into a small ring, already scaled and converted to BGRA at the drawn size in one bilinear pass (BT.709 or BT.601, limited or full range, from the stream's VUI) and turned by the file's rotation. An exact seek decodes from the keyframe before the target and drops frames up to it; a fast seek lands on the nearest keyframe; a step forward to a frame already decoded is free. `videoInfo` and `videoStill` use their own parser and decoder, and stills decode at the requested size.
- What Linux plays: 8-bit 4:2:0 progressive H.264 (Baseline, Main and High profiles, CABAC and B-frames included) in MP4, MOV and M4V files, with rotation. It plays them silently. Anything else (HEVC, VP8/9, AV1, ProRes, Matroska/WebM and other containers, 10-bit, 4:2:2, 4:4:4, interlaced) fails to open with an error naming what the file is and what is supported; the list is at the top of `src/linux/mod.rs`.
- GIFs play the same on macOS and Linux (`src/gif/`). A file is a GIF when it starts with the GIF signature, whatever its name. Opening one reads where each frame starts and how long it shows (a delay under 20 ms counts as 100 ms, as in browsers); the duration is the sum of the delays and `frameRate` is the average. Seeks and playback follow the real frame times, so a last frame shorter than the others is still reached and shown for its whole delay. One thread per playback draws each frame over what the earlier frames left, following the file's disposal methods, and scales the result to the drawn size. It keeps a copy of the picture every few frames, at most 48 MB per playback, so a seek or a step backwards redraws from the nearest copy. Every seek is exact. See-through pixels stay see-through: the box's background shows behind a playing GIF and a still is a PNG with alpha. A file cut short plays the frames that are whole. `<Image src="clip.gif">` plays an animated GIF through the same player: it opens a muted, looping playback, the engine draws the still first frame until the first played frame arrives, and frames are decoded at the size the image is drawn. Use `<Video>` when the app needs to pause, seek or step.
- Build: nothing extra on macOS or Linux. Other platforms don't build.
- Tests: `cargo test -p pixel-video` generates a High-profile clip with B-frames with ffmpeg, whose frames spell their own number, and checks exact stills, exact seeks, the clock, playback while the size changes, rotation (the same clip tagged `-display_rotation 90`), Baseline and Main profiles and MOV/M4V against it; on Linux it also checks that HEVC, Matroska, 10-bit, 4:2:2 and interlaced files are refused by name. `src/gif/tests.rs` encodes small GIFs and checks delays, disposal, scaling, seeks, steps and playback. `packages/pixel/test/video.test.js` covers the component, its ref and hooks against a fake engine.

## WebView

`packages/pixel/src/webview.tsx`

A WebView that loads pages the app doesn't control needs the Chromium sandbox; see the note under Install and run.

### WebViewProps (`:48`)

| prop | what it does |
| --- | --- |
| `src: string` | url to load |
| `id: string` | shares one page between the views of a root that have the same `id`. See Shared pages |
| `placeholder: ReactNode` | with an `id`, drawn in the view until the page has painted at the view's size. Nothing is drawn without it |
| `style` | layout style |
| `preload` | preload script path. It runs in the page and in its iframes |
| `onMessage(channel, data)` | called when the preload script runs `ipcRenderer.send(channel, data)`. `data` has to survive `JSON.stringify`. Channels starting with `pixel:` are reserved |
| `partition` | session name, made persistent |
| `persist` | `false` keeps the partition in memory: nothing it stores reaches disk, and it is gone when the app quits; its pages get no favicon  |
| `proxy` | proxy rules, e.g. `socks5://127.0.0.1:1080` |
| `clipboardRead` | allows the page to read the clipboard |
| `browserWindowOptions` | Electron `BrowserWindow` options except size and offscreen flags |
| `autoFocus` | focuses on mount |
| `devtools: boolean \| "bottom" \| "right"` | opens Chrome DevTools |
| `hidden` | hides without unloading. With `position: "absolute"` the page keeps following its style's size, 150 ms after the last change, so it is ready when shown. In flow layout it takes no space and keeps its last size. Once it has loaded, a page that is hidden, or whose terminal reports itself hidden, behaves like a background tab in Chrome: `document.visibilityState` is `hidden`, animation frames and painting stop, and timers run at most once a second. A resize wakes it until it has drawn at the new size |
| `backgroundThrottling` | `false` keeps the page running while it or its terminal is hidden, still reporting itself visible. Default `true` |
| `keepFrame` | keeps the last frame while hidden |
| `onChange(state: WebViewState)` | navigation and page state changes |
| `onPointer(event)` | pointer events over the page |
| `passWheel: boolean \| (event: WheelEvent) => boolean` | who scrolls when the wheel turns over the page. By default the page does and nothing around the `<WebView>` scrolls. With `true` the page gets no wheel events and the scrollable `Box` around it scrolls, without waiting for JavaScript. A function runs for every wheel event and returns `true` to pass that event to the `Box`; it has to answer synchronously, so base it on what the page sent earlier through `onMessage` |
| `onContextMenu(params)` | right click in the page, Electron `ContextMenuParams` |
| `onOpenWindow: OpenWindowPolicy` | `"popup" \| "deny" \| "navigate"` or a function returning one |
| `onDownload(progress: DownloadProgress)` | `{ name, savePath, received, total, state }` |

Defaults: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`. `defaultOpenWindow` (`web/host.ts:25`) returns `"popup"` for new windows, else `"navigate"`.

### Shared pages

`packages/pixel/src/shared-page.ts`. Views with the same `id` show one page, so a page can move between places in the app without loading again, for example from a card to full screen and back.

```tsx
<WebView id="preview" src={url} style={{ width: "100%", height: 300 }} />
{fullScreen && (
  <Box style={{ position: "absolute", inset: { top: 0, left: 0 }, width: "100%", height: "100%" }}>
    <WebView id="preview" src={url} style={{ width: "100%", height: "100%" }} />
  </Box>
)}
```

- One view shows the page at a time: the last mounted view that isn't `hidden`. The other views keep their layout and draw nothing.
- When that view unmounts or becomes `hidden`, the page returns to the view mounted before it. When no view with the `id` is left, the page closes. A view that unmounts in the same commit another one mounts hands the page over.
- The page keeps its renderer process, scroll position, form values, navigation history and keyboard focus. It takes the size of the view that shows it, and the view draws only its `placeholder` until the page has laid out and painted at that size.
- The first view to mount creates the page from its `src`, `partition`, `persist`, `preload`, `proxy`, `clipboardRead`, `navigationPrefix` and `browserWindowOptions`. Later views don't load their `src`; a change of `src` on the view that shows the page navigates it.
- Handlers are called on the view that shows the page. `onChange` runs with the current state each time a view gets the page.
- A `WebViewHandle` from any of the views controls the page, except `focus()`, which does nothing while another view shows it.
- An `id` belongs to one root. `id` is ignored when `page` is set.

### WebViewState (`packages/pixel/src/web/types.ts:5`)

`{ url, title, loading, canGoBack, canGoForward, findMatches: { active, total } | null, zoom, favicon: string | null }`

### createPage

`packages/pixel/src/page.ts`. A page that runs without a root, an engine or a terminal, and that a `<WebView>` can show later.

| export | what it does |
| --- | --- |
| `createPage(options: PageOptions): Page` | starts a page of `options.size` CSS pixels. It loads, runs timers and animation frames, and reports itself visible and focused, but it never paints |
| `<WebView page={page} src={page.state.url}>` | shows it: painting starts and the page takes the view's size. Its handlers come from the `<WebView>` while it is mounted |
| unmounting that `<WebView>`, or stopping its root | hides it: painting stops and `PageOptions` handlers, `size` and `screen` apply again. The page keeps running |
| `page.close()` | ends the page. Nothing else does |
| `createRoot({ pageScale })` | the `scale` the pages were created with. A page's device scale can't change, so on a display with another scale pixel zooms pages by `root.pageZoom` instead |
| `zoomPages(pages, ratio)` | applies `root.pageZoom` to existing pages when a root shows them, and its inverse when it stops |

### WebViewHandle (`:67`)

| member | what it does |
| --- | --- |
| `executeJavaScript(source)` | executes a script in the page and returns a promise |
| `restartPainting()` | restarts offscreen painting |
| `webContents` | available only inside the Electron host |
| `state` | current `WebViewState` |
| `onChange(listener): () => void` | subscribes to state changes |
| `loadURL(url)` | navigates |
| `back()`, `forward()`, `reload()` | history navigation |
| `focus()`, `blur()` | keyboard focus |
| `zoom(1 \| -1 \| 0): number` | zoom in, out, reset; returns zoom level |
| `find(text)`, `findNext(forward)`, `stopFind()` | find in page |
| `copySelection()` | copies the selected text to the clipboard |
| `cdp(method, params?)` | sends a Chrome DevTools Protocol command |
| `openDevtools()`, `closeDevtools()` | Chrome DevTools |
| `closePopup()` | closes the open popup |
| `recording: WebViewRecording` | `start(dir)`, `onFrame(listener)`, `frameSize()`, `pinFrameRate(pinned)`, `invalidate()` (`:88`) |

### Page API

`packages/pixel/src/preload/index.ts`. Injected into every page as `window.pixel`:

```ts
pixel.theme(): TerminalTheme           // { background, foreground, ansi }
pixel.onTheme(cb): () => void          // subscribe to theme changes
pixel.quit(): void                     // same as navigating to pixel://quit
```

## Hooks and helpers

| export | file:line | what it does |
| --- | --- | --- |
| `useTerminalColors(): TerminalColors` | `react/colors.ts:27` | `{ foreground, background, palette }`, updates live |
| `makeTheme(colors): Theme` | `theme.ts:36` | UI palette from terminal colors: `bg fg muted disabled accent field fieldBorder hover hoverStrong hairline selection red green yellow magenta cyan` |
| `useRect(ref): Rect \| null` | `layout.ts:11` | laid out `{ x, y, width, height }` of a node |
| `useStore(store)` | `react/devtools/store.ts:30` | subscribes to a `{ get, set, update, subscribe }` store |
| `setClipboard(text)` | `react/index.ts:150` | copies via OSC 52 |
| `requestClipboardImage()` | `react/index.ts:144` | requests a clipboard image |
| `highlight(source, language): HighlightSpan[]` | `react/native.ts:205` | tree-sitter spans `{ start, end, capture }`; capture indexes `HIGHLIGHT_CAPTURES` |
| `diff(old, new, contextLines?): DiffRow[]` | `react/native.ts:211` | line diff with word emphasis |
| `parseMarkdown(source, streaming?): MarkdownBlock[]` | `react/native.ts:238` | markdown blocks |
| `captureFilmstrip(dir, frames, tileWidth, width, height)` | `react/native.ts:228` | image strip from recorded frames |
| `encodeRecording(jobJson, onProgress?)` | `react/native.ts:197` | encodes recorded frames or a media file to video ([job](#encoderecording-job)) |
| `useVideoTime(ref)`, `useVideoState(ref)`, `useVideoInfo(ref)` | `video.tsx` | the time (a few updates a second), state and info of the `<Video>` holding `ref` |
| `appLog(level, target, text)` | `react/index.ts:52` | writes to the devtools log panel |
| `engineLogs` | `react/devtools/stores.ts:6` | engine log store |
| `QUIT_URL` | `web/host.ts:20` | `"pixel://quit"` |

### encodeRecording job

The job names its frames with exactly one of:

- `captureDir`: a folder of frames pixel recorded.
- `sourceFile`: an image (png, jpg, a gif with one frame, webp, bmp) shown as one frame at 0 ms, or a video pixel can play (mp4, mov, m4v, an animated gif), read at its full size, turned upright, at the times its frames show.

`crops[]` and `shots[]` take an optional `frame`, an index into the source's frames; without it the frame on screen at `tMs` is used. Everything else (`markup`, `region`, `trim`, `pointer`, `clicks`, `links`, `stage: "stills" | "video"`) works the same for both.

## @zenbu-labs/pixel/ssh

`packages/pixel/src/ssh/index.ts`

| export | line | what it does |
| --- | --- | --- |
| `connectSsh({ target, bundle?, remoteBase?, status? }): Promise<SshSession>` | `:209` | opens a SOCKS tunnel, optionally uploads and starts a bundle |
| `SshSession` | `:201` | `{ destination, socksPort, url, view: { proxy, partition }, stop() }` |
| `openSshTunnel(target, status, options?)` | `:137` | `ssh -f -N -M -D` tunnel, returns `SshTunnel` |
| `startBundle(tunnel, dir, options)` | `:279` | uploads `dir` once per content hash, runs its `start` script, waits for `READY <url>` |
| `socksProxyRules(tunnel)` | `:247` | `socks5://127.0.0.1:<port>` |
| `parseSshTarget`, `resolveSshTarget`, `validateSshTarget` | `:27`, `:43`, `:60` | parse and validate `user@host[:port]` |
| `validateBundleDir(dir)` | `:251` | checks for an executable `start` script |
| `REMOTE_BUNDLES_DIR` | `:272` | remote bundle location |

Usage: `<WebView src={session.url} {...session.view} />`. Example: `examples/ssh`.

## @zenbu-labs/pixel/pair

`packages/pixel/src/pair/`

Renders a pixel app on the computer with the screen while it runs on the computer you ssh'd to, into the same ssh
session: frames stay on the screen's computer (shared memory into the terminal) and input is native. The remote side
transfers to local rendering; the screen's computer handles it by running the app's pixel process there, drawing into the
remote's terminal. pixel/pair only carries the terminal. It gives each side messages to deliver and takes the ones that
arrive; how they travel, who may connect, and everything else the app's two sides say to each other is the app's.

| export | line | what it does |
| --- | --- | --- |
| `transferToLocalRendering({ send, tty?, env?, args?, meta?, signal?, onStarted? }): LocalRendering` | `transfer.ts:108` | remote side: hands its terminal to rendering on the screen's computer (raw mode, input, resizes, output; put back on exit, drop or kill) |
| `LocalRendering` | `transfer.ts:38` | `{ receive(message), disconnected(), done: Promise<LocalRenderingResult> }` |
| `LocalRenderingResult` | `transfer.ts:36` | `{ started: true, code, lost } \| { started: false, error: LocalRenderingError }`; `lost` means the connection dropped while it rendered |
| `LocalRenderingError` | `transfer.ts:28` | `noTerminal`, `protocol` (with `older`), `refused` (also when the app's process can't be started or exits before it draws), `disconnected` (before start), `cancelled` (before start), `timeout` |
| `handleLocalRendering({ send, start, log? }): HandledRendering` | `handle.ts:66` | screen side: runs the app's pixel process with `start({ args, env, meta })` and relays its terminal |
| `HandledRendering` | `handle.ts:36` | `{ receive(message), disconnected(), stop(), closed }` |

```ts
// remote
const rendering = transferToLocalRendering({ send: (m) => conn.send({ pixel: m }), args: ["--open", file], meta: { machine } });
conn.on("message", (m) => m.pixel && rendering.receive(m.pixel));
conn.on("close", () => rendering.disconnected());
const result = await rendering.done;

// screen
const handled = handleLocalRendering({
  send: (m) => conn.send({ pixel: m }),
  start: (launch) => ({ command, args: launch.args, env: { ...launch.env, MY_APP_REMOTE: String(launch.meta.machine) } }),
});
conn.on("message", (m) => m.pixel && handled.receive(m.pixel));
conn.on("close", () => handled.disconnected());
```

What the app's transport must do: deliver each message whole (`Uint8Array`), in order, both ways, and call
`disconnected()` on both sides when the connection is gone. Each side also pings every 2 s and treats 6 s of silence as
a disconnect. Terminal output is acked: the screen side stops reading the pixel process's output while more than 4 MB is
unacked. The first message carries the protocol range (`wire.ts`); ranges that don't overlap are refused
(`PIXEL_PAIR_PROTOCOL=a-b` overrides it, for tests).

The terminal transferred is this process's own (stdin and stdout, resizes from `SIGWINCH`, `process.env`) unless `tty`
names a terminal device, for a process that isn't in the terminal it serves, like a daemon handed `/dev/ttys012` by
the CLI the user ran: it opens the device (`O_NOCTTY`), watches its size, and reads the terminal's description from
`env`. Either way it resets and restores the terminal if the process is killed (a watcher on the same tty).

`start` gets `args` and `meta` from the remote and the `env` the process must run with; it may return a
`{ pid, stop(), exited }` handle instead of a command. `meta` reaches the process only if the app passes it on, through
`env` or `args`, along with whatever it needs to reach the app's own messages. Whoever can deliver messages to `receive`
can start the app's process with chosen args: only do that for connections the app has authenticated, and treat `args`
and `meta` as input from that computer.

The process's env (`terminal/stream.ts`, built by `streamEnv`): `PIXEL_TERMINAL_STREAM` (the socket it draws into),
`PIXEL_TERMINAL_SIZE` and `PIXEL_TERMINAL_ENV` (the terminal's description, JSON). The description comes from the
remote, the side attached to the terminal: `TERM`, `TERM_PROGRAM`, `TERM_PROGRAM_VERSION`, `COLORTERM`, `COLORFGBG`,
`LANG`, `LANGUAGE`, `LC_*`, plus `PIXEL_TERMINAL_FEATURES=local-terminal` (shared memory and native input, read in
`engine/crates/pixel-terminal/src/presenter.rs`). The screen side drops any other name. A streamed process hands that
description to the engine as its session env (`root.tsx`) and skips terminal detection: it never reads its own
environment for the terminal, so the variables of whatever started it on the screen's computer (a `TMUX`, a
`KITTY_WINDOW_ID`) don't apply. A streamed process always draws with kitty graphics and ignores `PIXEL_RENDERER`: transferring rendering
only pays off for graphics, and a terminal without them is served as well by cells drawn on the remote. Terminal probes
cross the connection and ssh, so with `local-terminal` the engine waits up to 1.5 s for their replies instead of 300 ms
before falling back to sending frames inline. When the app's process exits, its remaining output is relayed before
`exit` is sent (giving up after 5 s without progress). The remote resets the terminal only when the app couldn't restore
it: the connection dropped, the exit code isn't 0, or the output was cut off; a clean exit leaves the terminal, and any
images in it, as the app left it. Cancelling on the remote (a signal or `signal`) asks the screen side to stop the app
with `SIGTERM`, relays its teardown, and resets only if no clean exit arrives within 3 s. Pane integrations (kitty remote control,
tmux, multiplexer panes) are off: neither the
remote nor the terminal can say which pane on the screen's computer it is.

Tests: `packages/pixel/test/pair.test.js`.

## @zenbu-labs/pixel/terminal

`packages/pixel/src/terminal/index.ts`

| export | what it does |
| --- | --- |
| `detect(env?, run?): Terminal \| null` | detects herdr, tmux, the herdr desktop app, tty7, wezterm, kitty, cmux, supacode, ghostty, vscode, in that order |
| `checkTerminal(terminal, env?): Promise<{ terminal, graphics }>` | detection plus kitty graphics probe |
| `probeGraphics(terminal)` | kitty graphics query with a 500ms timeout |
| `canSplit(terminal)` | whether the terminal implements `split` |
| `cannotOpenPanes(terminal)` | user facing message when it cannot |
| `GRAPHICS_SKIP_ENV` | `"PIXEL_SKIP_GRAPHICS_CHECK"` |
| `shellIn(env): Run` | runs a command in a login shell |
| `bracketedPaste(text)`, `shellLiteral(text)`, `PASTE_KEY` | text helpers for `sendText` |
| `callerTty()` | `{ path, denied }` for the calling process |

`Terminal` interface (`packages/pixel/src/terminal/terminal.ts:34`). Every method is optional:

```ts
name; wrapper?: "tmux"; reportsCssPixels?;
prepare?(); getCurrentPane?(ctx): Promise<Pane | null>; split?(req: SplitRequest);
listPanes?(opts?): Promise<PaneDetails[]>; neighbor?(from, direction): Promise<Pane | null>;
sendText?(pane, text); pasteKey?(pane); focusPane?(pane);
SplitRequest { from: Pane; direction: "right" | "left" | "down" | "up"; command: string[]; size: number | null; tty: string | null } // :25
```

Implementations: `packages/pixel/src/terminal/terminals/*.ts`, registered in `terminals/index.ts`. Terminals can also implement the same methods over a unix socket: `../README.md#implementing-the-api-in-your-terminal`, client in `../shared/src/terminal-socket.ts`.

## Embedding in a TUI

Messages the app accepts are parsed in `engine/crates/pixel-terminal/src/hosted.rs` (`parse_line` at `:106`), env handling in `packages/pixel/src/root.tsx:94`. Reference hosts: `examples/tui-host-ts/src/host.ts`, `examples/tui-host/host.py`.

The host starts the app with:
- `PIXEL_EMBED=<socket path>`
- `PIXEL_TTY=<host tty>`

Messages are newline delimited JSON over that socket.

```
app  → { type: "join" }
host → { type: "init", cols, rows, width, height, cell: [w, h], imageId, transport: "file" | "inline", focused, colors? }
app  → { type: "placed", imageId, cols, rows }        // host prints U+10EEEE placeholder cells for imageId
app  → { type: "title" | "pointer" | "clipboard" | "status", ... }
host → { type: "key", key, kind: "press", mods, text? }
host → { type: "mouse", kind: "down" | "up" | "move" | "scrollup" | "scrolldown", button, mods, x, y }
host → { type: "size" | "paste" | "wheel" | "focus" | "colors" | "devtools", ... }
```

`../claude-code-plugin` uses this path to show pixel frames in a Claude Code pane.

## Architecture

The engine is device-neutral. It knows how text measures and what step layout lands on, and hands back a description of what to draw; backends decide how it becomes pixels or characters.

- **Device** (`pixel-core/src/device.rs`, given in `HostInfo.device`, changed later with `Event::Device`): `text: Arc<dyn TextMetrics>` (advance per character and line height; the default measures with the font), `lattice: (x, y)`, `scroll: Arc<dyn ScrollProfile>` (`Smooth` for pixels, `Step { per_tick }` for whole rows), `colors: ColorDepth`, `pointer: Pointer`.
- **Lattice:** before layout, px lengths in styles become whole units (a positive size keeps at least one; vertical lengths under 0.7 of a unit round to nothing), a border is given a whole unit of room, and a fixed size that room would leave without a unit of content grows by it. After layout every box's edges are rounded to the lattice, cumulatively from the root so siblings stay flush. A box under half a unit thick draws as a `Rule` across the middle of its unit. At `(1, 1)` none of this applies.
- **Scene** (`pixel-core/src/scene.rs`, recorded in `src/record.rs`): per view, a tree of items in paint order. Each item has its bounds, clip, opaque and fill hints, and ops: `Rect`, `Gradient`, `Border`, `Rule`, `Text`, `Image`, `Surface`, `Icon { path, glyph }`, `Caret`, `Selection`, `Scrollbar`. Items that scroll, stick or show a surface are layers, with z-order, scroll offset and extent, and a `Change` against the view's previous scene: `New`, `Content`, `Offset { by }` (only moved) or `None`. The engine paints nothing itself, not even the caret, selection or scrollbars.
- **Frame** (`backend.rs`): the window size, fonts, each visible view's scene with its origin, clear color and damage (`None`, `Whole`, `Parts` for surface-only changes), the split divider, and overlay ops (inspector highlights). It carries no pixels.
- **pixel-raster:** `Raster::render(&frame, RasterOptions)` paints scenes into canvases and composes them: `scroll_layer` paints the biggest list on its own canvases so a presenter can move it, `direct` keeps each view's canvas for presenting without a window copy, `host_surfaces` leaves surfaces transparent and lists their placements and the UI covering them. `pixel-kitty`, `pixel-node` recording and `examples/appkit-backend` use it.
- **pixel-cells:** reads the same scenes with a cell lattice and its own `TextMetrics` (every grapheme is its display width in cells, every line one cell). See Cell rendering.

## Backends

The engine draws through `pixel_core::backend::Backend` (`engine/crates/pixel-core/src/backend.rs`). The terminal is one backend (`pixel-terminal`); others live in their own repos and depend on `pixel-core`, `pixel-bridge` and usually `pixel-raster`.

- Required: `start` (first size, colors and `Device`), `waker`, `poll(timeout)` (the only place the engine thread blocks), `present(Frame)`.
- Optional hooks: `poll_metrics` (hosts that ask for their size), `pending_present`, `animating`, `before_frame`, `idle`, `spare` (idle time before a deadline, e.g. to warm glyphs), `deadline`, `schedule_present` / `take_presented_at` (pacing), `byte_rate_limit`, `set_title`, `set_status`, `set_pointer_shape`, clipboard reads and writes, `system_clipboard` (where image pastes are read from; the terminal uses arboard, and returns none inside an ssh session, where that clipboard belongs to the other machine), `message` (app to backend), `describe` (extra `root.info` fields).
- Timed waits (the terminal's input poll up to the next frame, the present wait) go through `pixel_core::backend::wait_readable` and `sleep_until`. On macOS these use a kqueue timer marked critical, because a process started from a background launchd job (an agent or CI daemon) otherwise has every sleep and poll timeout stretched by up to 100 ms, which drops a 120 Hz animation to about 10 fps.
- Backend events: input (`Key`, `Mouse`, `Wheel` steps, `Pinch`, `Paste`, `Focus`) and host changes (`Resize`, `Colors`, `Device`, `Visible`, `Redraw`, `Closed`, `ClipboardData`, `ClipboardPaste`). `ClipboardPaste` is a paste made in a terminal that has the kitty clipboard protocol (mode 5522): it carries the MIME types on the clipboard and a one time password, and the engine reads `text/plain` when it is offered, otherwise the first image type, holding typed keys until pasted text arrives. `Message(json)` reaches the app as an event with its own `type`; unknown types go to `onBackendMessage` on a `@zenbu-labs/pixel/core` root, and its `sendToBackend(message)` goes the other way.
- Surfaces drawn by the host: match them to JS surfaces with `surfaceId` from `@zenbu-labs/pixel/core`.
- Binding code that knows its backend reaches it with `engine.backend.downcast_mut::<B>()` (pixel-node does this for the presenter overlay).
- Node: a backend package ships its own `.node` built from `pixel-node` plus its crate, calls `register_backend`, and makes its engine with `PixelEngine.withBackend(name, options)`.
- Hosts without node: install a binding with `setBinding` and use `createRoot({ engine })` from `@zenbu-labs/pixel/core`.
- Terminal renderers: `TerminalBackend` holds one `Box<dyn Presenter>` and asks it everything that depends on how frames are drawn (presenting, idle work, deadlines, pointer shapes, the device, native scroll input). `KittyPresenter` wraps `pixel_kitty::Kitty`, which reaches the terminal through its `Tty` trait; `CellsPresenter` wraps `pixel_cells::CellPresenter`. `PIXEL_RENDERER=kitty|cells` picks one (kitty is the default, which `pixel` keeps when the graphics probe passes); `root.info.renderer` says which.
- `examples/appkit-backend`: a macOS window as a backend (AppKit events in, frames onto a `CALayer`), driving the engine with the same JSON ops React sends. `cargo run` in that folder.

## Cell rendering

Terminals without kitty graphics get the cell backend (`engine/crates/pixel-cells`, one of the renderers `pixel-terminal` chooses between). `pixel` picks it when the graphics probe is refused or unanswered (the probe ends with a device-attributes request, so a terminal that ignores the graphics query answers "no" quickly); `PIXEL_RENDERER=cells` forces it. `root.info.device` is `{ name: "cells", lattice: [cellWidth, cellHeight], ... }`; apps size things in cells and give `Path`/`Image` a `glyph`.

- **Device:** `cell_device(cell, tier)` (`device.rs`): cell text metrics, the cell lattice, `Step` scrolling of three rows per wheel tick, the color tier, a coarse pointer.
- **Grid:** parallel arrays; a cell's character is a tagged u32 (character, pooled grapheme, the covered half of a wide one, or unknown after a scroll); colors are terminal default, palette index or RGB (`grid.rs`).
- **Painter:** scene to grid with alpha blending (a translucent fill keeps the glyph under it and tints it), clips, box-drawing for `Border`, line glyphs for `Rule`, an `Icon`'s glyph, `■` for dots, a filled cell for a vertical scrollbar thumb and track (`▐` with 16 colors or fewer), `▄` for a horizontal one, half blocks for images, a box labelled "live view" for web views and videos; the `Caret` becomes the hardware cursor (`paint.rs`).
- **Scroll regions:** the presenter follows each scroll layer's offset. When one moved by whole rows, it sets `DECSTBM` over the layer's rows, scrolls them with `SU`/`SD` and resets the region, if that leaves fewer cells to write than repainting (whatever beside the layer shares its rows moves too and counts against it). Then it diffs as usual (`lib.rs`, `encode.rs`, `CellGrid::stale_cells`).
- **Encoder:** diffs against the last grid (one compare skips an unchanged row), resends SGR and cursor moves only when they change, handles wide and variation-selector glyphs, wraps frames in `CSI ?2026h/l`, places the hardware cursor last with `DECSCUSR` for the caret shape, and writes nothing for an unchanged frame (`encode.rs`).
- **Colors:** truecolor, 256, 16 (matched against the terminal's own palette from OSC 4, with its default colors as candidates) or none, from `NO_COLOR`, `COLORTERM`, `TERM`, `TERM_PROGRAM`; `PIXEL_COLORS=truecolor|256|16|mono` overrides (`color.rs`).
- **Tests:** `TestBackend` gives text snapshots of the grid and every frame's bytes.

## Rendering

Rust: `engine/crates/pixel-kitty/src/present/`, drawing what `pixel-raster` painted. JS side: `packages/pixel/src/web/offscreen.ts`, `packages/pixel/src/web/paint.ts`.

- **Frame capture:** WebView frames arrive as an IOSurface on macOS, or as shared memory on Linux, with Chromium's damage rect.
- **Row diff:** each damaged row is compared with the last shown frame. Only changed spans are kept (`surfaces/mod.rs`, `surfaces/convert.rs`).
- **Merging:** spans merge while the added area is under 30,000 px, up to 32 patches per frame (`present/merge.rs`).
- **Patches:**
  - Placed as kitty images above a base image, from an id pool of 96 (`present/transmit_strategy.rs`).
  - Folded or flattened when idle, on resize, or when out of ids.
- **Transport:** shared memory (`t=s`), then temp files, then inline zlib (`t=d`, `o=z`). Over ssh it is inline.
- **Atomic frames:** each frame is wrapped in synchronized output (`CSI ?2026h/l`).
- **Patched mode:** used on Ghostty 1.2+ and kitty. Other terminals and tmux get full frames.
- **tmux:** DCS passthrough plus unicode placeholders.
- **herdr:** full frames over the herdr graphics socket (`engine/crates/pixel-kitty/src/herdr.rs`).
