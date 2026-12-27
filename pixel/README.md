<img width="86" height="86" style="margin-bottom: -10px" alt="The PixelGUI logo: a red square stacked on a green and a blue square" src="website/app/icon.svg" />

# PixelGUI

A library for building graphical applications in the terminal

```
npm create @zenbu-labs/pixel@latest
```

<img alt="PixelGUI demos: terminal-browser, terminal-code and Zed running in a terminal" src="website/public/media/demos.gif" height="400" />

## Notable features:

- A react API to use a rust based graphics engine that runs in the terminal
- WebView component that lets you render web content
- Support for proxying network requests made by the webview over an SSH connection
- Can be embedded inside other terminal applications
- Built in devtools (element inspector, profiler, log viewer)
- Cross platform

## Projects using PixelGUI

- [terminal-browser](https://github.com/zenbu-labs/terminal-browser) - a browser inside the terminal
- [terminal-code](https://github.com/zenbu-labs/terminal-code) - vscode inside the terminal
# Docs

The documentation below is meant for humans. For detailed api documentation for your agents please reference [AGENT-DOCS.md](./AGENT-DOCS.md), the [examples](./examples), and the codebase itself.

## How does it work

PixelGUI allows for GUIs in the terminal by using a terminal feature to display raw pixels. Terminal programs can use this feature through a standard known as the [kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/). This standard allows terminal programs to write instructions to stdout that tell the terminal:
- what pixels to display
- what region to display the pixels

Under the hood, the PixelGUI library is converting UI definitions into kitty graphics instructions.

## Ship a standalone app

The [starter app](packages/create-pixel/template/src/main.tsx) renders with Pixel and React. Its [package.json](packages/create-pixel/template/package.json) runs TypeScript for `npm run build` and calls [bundle.sh](packages/create-pixel/template/bundle.sh) for distribution.

```sh
npm create @zenbu-labs/pixel@latest my-app
cd my-app
npm run bundle
```

The example uses npm and its `package-lock.json`. Commit the lockfile and run `npm ci` before `npm run bundle` in CI. Build once on each target machine or matching CI runner. The script supports macOS and Linux on x64 and arm64.

For example, on an Apple silicon Mac, send the user `my-app-darwin-arm64.tar.gz`. They can extract it anywhere and run it with these commands.

```sh
tar -xzf my-app-darwin-arm64.tar.gz
./my-app/run
```

The archive contains the compiled app, production dependencies including the matching native Pixel renderer, and a pinned Node executable with its license. The launcher uses the local Node binary to start Pixel and forwards arguments to the app. Users need neither Node nor npm installed. If the app reads assets from disk, copy those assets into the staging directory alongside `dist` in the bundle script.

## WebViews

`<WebView>` renders pages with a browser engine, which is a separate download. Run your app with `pixel dev` during development and the first `<WebView>` downloads the engine into `node_modules/@zenbu-labs/pixel/electron/dist`. The rest of the app keeps running while the view shows the download. The first WebView starts a browser process that every view in the application shares. Pixel stops the process ten seconds after the last view closes.

```sh
pixel dev .
```

`pixel .` never downloads anything. When the engine is missing, the `<WebView>` shows an error and calls `onBrowserError`.

To ship the engine with your app, download it into the bundle at build time. `npm create @zenbu-labs/pixel@latest` adds this line to `bundle.sh` when you say your app will use WebViews.

```sh
node "$app/node_modules/@zenbu-labs/pixel/scripts/download-engine.mjs" "$target"
```

`$app` is the folder being bundled and `$target` is one of `darwin-arm64`, `darwin-x64`, `linux-arm64` or `linux-x64`.

<!-- fixme: placeholder copy -->
### Offer WebViews as an add-on

An app can ship without the engine and install it when the user asks for a feature that needs it. The engine adds about 120 MB to a compressed bundle on an Apple silicon Mac. Create the app without WebViews, or remove the `download-engine.mjs` line from `bundle.sh`. The app then runs the same script itself:

```ts
import { spawn } from "node:child_process";
import path from "node:path";
import { checkMachineWebViewSupport } from "@zenbu-labs/pixel/browser";

const pixel = path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
const script = path.join(pixel, "scripts/download-engine.mjs");

const child = spawn(process.execPath, [script, `${process.platform}-${process.arch}`], { stdio: "ignore" });
child.once("close", () => {
  const support = checkMachineWebViewSupport();
  if (support.available) showWebView();
  else showError(support.message);
});
```

1. Call `checkMachineWebViewSupport()` when the app starts. The `reason` is `missing` until the add-on is installed.
2. Run the script when the user installs the add-on. The app keeps running during the download.
3. Render the `<WebView>` after the script exits and the check returns `available: true`. The app does not need to restart.

The script installs the engine inside the app's copy of `@zenbu-labs/pixel`, so the user needs write access to the app's folder and `unzip`. A new copy of the app needs the add-on installed again. The script keeps the download in `~/.cache/pixel` and reuses it for the same engine version.

The [optional-webview example](examples/optional-webview) is a complete app with install, error and retry states.

Two environment variables change where the engine comes from:

- `PIXEL_ELECTRON_MIRROR` is the URL of a folder with the engine zip and `SHASUMS256.txt`, for hosting the download yourself.
- `PIXEL_ELECTRON_APP` is the path of an engine that is already on the machine.

### Check a machine before opening a WebView

Linux machines can lack system libraries the engine needs. The `<WebView>` shows what is missing. Apps with their own setup flow can use the helpers from `@zenbu-labs/pixel/browser`.

```ts
import { checkMachineWebViewSupport, installSystemLibraries } from "@zenbu-labs/pixel/browser";

const support = checkMachineWebViewSupport();
if (!support.available && support.packages) {
  console.log("Missing packages: " + support.packages.join(", "));
  installSystemLibraries();
}
```

- `checkMachineWebViewSupport()` returns whether a WebView can run. When it can't, `reason` is `missing`, `libraries`, `loader` or `sandbox`, and `message` explains the problem. It changes nothing on the machine.
- `installSystemLibraries()` installs the missing packages with `sudo apt-get` on Debian and Ubuntu.
- `installAppArmorProfile()` adds the AppArmor profile that Chromium's sandbox needs on some Ubuntu machines, using sudo.

Ask the user before calling an installer. Each one returns a new check.

Pixel ships package names for Ubuntu 22.04, 24.04 and 26.04 and Debian 12 and 13 on x64 and arm64. Other distributions get the list of missing libraries. Apt may upgrade the packages it installs and their dependencies. A library that is installed with an incompatible version is reported as `loader`.

### Sandbox

The `pixel` command turns Chromium's sandbox off unless `package.json` has `"pixel": { "sandbox": true }`. Turn it on for apps that open pages you don't control. An app started directly with Node uses the sandbox unless `PIXEL_BROWSER_SANDBOX=0` is set.

## Rendering types
PixelGUI has 2 ways to render UI:
1. the native react API
2. the webview component

These 2 options will give you significantly different results. 

The webview component lets you render full fidelity webapps, using the chromium browser engine under the hood. This means chromium speed and styling capabilities. 

The native react api lets you define your UI in react, but this gets interpreted by the PixelGUI engine under the hood, which has less styling capabilities than css, and for heavy UI would be less efficient than chromium.

One downside to using the webview component is that it requires your app to spawn a new [renderer process](https://www.chromium.org/developers/design-documents/multi-process-architecture/#architectural-overview), which can easily consume hundreds of mb. While the PixelGUI engine can use <10mb for a simple app.

The native UI and webview component can be useful if paired together since it allows you to embed webview components relative to the native UI elements. This allows you to implement a tabbed browser like [terminal-browser](https://github.com/zenbu-labs/terminal-browser)




## Multiplexers
PixelGUI apps will work in multiplexers, but will have worse performance, and may loose capabilities, like receiving lower precision mouse position values.


This is because multiplexers rewrite the output of terminal programs in a way that:
- forces PixelGUI to send graphics commands in a de-optimized format
- (might) drop requests for terminal features like precise mouse position reporting

[Herdr](https://herdr.dev/) and [tmux](https://github.com/tmux/tmux) are examples of multiplexers that have been tested to work with PixelGUI.


## SSH
PixelGUI will work out of the box over SSH.

Displaying graphics over SSH is possible because PixelGUI sends the image data through stdout, just like any other terminal program output. Though, this is a de-optimization compared to running a PixelGUI app locally. When the terminal and PixelGUI app are on the same machine, PixelGUI transfers image data to the terminal through shared memory.

In supported terminals, PixelGUI will only send changed pixels over the SSH connection to minimmize bandwidth usage and improve performance. 

PixelGUI also comes with support for proxying webview network requests over an SSH connection. This is useful if you want to run a backend on a remote server for an application, but still want the UI to run locally. The best example of this is the PixelGUI app [terminal-code](https://github.com/zenbu-labs/terminal-code), which allows users to install the vscode server on a remote machine, and then run the vscode UI locally through the terminal. Another example is [terminal-browser](https://github.com/zenbu-labs/terminal-browser), which lets you access localhost URLs on a remote machine through this SSH proxying feature.

## Terminal scripting
PixelGUI provides a standardized way to script the host terminal the PixelGUI app is running in.

This is extremely useful if you expect you would want an agent to open the PixelGUI app for you next to itself. For example, imagine the following scenario for the PixelGUI app [terminal-browser](https://github.com/zenbu-labs/terminal-browser):

> [user] Can you open my website inside terminal-browser?
> 
> [agent] Sure!
> 
> [agent] Bash(terminal-browser open localhost:3000 --split right)

In this scenario, `--split right` is powered by PixelGUI's terminal scripting API, which under the hood implements scripting commands for many terminals and multiplexers.


## Devtools

PixelGUI comes with built in devtools, available by right clicking an app in dev mode. The most useful tool is the profiler, which can be used to optimize performance w/ agents by doing the following:
1. start a profile
2. interact with the app to cause slowdown
3. stop and export the profile

Agents can read the exported profile, and optimize based on the data.

The profiler devtool also gives you an option to see what pixel data is being sent to the terminal

https://github.com/user-attachments/assets/681a1578-2c32-4dde-a4e8-2470c4dea7dc


## UI Transparency
PixelGUI native UI and webviews support transparency. By default native UI has transparency on, so it will automatically show your terminal background color, and if your terminal background is transparent, that will also apply to the PixelGUI UI. Webviews by default are opaque, but can be flipped on through the webview options.

Because of internal implementation details, rendering opaque UI is slightly more performant compared to transparent UI. So if you are trying to minimize CPU usage, you can try making all content opaque.



## Questions
If you are curious how something works or behaves, I highly recommend asking your coding agent to clone this github repo and explore this package, then ask whatever questions you want!

