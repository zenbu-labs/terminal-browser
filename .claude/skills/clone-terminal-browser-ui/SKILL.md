---
name: clone-terminal-browser-ui
description: "fixme: placeholder copy — How to clone terminal-browser's UI in HTML: a measured kit (tabs, toolbar, address, menus, palette, new tab, find, settings, dialogs, toasts), how it draws, where each component is in the source, and a capture script that runs the real browser headless. The mock-ui skill uses this for mocks of terminal-browser. Read it whenever you mock, prototype or clone a terminal-browser screen in HTML."
---

<!-- fixme: placeholder copy -->
# Clone terminal-browser's UI

This has the parts that are specific to terminal-browser. The `mock-ui` skill has the rest: the workflow, the toolbar and
cases, and `compare.mjs`. Read that first.

## Start

```sh
MOCK=~/.agents/skills/mock-ui
TB=<terminal-browser checkout>/.claude/skills/clone-terminal-browser-ui
node $MOCK/scripts/new.mjs <name> <browser|window> --kit $TB/kit
```

| template | starts with |
| --- | --- |
| `browser` | working tabs, address, new tab, menu, find, loading and agent control |
| `window` | settings, palette, dialog, permission, toast, error and download over a page |

Find the real component in `browser/src/ui` and copy its numbers. `references/quirks.md` has the rules and a map of the
source files. Write new CSS only for parts the kit doesn't have, as multiples of `--rem`.

## The kit

Colors come from the foreground and background the chat gives the page, mixed the way `ui/theme.ts` does it. Never
hardcode one: use `var(--tb-fg|muted|disabled|bg|accent|field|field-border|frame|hover|hover-strong|hairline|selection|red|green)`.
Icons are read from `ui/icons.tsx` when the mock is made, so every name there works.

| call | makes |
| --- | --- |
| `tb.screen("#app", { rows })` | the app's surface, `rows` terminal lines tall |
| `tb.browser(app, { tabs, page, loading, back, forward, grab, glow, toolbar, extra, on }, ...over)` | draws the whole browser into `app`, with `over` on top. One tab gives one row, more give two. `loading` is 0 to 1, or null |
| tab: `{ url, title, favicon, active, agent, audible, muted, capturing }` | one tab |
| `page` | an element, or a string of HTML, which gets its own frame that the mock can't always reach into |
| `on: { tab, close, tabmenu, mute, newtab, address, back, forward, reload, grab, more }` | clicks |
| `tb.menu(items, { x, y, zoom, onpick, onzoom, onclose })` | a menu at the pointer's `clientX` and `clientY`, kept inside the app, or under the `…` button without them. An item is `{ label, shortcut, icon, checked, off, children }` or `"-"` |
| `tb.palette({ items: [[label, shortcut]], onpick, onclose })` | the command palette, with search and keys |
| `tb.newTab({ results: [{ text, favicon, icon }], query, empty, onquery, onpick, onsubmit, onclose })` | the new tab and address card |
| `tb.find({ query, count, onquery, onnext, onclose })` | the find bar. `.setCount(text)` changes the count without losing focus |
| `tb.settings(app, { section, sections, rows, onsection, onclose })` | settings. Append it after `tb.browser`, because its size depends on the browser. A row is `{ label, hint, on, choices, value, text, node, modified, onchange, onreset }` |
| `tb.dialog({ title, body, input, accept, cancel, onanswer })`, `tb.permission({ host, items, onpick })` | page dialogs and permission prompts |
| `tb.toast({ text, detail, action, alert, failed, sticky, onclose })`, `tb.download({ name, status })` | notices |
| `tb.t(text, size, class)` | text at `size` rem, on the engine's glyph grid. Use it for all text. `wrap` wraps, `cut` ends in an ellipsis |
| `tb.field(size, props)`, `tb.icon(name, size)`, `tb.button(icon, { size, off, on, onclick })`, `tb.pill(label, onclick, main)`, `tb.toggle(on, onchange)`, `tb.select(choices, value, width, onchange)` | the smaller parts |

The kit doesn't have the recorder, screenshot markup, devtools, extension popups, the side panel or the import dialog.
Build those from their source when a mock needs them.

## Capture the real browser

```sh
node $TB/scripts/capture.mjs --steps steps.mjs --out /tmp/mock-ui/real [--cols 110] [--rows 34] [--repo checkout]
node $MOCK/scripts/compare.mjs /tmp/mock-ui/<name>/index.html /tmp/mock-ui/real/<snap>.png --case "<case>"
```

Give the mock the capture's height, `rows: 34` by default.

`capture.mjs` runs a built checkout headless in its own home folder and saves a screenshot plus the position of every text
the browser drew. It needs `testingterm`. By default it runs the checkout the skill is in: `pnpm install` and `pnpm build`
there first, or pass `--repo` with one that is built.

A steps file exports `urls`, the pages to open, and a function that gets `{ term, screen, snap, click, page }`. `screen` is
the reader in `pixel/packages/pixel/test/e2e/screen.mjs` (`node`, `settledNode`, `waitForText`, `waitForGone`), and
`page("first.html")` is a page in `browser/test/e2e/pages`. The end to end test for the feature you are cloning usually has
the steps already.

If the design moved on and the kit is stale, run both `scripts/calibrate-*-steps.mjs` files, compare each snap with the case of
the same name in the `calibrate` template, and fix `kit/`, not the individual mock.
