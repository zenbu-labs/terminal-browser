---
name: terminal-browser
description: A real browser running inside the terminal. It splits the human's terminal pane automatically, so you can show a website side by side with the conversation, render HTML to visualize something, and drive whatever tab is open — snapshot, click, fill, eval — with the `terminal-browser action` subcommand.
---

`terminal-browser open <url>` puts a browser in a terminal pane. On its own it
takes over the current pane. `--split right` (or `down`, `left`, `up`) opens a
new pane beside the human, which is how you show a page next to the
conversation. A path to a local html file works the same as a url, so writing a
page and opening it is a way to show something you built.

`terminal-browser --headless <url>` runs the same browser without showing it
anywhere. It works in every terminal and without one, and shares the human's
profile, so they are signed in to the same sites. Choose by who needs to see
the page:

- The human should see it: `terminal-browser open <url> --split right`.
- Only you need it, to test, read or fill something in: `--headless`.

The human cannot see a headless browser. Never tell them to look at one. If
they need to see it, or to do something only they can, like signing in or
solving a captcha, run `terminal-browser attach <key> --split right` first.
When they close that pane the browser goes back to headless with its tabs, and
you can carry on. If plain `open` says the terminal is unsupported, use
`--headless` only for work the human does not need to see, and tell them it is
not visible.

`--headless` prints the browser's key. Pass it to every later command
(`terminal-browser action --browser <key> -- snapshot`), so you never act on a
browser the human has open. Run `terminal-browser close <key>` when you are done.
`terminal-browser action close` does not close it, it only disconnects.
Permission prompts are denied while nobody can see the browser.

`terminal-browser ls` shows the browsers and tabs in this terminal tab, with the
tab ids the other commands take.

`terminal-browser action -- <command>` is an agent-browser compatible CLI for a
tab that is already open. It targets this terminal tab's browser and its active
tab unless you select another one.

When you use the terminal-browser action sub command, the user will visually
see in the browser tab an indication that you are acting on the browser tab. This
will automatically hide after a preset duration, where the countdown resets
everytime terminal-browser action is used. But its a much better experience
for the user if after the last time you plan to use terminal-browser action you
run terminal-browser action done, which immediately clears the indication
that you are using the browser tab

Some pages publish WebMCP tools: named actions with a JSON schema that the
page runs itself. agent-browser announces them when a page has them, and
`terminal-browser action -- webmcp list --json` shows the full schemas. Prefer
`terminal-browser action -- webmcp invoke <tool> --params '<json>'` over
snapshot, click and fill when a tool covers what you need; it is faster and
does not break when the layout changes. Tools can carry annotations. Treat
`readOnly: false` as a change to the user's data and `consequential: true` as
something to confirm with the user before invoking.

## Command reference
