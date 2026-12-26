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

## Ship a standalone app without WebViews

The [starter app](packages/create-pixel/template/src/main.tsx) renders with Pixel and React. It leaves `pixel.webview` unset. Its [package.json](packages/create-pixel/template/package.json) runs TypeScript for `npm run build` and calls [bundle.sh](packages/create-pixel/template/bundle.sh) for distribution.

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

The archive contains the compiled app, production dependencies including the matching native Pixel renderer, and a pinned Node executable with its license. The launcher uses the local Node binary to start Pixel and forwards arguments to the app. Users need neither Node nor npm installed. Chromium is absent. If the app reads assets from disk, copy those assets into the staging directory alongside `dist` in the bundle script.

## Optional browser support

Pixel apps run on Node. Installing the library gives you the terminal renderer. Each app decides how to offer Chromium for WebViews. The first WebView starts a browser process that every view in the application shares. Pixel stops the process ten seconds after the last view closes.

An app that embeds a preview can declare `"pixel": { "webview": "optional", "sandbox": true }` in package.json and check availability before mounting the view.

```tsx
import { browserSupport, Text, WebView } from "@zenbu-labs/pixel";

const browser = browserSupport();

function Preview({ url }: { url: string }) {
  if (!browser.available) return <Text>{browser.message}</Text>;
  return <WebView src={url} style={{ width: "100%", height: "100%" }} />;
}
```

An app that needs the browser to open can declare `"pixel": { "webview": "required", "sandbox": true }`. The `pixel` launcher checks the browser before taking over the terminal. Apps with a custom launcher can import `browserSupport` from `@zenbu-labs/pixel/browser` and pass `{ executable, installCommand }` to check a packaged binary and show their own setup command.

Use the helpers from `@zenbu-labs/pixel/browser` in your own setup flow. Check `browserSupport({ sandbox: true })` and use the reason to decide what to offer. Run the matching installer only after the user opts in.

- For `missing`, call `installBrowser()` to download Chromium to the user cache.
- For `libraries`, show the missing libraries and the suggested command from `libraryInstallCommand(libraries)`. On Debian and Ubuntu, `installBrowserLibraries()` runs apt interactively.
- For `sandbox`, `installBrowserSandbox()` can install a per-executable AppArmor profile on Linux. Other sandbox restrictions may need an administrator.

Recheck support after each step. Apps that declare WebViews required should run setup from their own launcher before starting Pixel.

Pixel ships package mappings for Ubuntu 22.04, 24.04 and 26.04 and Debian 12 and 13 on x64 and arm64. Release checks test the pinned browser in clean containers for each distribution. Other distributions still receive the list of missing libraries.

The library installer refreshes the apt package index and requests only packages that provide missing libraries. Apt may upgrade those packages and their dependencies. Pixel reports incompatible library versions as loader errors and leaves system upgrades to the administrator.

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

