(() => {
  const { h } = mock;
  const root = document.documentElement;
  const tb = (window.tb = { m: null, theme: null });
  const ICONS = window.TB_ICONS;

  const rgb = (text) => {
    const nums = /^rgba?\(([^)]+)\)/.exec(text)?.[1].split(/[\s,/]+/).map(Number);
    if (nums) return nums.slice(0, 3);
    const hex = text.trim().slice(1);
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  };
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

  function measure() {
    const live = getComputedStyle(root), query = new URLSearchParams(location.search);
    const color = (name, fallback) => rgb(query.get(name) || live.getPropertyValue(`--${name === "fg" ? "foreground" : "background"}`).trim() || fallback);
    const d = 1 / (window.devicePixelRatio || 1), snap = (value) => Math.round(value / d) * d;
    const rem = query.has("rem") ? Number(query.get("rem")) * d : parseFloat(live.getPropertyValue("--font-size")) || 12.88;
    const fg = color("fg", "#e4e4e7"), bg = color("bg", "#0c0c0d"), light = bg[0] + bg[1] + bg[2] > 382;
    const hues = light ? { accent: "#2563eb", red: "#d1242f", green: "#1a7f37" } : { accent: "#7fb4ff", red: "#ff6b80", green: "#4eba65" };
    const solid = { bg, fg, muted: mix(fg, bg, 0.35), disabled: mix(fg, bg, 0.7), ...Object.fromEntries(Object.entries(hues).map(([name, hue]) => [name, rgb(hue)])) };
    const lifts = { field: 0.06, "field-border": 0.16, frame: 0.25, hover: 0.12, "hover-strong": 0.26, hairline: 0.12 };
    for (const [name, value] of Object.entries(solid)) root.style.setProperty(`--tb-${name}`, `rgb(${value.join(" ")})`);
    for (const [name, alpha] of Object.entries(lifts)) root.style.setProperty(`--tb-${name}`, `rgb(${fg.join(" ")} / ${alpha})`);
    root.style.setProperty("--tb-ink", fg.join(" "));
    root.style.setProperty("--tb-selection", `rgb(${solid.accent.join(" ")} / .35)`);
    const sizes = { d, rem, stroke: 1, frame: 1, row: snap(rem * 2.1), "page-left": snap(rem * 0.2), "page-right": snap(rem * 0.45), "page-bottom": snap(rem * 0.2), ctl: snap(rem * 1.3), sw: snap(rem * 1.2) };
    for (const [name, value] of Object.entries(sizes)) root.style.setProperty(`--${name}`, `${value}px`);
    Object.assign(tb, { theme: solid, m: { d, rem, snap, row: sizes.row } });
  }

  const t = (value, size, cls = "", props = {}) => {
    const px = tb.m.rem * size, up = Math.round(px * 1.02), down = Math.round(px * 0.3);
    const wraps = /\bwrap\b/.test(cls), line = wraps ? px * 1.32 : up + down;
    const style = `position:relative;top:${px * 1.02 - up}px;margin-bottom:${px * 1.32 - line}px;font-size:${px}px;line-height:${line}px;letter-spacing:${tb.m.snap(px * 0.6) - px * 0.6}px`;
    return h(`<span>tb-t ${cls}`, { ...props, style }, value);
  };
  const field = (size, props = {}) => {
    const px = tb.m.rem * size;
    return h("<input>", { spellcheck: false, ...props, style: `font-size:${px}px;height:${px * 1.32}px;letter-spacing:${tb.m.snap(px * 0.6) - px * 0.6}px` });
  };
  const icon = (name, size, weight = 2.2) => {
    // fixme: placeholder copy
    if (!ICONS[name]) throw new Error(`no icon called ${name}`);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), px = tb.m.rem * size;
    for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: px, height: px, "stroke-width": weight })) svg.setAttribute(key, value);
    svg.innerHTML = `<path d="${ICONS[name]}"/>`;
    return svg;
  };
  const image = (src, size) => h("<img>", { src, style: `width:${tb.m.rem * size}px;height:${tb.m.rem * size}px` });
  const button = (name, { size = 1.1, off, on, onclick } = {}) => h(`tb-button ${off ? "off" : ""} ${on ? "on" : ""}`, { onclick: off ? null : onclick ?? null }, icon(name, size));
  const stop = (run) => (event) => (event.stopPropagation(), run?.(event));

  const EMPTY = "Search or enter address";
  const split = (url) => {
    if (!url) return [EMPTY, ""];
    const shown = url.replace(/^https?:\/\//, "").replace(/\/$/, ""), slash = /^https?:/i.test(url) ? shown.indexOf("/") : -1;
    return slash < 0 ? [shown, ""] : [shown.slice(0, slash), shown.slice(slash)];
  };

  function tab(each, { many, width, line, on }) {
    const [host, rest] = split(each.url);
    const closing = icon("close", 0.8);
    closing.classList.add("x");
    const lead = h("tb-lead close", { onclick: stop(() => on.close?.(each)) }, each.agent && !each.active ? h("tb-slot", h("tb-dot pulse")) : each.favicon ? h("<img>", { src: each.favicon }) : null, closing);
    return h(`tb-tab ${many ? "many" : "one"} ${each.active || !many ? "active" : ""} ${each.agent ? "agent" : ""} ${line ? "line" : ""}`, { style: `width:${width}px`, onclick: () => (many ? on.tab?.(each) : on.address?.()), oncontextmenu: (event) => (event.preventDefault(), on.tabmenu?.(each, event)) },
      lead, t(many ? each.title ?? host + rest : host, 0.82, "cut"), !many && rest ? t(rest, 0.82, "cut rest") : null,
      each.capturing ? h("tb-slot", h("tb-dot", { style: "background:var(--tb-red)" })) : null,
      each.muted || each.audible ? h("tb-slot tb-step", { onclick: stop(() => on.mute?.(each)), style: "width:calc(var(--rem) * .85);height:calc(var(--rem) * .85)" }, icon(each.muted ? "volumeOff" : "volume", 0.8)) : null);
  }

  function strip(tabs, room, on) {
    const { rem, d } = tb.m, many = tabs.length > 1, avail = room - rem * 1.75;
    const [host, rest] = split(tabs[0]?.url);
    const lone = Math.max(rem * 4, Math.min(avail, rem * (1.4 + 0.85 + 0.35 + (host.length + rest.length + 1) * 0.492)));
    const width = many ? Math.floor(avail / d / tabs.length) * d - rem * 0.25 : lone;
    const plain = (each) => each && !each.active;
    return h("tb-strip", h(`hold ${many ? "" : "one"}`, tabs.map((each, i) => tab(each, { many, width, on, line: many && i > 0 && plain(each) && plain(tabs[i - 1]) }))), button("plus", { size: 1, onclick: () => on.newtab?.() }));
  }

  function browser(target, { tabs = [{ active: true }], page, loading = null, back, forward, grab, glow, toolbar = true, extra = [], on = {} } = {}, ...over) {
    const { row, rem } = tb.m, many = tabs.length > 1, active = tabs.find((each) => each.active) ?? tabs[0];
    target.style.setProperty("--toolbar", `${toolbar ? row * (many ? 2 : 1) : tb.m.snap(rem * 0.2)}px`);
    const total = target.clientWidth, [host, rest] = split(active.url);
    const fixed = rem * (0.8 + 1.5 * 5 + 0.25 * 5) + extra.length * rem * 1.75;
    const middle = many ? h("tb-address", h("", { onclick: () => on.address?.() }, t(host, 0.82, `cut ${active.url ? "" : "muted"}`), rest ? t(rest, 0.82, "cut muted rest") : null)) : strip([{ ...active, active: true }], total - fixed, on);
    const bar = h("tb-bar", { style: `top:${many ? row : 0}px` }, button("back", { off: !back, onclick: on.back }), button("forward", { off: !forward, onclick: on.forward }), button(loading === null ? "reload" : "close", { onclick: on.reload }), middle, extra, button("select", { size: 0.95, on: grab, onclick: on.grab }), button("more", { onclick: on.more }));
    const left = tb.m.snap(rem * 0.2) - 1, right = tb.m.snap(rem * 0.45) - 1;
    const content = typeof page === "string" ? h("<iframe>", { srcdoc: page }) : page ?? null;
    target.replaceChildren(...[
      toolbar && many && h("tb-tabs", strip(tabs, total - left - right, on)), toolbar && bar,
      h(`tb-page ${active.agent ? "agent" : ""} ${active.agent && glow !== false ? "glow" : ""}`, content),
      loading !== null && h("tb-progress", { style: `width:calc((100% - var(--page-left) - var(--page-right)) * ${loading})` }), ...over.flat(),
    ].filter(Boolean));
    target.querySelector("[autofocus]")?.focus({ preventScroll: true });
    return target;
  }

  const away = (onclose) => h("tb-away", { onclick: () => onclose?.() });

  function openSub(node, pad) {
    node.classList.add("open");
    const sub = node.lastElementChild, space = mock.root.getBoundingClientRect(), at = node.getBoundingClientRect();
    const fits = at.right + sub.offsetWidth <= space.right - 4 * tb.m.d;
    sub.style.left = fits ? "100%" : "auto";
    sub.style.right = fits ? "auto" : `calc(100% - ${pad * 2}px)`;
    sub.style.top = `${Math.min(-pad, space.bottom - 4 * tb.m.d - at.top - sub.offsetHeight)}px`;
  }
  function menuCard(items, { zoom, onpick, onzoom, min }) {
    const { rem, d, snap } = tb.m, pad = snap(rem * 0.25), checks = items.some((each) => each.checked !== undefined), icons = items.some((each) => each.icon);
    const wide = items.reduce((most, each) => (each === "-" ? most : Math.max(most, rem * 1.8 + pad * 2 + (checks ? rem * 1.25 : 0) + each.label.length * rem * 0.492 + (icons ? snap(rem) + rem * 0.55 : 0) + (each.shortcut ? rem + each.shortcut.length * rem * 0.432 : 0) + (each.children ? rem * 1.6 : 0))), rem * min);
    const width = snap(Math.max(wide, zoom ? rem * 16.5 + zoom.shortcut.length * rem * 0.432 : 0));
    const rows = items.map((each) => {
      if (each === "-") return h("tb-line");
      const node = h(`tb-item ${each.off ? "off" : ""} ${each.children ? "sub" : ""}`, checks && h("check", each.checked && icon("tick", 0.85)), icons && h("tb-gap", { style: "width:var(--rem);height:var(--rem)" }, each.icon && icon(each.icon, 1)), t(each.label, 0.82, "grow"), each.shortcut && t(each.shortcut, 0.72, "muted"), each.children && h("muted", icon("chevronRight", 0.8)));
      if (each.children) {
        const sub = menuCard(each.children, { onpick, min: 8 });
        sub.style.top = `${-pad}px`;
        node.append(sub);
      }
      node.onmouseenter = () => {
        for (const other of node.parentElement.children) other.classList.remove("open");
        if (each.children) openSub(node, pad);
      };
      node.onclick = stop(() => (each.children ? openSub(node, pad) : each.off || onpick?.(each)));
      return node;
    });
    const step = (name, by) => h("tb-step", { onclick: stop(() => onzoom?.(by)) }, icon(name, 0.8));
    const foot = zoom ? [h("tb-line"), h("tb-item", { style: "background:none;padding-right:calc(var(--rem) * .4)" }, t("Zoom", 0.82), t(zoom.shortcut, 0.72, "grow muted"), step("reset", 0), h("tb-zoom", step("minus", -1), h("tb-line"), h("", { style: "width:calc(var(--rem) * 3);display:grid;place-items:center" }, t(`${zoom.percent}%`, 0.75)), h("tb-line"), step("plus", 1)))] : [];
    return h("tb-menu", { style: `width:${width}px;padding-bottom:${pad + 2 * d}px` }, rows, foot);
  }
  function menu(items, { x, y, zoom, onpick, onzoom, onclose } = {}) {
    const card = menuCard(items, { zoom, onpick, onzoom, min: zoom ? 16.5 : 10 });
    if (x === undefined) card.style.cssText += ";right:calc(4 * var(--d));top:var(--toolbar)";
    else {
      const { rem, d, snap } = tb.m, space = mock.root.getBoundingClientRect(), lines = items.filter((each) => each === "-").length;
      const width = parseFloat(card.style.width), height = snap(rem * 0.25) * 2 + 2 * d + (items.length - lines) * snap(rem * 1.7) + lines * (snap(rem * 0.25) * 2 + d);
      const keep = (at, size, most) => Math.max(2 * d, Math.min(at, most - size - 4 * d));
      card.style.cssText += `;left:${keep(x - space.left, width, space.width)}px;top:${keep(y - space.top, height, space.height)}px`;
    }
    return [away(onclose), card];
  }

  function chooser({ input, list, draw, onpick, onclose, pickable = 0 }) {
    let at = pickable;
    const show = () => {
      list.replaceChildren(...draw(at));
      list.children[at]?.scrollIntoView({ block: "nearest" });
    };
    input.addEventListener("input", () => ((at = pickable), show()));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") return onclose?.();
      if (event.key === "Enter") return onpick(at);
      const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (!by) return;
      event.preventDefault();
      at = Math.max(pickable, Math.min(list.children.length - 1, at + by));
      show();
    });
    show();
  }
  const cap = (width) => `width:min(calc(var(--rem) * ${width}), calc(100% - var(--rem) * 4))`;

  function palette({ items, query = "", onpick, onclose }) {
    const input = field(1, { value: query, autofocus: true }), list = h("tb-list", { style: "max-height:calc(var(--rem) * 16)" });
    const found = () => items.filter(([label]) => label.toLowerCase().includes(input.value.toLowerCase()));
    const pick = (i) => found()[i] && onpick?.(found()[i]);
    const draw = (at) => {
      const rows = found().map(([label, shortcut = ""], i) => h(`tb-option fg ${i === at ? "on" : ""}`, { onclick: () => pick(i), style: "flex:none;height:calc(var(--rem) * 2);gap:calc(var(--rem) * .55);padding:0 calc(var(--rem) * .85)" }, t(label, 0.95, "grow fg"), t(shortcut, 0.82, "muted")));
      return rows.length ? rows : [h("", { style: "padding:calc(var(--rem) * .35) calc(var(--rem) * .85)" }, t("No matching actions", 0.92, "muted"))];
    };
    chooser({ input, list, draw, onpick: pick, onclose });
    return [away(onclose), h("tb-card", { style: cap(26) }, h("tb-query under", { style: "height:calc(var(--rem) * 2.4);padding:0 calc(var(--rem) * .85)" }, input), list)];
  }

  function newTab({ results = [], query = "", empty, onpick, onsubmit, onclose, onquery }) {
    const input = field(1.35, { value: query, autofocus: true }), list = h("tb-list", { style: "max-height:calc(var(--rem) * 15.6)" });
    const draw = (at) => results.map((each, i) => h(`tb-option ${i === at ? "on" : ""}`, { onclick: () => onpick?.(each), style: "flex:none;height:calc(var(--rem) * 2.6);gap:calc(var(--rem) * 1.175 - var(--stroke));padding:0 calc(var(--rem) * 1.175)" }, each.favicon ? image(each.favicon, 1.05) : each.icon ? icon(each.icon, 1.05, 1.8) : null, t(each.text, 1.2, "grow cut")));
    chooser({ input, list, draw, pickable: -1, onpick: (at) => (at < 0 ? onsubmit?.(input.value) : onpick?.(results[at])), onclose });
    if (onquery) input.addEventListener("input", () => onquery(input.value));
    const glass = icon("search", 1.05 * 1.4);
    glass.style.margin = "calc(var(--rem) * -.21)";
    return [away(onclose), h("tb-card", { style: `${cap(38)};--line:var(--stroke)` }, h(`tb-query ${results.length || empty ? "under" : ""}`, { style: "height:calc(var(--rem) * 3.4);gap:calc(var(--rem) * 1.175 - var(--stroke));padding:0 calc(var(--rem) * 1.175)" }, h("muted", glass), input), empty ? h("", { style: "height:calc(var(--rem) * 2.6);display:flex;align-items:center;padding:0 calc(var(--rem) * 1.175)" }, t(empty, 1.1, "disabled")) : list)];
  }

  function find({ query = "", count = "", onquery, onnext, onclose } = {}) {
    const input = field(0.9, { value: query, autofocus: true });
    input.oninput = () => onquery?.(input.value);
    input.onkeydown = (event) => (event.key === "Escape" ? onclose?.() : event.key === "Enter" && onnext?.(!event.shiftKey));
    const counter = t(count, 0.8, "muted");
    const node = h("tb-find", input, counter, button("back", { size: 0.95, onclick: () => onnext?.(false) }), button("forward", { size: 0.95, onclick: () => onnext?.(true) }), button("close", { size: 0.95, onclick: onclose }));
    node.setCount = (text) => (counter.textContent = text);
    return node;
  }

  const pill = (label, onclick, main) => h(`tb-pill ${main ? "main" : ""}`, { onclick }, t(label, 0.95));
  function dialog({ title, body, input, accept = "OK", cancel = "Cancel", onanswer }) {
    const box = input === undefined ? null : field(0.95, { value: input, autofocus: true });
    if (box) box.onkeydown = (event) => (event.key === "Enter" ? onanswer?.(true, box.value) : event.key === "Escape" && onanswer?.(false));
    return [away(), h("tb-card", { style: "width:min(calc(var(--rem) * 28), calc(100% - var(--rem) * 2))" }, h("tb-body", t(title, 1.15), body && t(body, 0.95, "wrap"), box && h("tb-field", { style: "height:calc(var(--rem) * 2.1);padding:0 calc(var(--rem) * .6);border-radius:calc(var(--rem) * .35)" }, box), h("tb-actions", cancel && pill(cancel, () => onanswer?.(false)), pill(accept, () => onanswer?.(true, box?.value), true))))];
  }
  function permission({ host, items, onpick }) {
    return h("tb-prompt", { style: "width:min(calc(var(--rem) * 24), calc(100% - var(--rem) * 2))" }, h("tb-body", h("tb-row", { style: "gap:calc(var(--rem) * .5)" }, t(host ? `${host} wants to` : "This page wants to", 1.15, "grow"), h("fg", { onclick: () => onpick?.("dismiss") }, button("close", { size: 1 }))), h("", { style: "display:flex;flex-direction:column;gap:calc(var(--rem) * .6)" }, items.map((each) => h("", { style: "display:flex;gap:calc(var(--rem) * .6)" }, icon(each.icon, 1.1), t(each.label, 0.95, "grow wrap")))), h("tb-actions", pill("Block", () => onpick?.("block")), pill("Allow", () => onpick?.("allow"), true))));
  }
  const toast = ({ text, detail, action, alert, failed, sticky, onclose }) => h(`tb-note toast ${alert ? "alert" : ""} ${failed ? "failed" : ""}`, h("tb-row", { style: "align-items:flex-start;gap:calc(var(--rem) * .5)" }, t(text, 0.9, "wrap"), sticky && button("close", { size: 0.9, onclick: onclose })), detail?.split("\n").map((line) => t(line, 0.9, "wrap muted")), action && h("act", { onclick: action[1] }, t(action[0], 0.9)));
  const download = ({ name, status }) => h("tb-note low", h("muted", icon("download", 0.95)), t(name, 0.9), t(status, 0.8, "muted"));

  function toggle(on, onchange) {
    const node = h(`tb-toggle ${on ? "on" : ""}`, h("<i>"));
    node.onclick = () => onchange?.(node.classList.toggle("on"));
    return node;
  }
  function select(choices, value, width, onchange) {
    const node = h("tb-select", { style: `width:${width}px` });
    const face = (each) => [each.logo && image(each.logo, 1.15), t(each.name, 0.88, "grow cut")];
    const draw = (open) => {
      node.classList.toggle("open", open);
      node.replaceChildren(...[...face(choices.find((each) => each.value === value) ?? choices[0]), h("muted", icon("down", 0.75)), open && h("tb-drop", choices.map((each) => h(each.value === value ? "on" : "", { onclick: stop(() => ((value = each.value), draw(false), onchange?.(value))) }, face(each), each.value === value && icon("check", 0.75))))].filter(Boolean));
    };
    node.onclick = () => draw(!node.classList.contains("open"));
    addEventListener("pointerdown", (event) => node.isConnected && !node.contains(event.target) && node.classList.contains("open") && draw(false));
    draw(false);
    return node;
  }

  const SECTIONS = [["General", "settings"], ["Browser UI", "monitor"], ["Shortcuts", "keyboard"], ["Advanced", "sliders"]];
  function settings(target, { section = "General", sections = SECTIONS, rows = {}, onsection, onclose }) {
    const { rem, snap, row } = tb.m, bar = row * (target.querySelector(".tb-tabs") || target.dataset.tabs === "many" ? 2 : 1);
    const width = snap(Math.min(target.clientWidth - rem * 2, Math.max(target.clientWidth * 0.75, rem * 56))), room = target.clientHeight - bar;
    const height = snap(Math.min(room - rem * 1.5, Math.max(room * 0.75, rem * 30))), compact = width < rem * 46;
    const pane = width - rem * (compact ? 3.4 : 15) - tb.m.d - rem * 3.5, stacked = pane < rem * 30, wide = snap(stacked ? pane : Math.min(pane * 0.5, rem * 19.5));
    const line = (each, i, all) => {
      const control = each.choices ? select(each.choices, each.value, wide, each.onchange) : each.node ?? null;
      const flat = each.on !== undefined || each.choices || each.node;
      return h(`tb-setting ${i < all.length - 1 || each.line ? "line" : ""}`, h("tb-row", t(each.label, 1, "grow wrap"), flat && h("tb-gap", each.modified && button("reload", { size: 1, onclick: each.onreset })), each.on !== undefined && toggle(each.on, each.onchange), !stacked && control, each.text && t(each.text, 0.9, "muted")), stacked && control, each.hint && t(each.hint, 0.85, "wrap muted"));
    };
    return [away(onclose), h(`tb-card tb-settings ${compact ? "compact" : ""}`, { style: `left:${snap((target.clientWidth - width) / 2)}px;top:${snap(bar + (room - height) / 2)}px;width:${width}px;height:${height}px` },
      h("tb-side", h("list", sections.map(([name, mark]) => h(`tb-section ${name === section ? "on" : ""}`, { onclick: () => onsection?.(name) }, icon(mark, 1), t(name, 0.95)))), h("foot", h("", t("Configure with agent", 0.9, "grow"), icon("copy", 0.95)))),
      h("tb-pane", h("head", t(section, 1.2, "grow"), button("close", { size: 1, onclick: onclose })), h("tb-lines", (Array.isArray(rows) ? rows : rows[section] ?? []).map(line))))];
  }

  function screen(target, { rows = 34 } = {}) {
    const node = typeof target === "string" ? document.querySelector(target) : target;
    node.classList.add("tb");
    node.style.height = `${tb.m.snap(tb.m.rem * 1.32) * rows}px`;
    return (mock.root = node);
  }

  mock.rects = (target) => {
    const base = (target ?? mock.root).getBoundingClientRect(), { d } = tb.m;
    return [...(target ?? mock.root).querySelectorAll(".tb-t")].flatMap((node) => {
      if (!node.textContent.trim() || !node.checkVisibility()) return [];
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getClientRects()[0], px = parseFloat(getComputedStyle(node).fontSize);
      return box ? [{ text: node.textContent, x: (box.left - base.left) / d, y: (box.top + Math.round(px * 1.02) - px * 1.02 - base.top) / d, w: box.width / d, h: (px * 1.32) / d }] : [];
    });
  };

  measure();
  new MutationObserver(measure).observe(document.head, { childList: true, subtree: true, characterData: true });
  let shown = root.clientWidth;
  addEventListener("resize", () => {
    measure();
    if (root.clientWidth !== shown && mock.cases.length) mock.go(document.querySelector(".mock-tools select").value);
    shown = root.clientWidth;
  });
  Object.assign(tb, { h, t, field, icon, image, button, screen, browser, menu, palette, newTab, find, dialog, permission, toast, download, settings, toggle, select, pill, away, ICONS });
})();
