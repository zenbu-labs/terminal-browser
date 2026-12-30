# How terminal-browser draws

The browser's own UI isn't a web page. It is drawn by pixel in a terminal, in device pixels. Only the page inside it is
Chromium. The kit handles the differences marked ✓.

## Units

- `rem` is the terminal's cell height divided by 1.32, not the page's font size. Almost every size in the source is
  `rem * n`: copy it as `calc(var(--rem) * n)`. `Math.round(...)` in the source rounds device pixels: `round(..., var(--d))`.
- `1` for a border is one device pixel, `var(--d)`. `layout.stroke` and `layout.frame` are one CSS pixel.
- Text has many sizes, from 0.66 to 1.35 `rem`, and one weight.

## Text

- ✓ Each glyph is `0.6 * size` wide, rounded to a whole device pixel. `tb.t` sets the letter spacing for it.
- ✓ A line is 1.32 times the text size. A browser rounds the baseline to a CSS pixel, which moves small text up by as
  much as 2 device pixels, so `tb.t` places it itself. Plain text in a div will be off.
- The real caret is thicker than the browser's caret in `tb.field`.

## Boxes

- ✓ Borders take no space. They are drawn over the padding, so use an inset `box-shadow`, not `border`.
- ✓ Tabs and the address have a radius of 0.25 `rem`. Cards, menus and buttons are square, and nothing has a shadow.
- ✓ Fills are transparent layers of the foreground color, because the terminal shows through. Cards are solid.
- ✓ Hover states change at once and the pointer stays an arrow. Tab widths animate for 200 ms, which the kit leaves out.
- ✓ Clicking next to a menu, palette, new tab card or settings closes it. A page dialog stays open.

## Behavior

- ✓ With one tab, the address sits in the middle of the toolbar and the plus is next to it. With two or more, tabs get their
  own row and share its width.
- ✓ A tab shows its close button in place of the icon while the pointer is on it.
- Tabs of localhost pages show the address instead of the title.
- After closing a tab, the next one keeps its width until the pointer leaves, so its close button is under the pointer.
- Tabs too narrow for text show only the icon. The kit cuts the title instead.
- ✓ While an agent controls the page, its frame and tab turn the accent color and the edges glow.
- ✓ The settings window is 75% of the pane, with a minimum size. Under 46 `rem` its sidebar shows only icons.

## Colors the page can't know

The accent, red and green come from the terminal's palette (colors 12, 9 and 10), which the chat doesn't give the page. The
kit uses close ones, so the caret, agent color and main buttons can differ a little from the real browser.

## Where to look in the source

Paths are in `browser/src`.

| part | files |
| --- | --- |
| sizes of the toolbar, page and panels | `session/layout.ts` |
| colors | `ui/theme.ts` |
| toolbar, page frame, progress, glow, devtools | `ui/chrome.tsx` |
| tabs, address | `ui/tab-strip.tsx`, `ui/address-field.tsx` |
| palette, new tab | `ui/modals.tsx` |
| menus | `ui/context-menu.tsx`, and their items in `session/page-menu.ts` and `session/session.tsx` |
| find, toast, download, zoom | `ui/overlays.tsx` |
| dialogs, permissions | `ui/page-dialog.tsx`, `ui/permission-prompt.tsx` |
| settings | `ui/settings/*`, and the settings themselves in `shared/src/config/settings.ts` |
| extensions | `ui/extension-*.tsx` |
| recorder, markup | `ui/record-bar.tsx`, `ui/record-widgets.tsx`, `ui/markup-canvas.tsx` |
| import, clear data | `ui/import-dialog.tsx`, `ui/clear-data-dialog.tsx` |
| icons | `ui/icons.tsx` |
| commands and shortcuts | `shared/src/config/commands.ts` |
