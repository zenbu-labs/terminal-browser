
interface CommandHelp {
  summary: string;
  usage: string;
  body: string;
}

const COMMANDS: Record<string, CommandHelp> = {
  open: {
    summary: "Open the browser in a terminal pane",
    usage: "terminal-browser open [url] [options]",
    body: `
Opens the browser in the current pane. Pass --split to open it in a new
split pane instead.

The url can be a normal url, a localhost port, or a path to an html file.

Options:
  --split <direction>   Open in a new pane: right, left, down, up
  --size <fraction>     How much of the space the split takes (0.2 to 0.95)
  --ssh <user@host>     Perform all network requests through a remote server, then
                        proxy the result back to the local terminal-browser instance
  --load-extension <dir>
                        Load an unpacked extension in this browser only, until
                        it closes. Can be repeated
  --allow-clipboard-read
                        Lets websites read from clipboard.
  --transparent         Draw websites with no background colors as transparent pixels
  --tab-key <key>       Reuse the tab opened with this key: load the url there and
                        bring it to the front. Opens a new tab with the key if none has it
  --headless            Run the browser without displaying its content to the terminal.
                        Automatically closes after 30 minutes of inactivity
  --viewport <w>x<h>    The page size of a --headless browser, in CSS pixels (default 1440x900)

Examples:
  terminal-browser open localhost:3000
  terminal-browser open ./report.html --split right
  terminal-browser open github.com/zenbu-labs --split down --size 0.4
  terminal-browser open --ssh dev@build-box localhost:8080
  terminal-browser open localhost:3000 --split right --tab-key preview
  terminal-browser open localhost:3000 --load-extension ./my-extension
  terminal-browser --headless localhost:3000
`,
  },
  attach: {
    summary: "Show a headless browser in a terminal pane",
    usage: "terminal-browser attach [id] [options]",
    body: `
Start displaying a headless browser instance in this terminal pane. If closed,
the browser instance will continue running in the background headlessly

Options:
  --split <direction>   Show it in a new pane: right, left, down, up
  --size <fraction>     How much of the space the split takes (0.2 to 0.95)

Examples:
  terminal-browser attach
  terminal-browser attach 90107-1 --split right
`,
  },
  close: {
    summary: "Close a browser instance",
    usage: "terminal-browser close <id>",
    body: `
Close a browser instance

Examples:
  terminal-browser close 90107-1
`,
  },
  ls: {
    summary: "List running browsers and their tabs",
    usage: "terminal-browser ls [options]",
    body: `
Lists the browsers running in this terminal tab, each with its tabs. The tab
ids it prints are what --tab takes in terminal-browser action.

Options:
  --all               Every browser, not just this terminal tab
  --json              Machine readable, including pane ids
`,
  },
  cdp: {
    summary: "Connect your own tools to the browser over the Chrome DevTools Protocol",
    usage: "terminal-browser cdp [options]",
    body: `
Prints a WebSocket address that Puppeteer, Playwright and other DevTools
Protocol clients can connect to. The address contains a secret and works until
the browser quits, so treat it like a password.

Options:
  --json              Print the WebSocket address and the http address, which
                      serves /json/version and /json/list
  --port <number>     Open a plain debugging port without a secret, for tools that
                      only take a port. Any program on this computer, including
                      browser extensions, can control the browser while it is open.
                      Closes when this command stops

Examples:
  terminal-browser cdp
  terminal-browser cdp --json
  terminal-browser cdp --port 9222
`,
  },
  setup: {
    summary: "Configure terminals and agents so terminal-browser works best",
    usage: "terminal-browser setup",
    body: `
Sets up configuration to make terminal-browser work best, this includes:
- installing agent skills

`,
  },
  upgrade: {
    summary: "Upgrade to the latest release",
    usage: "terminal-browser upgrade",
    body: `
Checks this install's release channel and installs the latest version. Does
nothing when already up to date.
`,
  },
  "new-tab": {
    summary: "Open a tab here, and a browser too if there is none",
    usage: "terminal-browser new-tab [url] [options]",
    body: `
Opens a tab in a browser already open. By default, if there is a single
browser open in the current terminal tab, it will open a tab in that browser.
If there are no browsers, a new browser will be opened with the specified tab
as the initial (if ran from a shell without a TTY, it will open in a split to
the right). If there are multiple browsers, new-tab will error and a
--browser <id> is a required argument (<id> can be found by running
terminal-browser ls)

Options:
  --browser <id>      A browser id from terminal-browser ls
  --tab-key <key>     Reuse the tab opened with this key instead of adding one

Examples:
  terminal-browser new-tab github.com
  terminal-browser new-tab --browser 90107-1 localhost:3000
  terminal-browser new-tab --tab-key preview localhost:3000
`,
  },
  "clear-browsing-data": {
    summary: "Clear recent sites, cookies, site data and cache, like a browser's Clear browsing data",
    usage: "terminal-browser clear-browsing-data [options]",
    body: `
Clears recently visited sites, cookies and site data, and cached images and
files, for every site in every terminal-browser window, signing you out. Asks first when run in a
terminal; otherwise needs --yes. Reload open pages to see the change.

Options:
  -y, --yes           Clear without asking
  --history           Only clear recently visited sites
  --cookies           Only clear cookies and site data
  --cache             Only clear cached images and files
  --browser <id>      A browser id from terminal-browser ls

Examples:
  terminal-browser clear-browsing-data
  terminal-browser clear-browsing-data --yes --cookies
`,
  },
  shutdown: {
    summary: "Stop the daemon",
    usage: "terminal-browser shutdown",
    body: `
Every browser in a terminal pane shares one browser process as an optimization. To
fully quit terminal-browser operations, you can use this shutdown command. This will
close all open browsers.
`,
  },
  config: {
    summary: "Get and set settings and shortcuts",
    usage: "terminal-browser config <list|get|set|unset|path> [key] [value]",
    body: `
Reads and writes the settings.json and shortcuts.json files.

Settings are addressed by their settings.json key. Shortcuts are addressed as
shortcuts.<command> and take a comma separated list of key chords, or none to
unbind. unset restores the default.

Commands:
  list                 List every setting and shortcut with its current value
  get <key>            Print the value of one key
  set <key> <value>    Set a key
  unset <key>          Restore a key to its default
  path                 Print the paths of the config files

Examples:
  terminal-browser config list
  terminal-browser config get search.engine
  terminal-browser config set telemetry.usage off
  terminal-browser config set updates.check off
  terminal-browser config set shortcuts.tab.new "cmd+t,ctrl+t"
  terminal-browser config set shortcuts.record.toggle none
  terminal-browser config unset render.fps
  terminal-browser config path
`,
  },
  extensions: {
    summary: "Install and manage Chrome extensions",
    usage: "terminal-browser extensions <command> [args]",
    body: `
Works whether or not a browser is open. Changes show up in open browsers right
away. install, import and remove ask first when run in a terminal; otherwise
they need --yes.

Commands:
  list [--json]              Installed extensions and their errors
  install <id|url|file.crx>  Install from the Chrome Web Store or a .crx file
  import                     Add another Chromium browser's extensions
  load <dir>                 Load an unpacked extension (reloads on change)
  remove <id>                Remove an extension
  enable <id>                Turn an extension on
  disable <id>               Turn an extension off
  update [<id>]              Update Chrome Web Store extensions now
  reload [<id>]              Reload unpacked extensions
  pin <id>, unpin <id>       Show or hide the toolbar icon

Options:
  -y, --yes                  Do not ask first

Import options:
  --from <browser>           Browser to import from
  --profile <name>           Profile to import from
  --all                      Every browser and profile

Examples:
  terminal-browser extensions install https://chromewebstore.google.com/detail/json-formatter/bcjindcccaagfpapjjmafapmmgkkhgoa
  terminal-browser extensions import --from chrome
  terminal-browser extensions load ./my-extension
  terminal-browser extensions list --json
  terminal-browser extensions remove <id> --yes
`,
  },
  action: {
    summary: "Use the open browser through the agent-browser CLI",
    usage: "terminal-browser action [selectors] -- <command>",
    body: `
An agent-browser compatible CLI for the browser you already have open.
Everything after -- is an agent-browser command. With no selectors it targets
the browser in this terminal tab and that browser's active tab.

Selectors:
  --browser <id>      A browser id from terminal-browser ls
  --tab <id>          A tab id from terminal-browser ls
  --target <id>       A CDP target id
  --follow            Bring the tab to the front before running the command
  --tab-key <key>     With open or tab new: reuse the tab opened with this key

Examples:
  terminal-browser action -- snapshot
  terminal-browser action -- click @e14
  terminal-browser action -- eval "document.title"
  terminal-browser action --browser 90107-1 --tab 2 -- fill @e3 "hello"
  terminal-browser action --tab-key preview -- open localhost:3000
  terminal-browser action done
`,
  },
};

function block(text: string): string {
  return `${text.trim()}\n`;
}

export function rootHelp(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
  const lines = Object.entries(COMMANDS).map(
    ([name, help]) => `  ${name.padEnd(width)}  ${help.summary}`,
  );
  return block(`
Usage: terminal-browser [url] [options]
       terminal-browser <command> [args]

${lines.join("\n")}

terminal-browser <command> --help for one command's options
terminal-browser --version prints the installed version
`);
}

export function commandHelp(name: string): string | null {
  const help = COMMANDS[name];
  if (!help) return null;
  return block(`Usage: ${help.usage}\n${help.body}`);
}

export function helpTopics(): string[] {
  return Object.keys(COMMANDS);
}
