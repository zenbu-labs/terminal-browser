import { Fragment, memo, useContext, useEffect, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";

import { Box, Image, MarkedText, Text, type NodeHandle } from "./components";
import {
  HIGHLIGHT_CAPTURES,
  highlight,
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownRow,
  type MarkdownCell,
  type MarkdownSpan,
} from "./native";
import type { Color, FontFamily } from "./styles";
import type { ClickEvent, ContextMenuEvent, DragEvent, MouseMoveEvent, TextSpan } from "./reconciler-config";
import { propagatingEvent } from "./events";
import type { ShaderUse } from "./shader";
import { useRect } from "../layout";
import { RootContext } from "../registry";
import { columnNeed, planColumns, tableChrome, type ColumnNeed } from "./table-columns";

export interface MarkdownTheme {
  fg: Color;
  muted: Color;
  link: Color;
  inlineCode: Color;
  codeBg: Color;
  separator: Color;
  separatorWidth?: number;
  syntax: Record<string, Color | undefined>;
}

// fixme: placeholder copy
/** Sizes and spacing of a Markdown render, each a multiple of `rem`. */
export interface MarkdownLayout {
  /** Space between blocks, and between blocks inside a quote. */
  blockGap: number;
  // fixme: placeholder copy
  /** Space between two items of a list. */
  listGap: number;
  /** Space between a quote's bars and its text. */
  quoteGap: number;
  quoteBarWidth: number;
  /** Indent added per level of list nesting. */
  listIndent: number;
  /** Width of the column that holds a list item's marker. */
  markerWidth: number;
  codePaddingX: number;
  codePaddingY: number;
  codeRadius: number;
  cellPaddingX: number;
  cellPaddingY: number;
  imageMaxHeight: number;
  imageRadius: number;
  /** Font size of headings by level, starting at level 1. */
  headingScale: readonly number[];
}

export const MARKDOWN_LAYOUT: MarkdownLayout = {
  blockGap: 0.55,
  listGap: 0.55,
  quoteGap: 0.6,
  quoteBarWidth: 0.18,
  listIndent: 1.3,
  markerWidth: 1.4,
  codePaddingX: 0.75,
  codePaddingY: 0.5,
  codeRadius: 0.35,
  cellPaddingX: 0.6,
  cellPaddingY: 0.35,
  imageMaxHeight: 20,
  imageRadius: 0.4,
  headingScale: [1.7, 1.4, 1.2, 1.05, 1, 1],
};

export interface MarkdownLabels {
  copy: string;
  copied: string;
}

export interface MarkdownProps {
  text: string;
  theme: MarkdownTheme;
  rem: number;
  streaming?: boolean;
  /** The family code blocks draw in. */
  codeFamily?: FontFamily;
  onLinkContextMenu?: (href: string, event: ContextMenuEvent) => void;
  onLinkClick?: (href: string) => void;
  // fixme: placeholder copy
  /** Called with every phase of a drag that starts on a link, once the pointer moves past a small threshold. A press that never moves is a click. */
  onLinkDrag?: (href: string, event: DragEvent) => void;
  linkMark?: (href: string) => ReactNode | null;
  underlineMarkedLink?: (href: string) => boolean;
  linkUnderline?: "always" | "hover";
  onCopyCode?: (code: string) => void;
  onImageClick?: (src: string) => void;
  renderImage?: (src: string, alt: string) => ReactNode | null;
  highlight?: { start: number; end: number } | null;
  highlightBg?: Color;
  /** Starts the key of every text node this renders, so selection parts name this instance. Defaults to an id unique to it. */
  id?: string;
  /** Span shaders on ranges of the rendered text, in the same keys and byte ranges selection parts report. */
  shaders?: MarkdownShader[];
  // fixme: placeholder copy
  /** Overrides any of the sizes in `MARKDOWN_LAYOUT`. */
  layout?: Partial<MarkdownLayout>;
  // fixme: placeholder copy
  /** The marker drawn before a list item. Defaults to "•", "1." for ordered items and "☑"/"□" for tasks. */
  marker?: (block: MarkdownBlock) => string;
  // fixme: placeholder copy
  /** Text of the copy button on code blocks. */
  labels?: MarkdownLabels;
  // fixme: placeholder copy
  /** Draws a block in place of the default. Return `undefined` to keep the default, or call `draw()` to wrap it. List markers, indents and the search highlight still surround what it returns. */
  renderBlock?: (block: MarkdownBlock, index: number, draw: () => ReactNode) => ReactNode | undefined;
}

/** A span shader on bytes `start`..`end` of the text node `key`, as a selection part names them. */
export interface MarkdownShader {
  key: string;
  start: number;
  end: number;
  shader: ShaderUse;
}

// fixme: placeholder copy
const CODE_COPY: MarkdownLabels = { copy: "copy", copied: "copied" };
const COPIED_MS = 1200;
const DRAG_SLOP_REM = 0.5;

type Anchors = MutableRefObject<Map<string, NodeHandle>>;

interface Nav {
  anchors: Anchors;
  contextEnabled: boolean;
  context: React.RefObject<MarkdownProps["onLinkContextMenu"]>;
  follow: (href: string) => void;
  dragEnabled: boolean;
  drag: (spans: MarkdownSpan[], event: DragEvent) => void;
  linkMark: (href: string) => ReactNode | null;
  underlineMarked: (href: string) => boolean;
  hoverUnderline: boolean;
  copy: (code: string) => void;
  imageClick: MutableRefObject<((src: string) => void) | undefined>;
  renderImage: (src: string, alt: string) => ReactNode | null;
  renderBlock?: MarkdownProps["renderBlock"];
}

export function Markdown({
  text,
  theme,
  rem,
  streaming,
  codeFamily,
  onLinkClick,
  onLinkContextMenu,
  onLinkDrag,
  linkMark,
  underlineMarkedLink,
  linkUnderline = "always",
  onCopyCode,
  onImageClick,
  renderImage,
  highlight,
  highlightBg,
  id,
  shaders,
  layout: layoutOverrides,
  marker = defaultMarker,
  labels = CODE_COPY,
  renderBlock,
}: MarkdownProps) {
  const overrides = definedLayout(layoutOverrides);
  const layout = useMemo(() => ({ ...MARKDOWN_LAYOUT, ...overrides }), [JSON.stringify(overrides)]);
  const ownId = useId();
  const prefix = id ?? ownId;
  const blocks = useMemo(() => parseMarkdown(text, streaming), [text, streaming]);
  const groups = useMemo(() => groupQuotes(blocks), [blocks]);
  const slugs = useMemo(() => headingSlugs(blocks), [blocks]);
  const anchors = useRef(new Map<string, NodeHandle>());
  const context = useRef(onLinkContextMenu);
  context.current = onLinkContextMenu;
  const external = useRef(onLinkClick);
  external.current = onLinkClick;
  const copyCode = useRef(onCopyCode);
  copyCode.current = onCopyCode;
  const imageClick = useRef(onImageClick);
  imageClick.current = onImageClick;
  const mark = useRef(linkMark);
  mark.current = linkMark;
  const underlineMarked = useRef(underlineMarkedLink);
  underlineMarked.current = underlineMarkedLink;
  const linkDrag = useRef(onLinkDrag);
  linkDrag.current = onLinkDrag;
  const slop = useRef(rem * DRAG_SLOP_REM);
  slop.current = rem * DRAG_SLOP_REM;
  const contextEnabled = Boolean(onLinkContextMenu);
  const dragEnabled = Boolean(onLinkDrag);
  const nav = useMemo<Nav>(() => {
    let held: { href: string; x: number; y: number; moved: boolean } | null = null;
    const follow = (href: string) => {
      if (href.startsWith("#")) {
        anchors.current.get(href.slice(1))?.scrollIntoView(true); // bad api
      } else {
        external.current?.(href);
      }
    };
    const drag = (spans: MarkdownSpan[], event: DragEvent) => {
      if (event.phase === "start") {
        const at = event.offset;
        const hit = at == null ? undefined : spans.find((s) => s.link && s.start <= at && at < s.end);
        held = hit?.link ? { href: hit.link, x: event.x, y: event.y, moved: false } : null;
        if (held) event.stopPropagation();
        return;
      }
      if (!held) return;
      event.stopPropagation();
      const press = held;
      if (!press.moved && Math.hypot(event.x - press.x, event.y - press.y) >= slop.current) {
        press.moved = true;
        linkDrag.current?.(press.href, propagatingEvent({ phase: "start" as const, x: press.x, y: press.y, mods: event.mods }));
      }
      if (event.phase === "end") held = null;
      if (press.moved) linkDrag.current?.(press.href, event);
      else if (event.phase === "end") follow(press.href);
    };
    return {
      contextEnabled,
      dragEnabled,
      drag,
      anchors,
      context,
      follow,
      linkMark: (href) => mark.current?.(href) ?? null,
      underlineMarked: (href) => underlineMarked.current?.(href) ?? false,
      hoverUnderline: linkUnderline === "hover",
      copy: (code) => copyCode.current?.(code),
      imageClick,
      renderImage: (src, alt) => renderImage?.(src, alt) ?? null,
      renderBlock,
    };
  }, [contextEnabled, dragEnabled, renderImage, renderBlock, linkUnderline]);
  const highlighted = (block: MarkdownBlock) =>
    highlight != null && block.sourceEnd > highlight.start && block.sourceStart < highlight.end;
  const firstHighlighted = useRef<NodeHandle | null>(null);
  useEffect(() => {
    if (highlight != null) firstHighlighted.current?.scrollIntoView(true);
  }, [highlight?.start, highlight?.end, text]);
  let highlightSeen = false;
  const blockProps = (block: MarkdownBlock, index: number) => {
    const hit = highlighted(block);
    const first = hit && !highlightSeen;
    if (hit) highlightSeen = true;
    const key = textKey(prefix, index);
    return {
      block,
      index,
      layout,
      marker,
      labels,
      textKey: key,
      shaders: shaders?.filter((s) => s.key === key || s.key.startsWith(`${key}:`)),
      slug: slugs.get(index),
      nav,
      theme,
      rem,
      codeFamily,
      copyable: onCopyCode != null,
      highlightBg: hit ? highlightBg ?? theme.codeBg : undefined,
      highlightRef: first ? firstHighlighted : undefined,
    };
  };
  const gapBefore = (prev: MarkdownBlock | undefined, block: MarkdownBlock) =>
    rem * (prev?.listDepth != null && block.listDepth != null && block.itemStart ? layout.listGap : layout.blockGap);
  const spaced = (items: { block: MarkdownBlock; prev?: MarkdownBlock; node: ReactNode }[]) =>
    items.map(({ block, prev, node }, i) => (
      <Fragment key={i}>
        {i > 0 && <Box style={{ height: gapBefore(prev, block), flexShrink: 0 }} />}
        {node}
      </Fragment>
    ));
  return (
    <Box style={{ flexDirection: "column" }}>
      {spaced(
        groups.map((group, i) => ({
          block: group.blocks[0].block,
          prev: groups[i - 1]?.blocks[groups[i - 1].blocks.length - 1].block,
          node:
            group.quote > 0 ? (
              <Box style={{ gap: rem * layout.quoteGap }}>
                {Array.from({ length: group.quote }, (_, bar) => (
                  <Box
                    key={bar}
                    style={{ width: Math.max(2, rem * layout.quoteBarWidth), background: theme.separator }}
                  />
                ))}
                <Box style={{ flexDirection: "column", flexShrink: 1 }}>
                  {spaced(
                    group.blocks.map(({ block, index }, j) => ({
                      block,
                      prev: group.blocks[j - 1]?.block,
                      node: <Block {...blockProps(block, index)} />,
                    }))
                  )}
                </Box>
              </Box>
            ) : (
              <Block {...blockProps(group.blocks[0].block, group.blocks[0].index)} />
            ),
        }))
      )}
    </Box>
  );
}

interface QuoteGroup {
  quote: number;
  blocks: { block: MarkdownBlock; index: number }[];
}

function groupQuotes(blocks: MarkdownBlock[]): QuoteGroup[] {
  const groups: QuoteGroup[] = [];
  blocks.forEach((block, index) => {
    const last = groups[groups.length - 1];
    if (block.quote > 0 && last?.quote === block.quote) {
      last.blocks.push({ block, index });
    } else {
      groups.push({ quote: block.quote, blocks: [{ block, index }] });
    }
  });
  return groups;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

function headingSlugs(blocks: MarkdownBlock[]): Map<number, string> {
  const used = new Map<string, number>();
  const out = new Map<number, string>();
  blocks.forEach((block, index) => {
    if (block.kind !== "heading") return;
    const base = slugify(block.text);
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    out.set(index, n === 0 ? base : `${base}-${n}`);
  });
  return out;
}

interface BlockProps {
  block: MarkdownBlock;
  index: number;
  layout: MarkdownLayout;
  marker: (block: MarkdownBlock) => string;
  labels: MarkdownLabels;
  textKey: string;
  shaders?: MarkdownShader[];
  theme: MarkdownTheme;
  rem: number;
  codeFamily?: FontFamily;
  copyable?: boolean;
  slug?: string;
  nav?: Nav;
  highlightBg?: Color;
  highlightRef?: MutableRefObject<NodeHandle | null>;
}

const Block = memo(
  function Block(props: BlockProps) {
    const { block, index, layout, marker, theme, rem, nav, highlightBg, highlightRef } = props;
    const draw = () => <BlockBody {...props} />;
    const custom = nav?.renderBlock?.(block, index, draw);
    let body =
      custom === undefined ? draw() : typeof custom === "string" || typeof custom === "number" ? <Text id={props.textKey} style={{ color: theme.fg }}>{custom}</Text> : custom;
    if (highlightBg != null) {
      body = (
        <Box
          ref={(handle) => {
            if (highlightRef) highlightRef.current = handle;
          }}
          style={{
            background: highlightBg,
            cornerRadius: rem * 0.25,
            margin: { left: -rem * 0.35, right: -rem * 0.35 },
            padding: { left: rem * 0.35, right: rem * 0.35, top: rem * 0.15, bottom: rem * 0.15 },
          }}
        >
          <Box style={{ flexDirection: "column", flexGrow: 1 }}>{body}</Box>
        </Box>
      );
    }
    if (block.listDepth == null) return body;
    const indent = block.listDepth * rem * layout.listIndent;
    return (
      <Box style={{ margin: { left: indent } }}>
        <Box style={{ minWidth: rem * layout.markerWidth, flexShrink: 0 }}>
          {block.itemStart && (
            <Text style={{ color: block.task != null ? theme.link : theme.muted }}>
              {marker(block)}
            </Text>
          )}
        </Box>
        <Box style={{ flexDirection: "column", flexShrink: 1 }}>{body}</Box>
      </Box>
    );
  },
  (a, b) =>
    a.nav === b.nav &&
    a.index === b.index &&
    a.block.sourceStart === b.block.sourceStart &&
    a.block.sourceEnd === b.block.sourceEnd &&
    a.layout === b.layout &&
    a.marker === b.marker &&
    a.labels.copy === b.labels.copy &&
    a.labels.copied === b.labels.copied &&
    a.theme === b.theme &&
    a.rem === b.rem &&
    a.codeFamily === b.codeFamily &&
    a.copyable === b.copyable &&
    a.slug === b.slug &&
    a.textKey === b.textKey &&
    shadersEqual(a.shaders, b.shaders) &&
    a.highlightBg === b.highlightBg &&
    a.highlightRef === b.highlightRef &&
    blockEqual(a.block, b.block)
);

function definedLayout(layout: Partial<MarkdownLayout> | undefined): Partial<MarkdownLayout> {
  return Object.fromEntries(Object.entries(layout ?? {}).filter(([, value]) => value !== undefined));
}

function defaultMarker(block: MarkdownBlock): string {
  if (block.task != null) return block.task ? "☑" : "□";
  if (block.ordinal != null) return `${block.ordinal}.`;
  return "•";
}

function blockEqual(a: MarkdownBlock, b: MarkdownBlock): boolean {
  return (
    a.kind === b.kind &&
    a.text === b.text &&
    a.level === b.level &&
    a.language === b.language &&
    a.closed === b.closed &&
    a.quote === b.quote &&
    a.listDepth === b.listDepth &&
    a.ordinal === b.ordinal &&
    a.task === b.task &&
    a.itemStart === b.itemStart &&
    a.src === b.src &&
    spansEqual(a.spans, b.spans) &&
    a.aligns.length === b.aligns.length &&
    a.aligns.every((al, i) => al === b.aligns[i]) &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, i) => rowEqual(row, b.rows[i]))
  );
}

function rowEqual(a: MarkdownRow, b: MarkdownRow): boolean {
  return (
    a.cells.length === b.cells.length &&
    a.cells.every(
      (cell, i) =>
        cell.text === b.cells[i].text &&
        spansEqual(cell.spans, b.cells[i].spans) &&
        cell.images.length === b.cells[i].images.length &&
        cell.images.every((image, j) => image.src === b.cells[i].images[j].src && image.alt === b.cells[i].images[j].alt && image.at === b.cells[i].images[j].at)
    )
  );
}

function spansEqual(a: MarkdownSpan[], b: MarkdownSpan[]): boolean {
  return (
    a.length === b.length &&
    a.every((s, i) => {
      const o = b[i];
      return (
        s.start === o.start &&
        s.end === o.end &&
        s.bold === o.bold &&
        s.italic === o.italic &&
        s.strikethrough === o.strikethrough &&
        s.code === o.code &&
        s.link === o.link &&
        s.incompleteLink === o.incompleteLink
      );
    })
  );
}

function shadersEqual(a: MarkdownShader[] | undefined, b: MarkdownShader[] | undefined): boolean {
  if (!a?.length || !b?.length) return !a?.length && !b?.length;
  return a.length === b.length && a.every((s, i) => s.key === b[i].key && s.start === b[i].start && s.end === b[i].end && s.shader === b[i].shader);
}

function linkRuns(spans: { start: number; end: number; link?: string | null }[]): (number | null)[] {
  let run: { href: string; end: number; start: number } | null = null;
  return spans.map((span) => {
    if (!span.link) return null;
    const start = run !== null && run.href === span.link && run.end === span.start ? run.start : span.start;
    run = { href: span.link, end: span.end, start };
    return start;
  });
}

function useLinkHover(nav?: Nav) {
  const [over, setOver] = useState<number | null>(null);
  const handlers = (spans: MarkdownSpan[]) => {
    if (!nav?.hoverUnderline || !spans.some((s) => s.link)) return undefined;
    const runs = linkRuns(spans);
    return {
      onMouseMove: (event: MouseMoveEvent) => {
        const hit = event.offset == null ? -1 : spans.findIndex((s) => s.link && s.start <= event.offset! && event.offset! < s.end);
        setOver(hit < 0 ? null : runs[hit]);
      },
      onMouseLeave: () => setOver(null),
    };
  };
  const underlined = (styled: TextSpan[] | undefined) => {
    if (!nav?.hoverUnderline || !styled) return styled;
    const runs = linkRuns(styled);
    return styled.map((span, at) => (span.link ? { ...span, underline: span.underline && runs[at] === over } : span));
  };
  return { handlers, underlined };
}

function textKey(prefix: string, index: number): string {
  return `${prefix}:${index}`;
}

function shaded(spans: TextSpan[] | undefined, key: string, shaders: MarkdownShader[] | undefined): TextSpan[] | undefined {
  const own = shaders?.filter((s) => s.key === key);
  if (!own?.length) return spans;
  return [...(spans ?? []), ...own.map(({ start, end, shader }) => ({ start, end, shader }))];
}

function BlockBody(props: BlockProps) {
  const { block, textKey, shaders, theme, rem, layout, slug, nav } = props;
  const hover = useLinkHover(nav);
  switch (block.kind) {
    case "heading": {
      const scale = layout.headingScale[block.level - 1] ?? 1;
      return (
        <Text
          id={textKey}
          ref={(handle) => {
            if (!slug || !nav) return;
            if (handle) nav.anchors.current.set(slug, handle);
            else nav.anchors.current.delete(slug);
          }}
          style={{ fontSize: rem * scale, color: theme.fg }}
          spans={shaded(hover.underlined(styledSpans(block.text, block.spans, theme, { bold: true, cover: true })), textKey, shaders)}
          {...linkHandlers(block.spans, nav)}
          {...hover.handlers(block.spans)}
        >
          {block.text}
        </Text>
      );
    }
    case "code":
      return (
        <CodeBlock {...props} />
      );
    case "rule":
      return <Box style={{ height: theme.separatorWidth ?? 1, background: theme.separator }} />;
    case "image":
      return (
        <Box style={{ flexDirection: "column", alignItems: "start" }}>
          <ImageView src={block.src} alt={block.text} theme={theme} rem={rem} layout={layout} nav={nav} />
        </Box>
      );
    case "table":
      return <Table {...props} />;
    default:
      return <Paragraph text={block.text} spans={block.spans} theme={theme} nav={nav} textKey={textKey} shaders={shaders} />;
  }
}

function ImageView({ src, alt, theme, rem, layout, nav }: { src: string; alt: string; theme: MarkdownTheme; rem: number; layout: MarkdownLayout; nav?: Nav }) {
  const custom = nav?.renderImage(src, alt);
  if (custom != null) return <>{custom}</>;
  return (
    <Image
      src={src}
      style={{ maxWidth: "100%", maxHeight: rem * layout.imageMaxHeight, cornerRadius: rem * layout.imageRadius }}
      onClick={nav?.imageClick.current ? () => nav.imageClick.current?.(src) : undefined}
      placeholder={<Box style={{ background: theme.codeBg }} />}
    />
  );
}

const MARK_CHAR = "\uFFFC";
const MARK_BYTES = Buffer.byteLength(MARK_CHAR);

function Paragraph({
  text,
  spans,
  theme,
  nav,
  textKey,
  shaders,
  opts = {},
}: {
  text: string;
  spans: MarkdownSpan[];
  theme: MarkdownTheme;
  nav?: Nav;
  textKey: string;
  shaders?: MarkdownShader[];
  opts?: { bold?: boolean; cover?: boolean };
}) {
  const hover = useLinkHover(nav);
  const marked = nav && withLinkMarks(text, spans, nav);
  if (!marked) {
    return (
      <Text
        id={textKey}
        style={{ color: theme.fg }}
        spans={shaded(hover.underlined(styledSpans(text, spans, theme, opts)), textKey, shaders)}
        {...linkHandlers(spans, nav)}
        {...hover.handlers(spans)}
      >
        {text}
      </Text>
    );
  }
  const styled = styledSpans(marked.text, marked.spans, theme, opts)?.map((span) =>
    span.link && marked.marked.has(span.link) ? { ...span, underline: nav.underlineMarked(span.link) } : span
  );
  return (
    <MarkedText
      id={textKey}
      text={marked.text}
      marks={marked.marks.map(({ id, offset }) => ({ id, offset }))}
      spans={shaded(hover.underlined(styled), textKey, shaders)}
      style={{ color: theme.fg, wrap: true, selectable: true }}
      renderMark={(id) => {
        const found = marked.marks.find((m) => m.id === id);
        return found ? (
          <Box
            style={{ pointerShape: "pointer" }}
            onClick={(event) => {
              event.stopPropagation();
              nav.follow(found.href);
            }}
          >
            {found.node}
          </Box>
        ) : null;
      }}
      {...linkHandlers(marked.spans, nav)}
      {...hover.handlers(marked.spans)}
    />
  );
}

function withLinkMarks(text: string, spans: MarkdownSpan[], nav: Nav) {
  const inserts: { at: number; href: string; node: ReactNode }[] = [];
  let run: { href: string; end: number } | null = null;
  for (const span of spans) {
    if (!span.link) continue;
    const continues = run !== null && run.href === span.link && run.end === span.start;
    run = { href: span.link, end: span.end };
    if (continues || inserts.some((insert) => insert.at === span.start)) continue;
    const node = nav.linkMark(span.link);
    if (node != null) inserts.push({ at: span.start, href: span.link, node });
  }
  if (inserts.length === 0) return null;
  const bytes = Buffer.from(text);
  let out = "";
  let from = 0;
  const marks = inserts.map((insert, i) => {
    out += bytes.subarray(from, insert.at).toString();
    from = insert.at;
    const offset = Buffer.byteLength(out);
    out += MARK_CHAR;
    return { id: i + 1, offset, href: insert.href, node: insert.node };
  });
  out += bytes.subarray(from).toString();
  const shift = (offset: number, inclusive: boolean) =>
    offset + MARK_BYTES * inserts.filter((insert) => (inclusive ? insert.at <= offset : insert.at < offset)).length;
  return {
    text: out,
    spans: spans.map((span) => ({ ...span, start: shift(span.start, true), end: shift(span.end, false) })),
    marks,
    marked: new Set(inserts.map((insert) => insert.href)),
  };
}

function linkHandlers(spans: MarkdownSpan[], nav?: Nav) {
  if (!nav || !spans.some((s) => s.link)) return undefined;
  const handle = (event: ClickEvent | ContextMenuEvent, at: number | undefined, follow: (href: string) => void) => {
    if (at == null) return;
    const hit = spans.find((s) => s.link && s.start <= at && at < s.end);
    if (!hit?.link) return;
    event.stopPropagation();
    follow(hit.link);
  };
  return {
    onClick: (event: ClickEvent) => handle(event, event.character, nav.follow),
    linkMenuOnly: true,
    onContextMenu: nav.contextEnabled
      ? (event: ContextMenuEvent) => handle(event, event.offset, (href) => nav.context.current?.(href, event))
      : undefined,
    linkDragOnly: nav.dragEnabled,
    onDrag: nav.dragEnabled ? (event: DragEvent) => nav.drag(spans, event) : undefined,
  };
}

function styledSpans(
  text: string,
  spans: MarkdownSpan[],
  theme: MarkdownTheme,
  opts: { bold?: boolean; cover?: boolean }
): TextSpan[] | undefined {
  if (!spans.length && !opts.cover) return undefined;
  const styled: TextSpan[] = spans.map((s) => ({
    start: s.start,
    end: s.end,
    color: s.code ? theme.inlineCode : s.link || s.incompleteLink ? theme.link : theme.fg,
    background: s.code ? theme.codeBg : undefined,
    bold: s.bold || opts.bold,
    italic: s.italic,
    underline: Boolean(s.link),
    strikethrough: s.strikethrough,
    link: s.link ?? undefined,
  }));
  if (!opts.cover) return styled;
  const bytes = Buffer.byteLength(text);
  const covered: TextSpan[] = [];
  let at = 0;
  for (const span of styled) {
    if (span.start > at) covered.push({ start: at, end: span.start, color: theme.fg, bold: opts.bold });
    covered.push(span);
    at = span.end;
  }
  if (at < bytes) covered.push({ start: at, end: bytes, color: theme.fg, bold: opts.bold });
  return covered;
}

const CELL_JUSTIFY = { left: "start", center: "center", right: "end", none: "start" } as const;

const COLUMN_WIDTH = 0.62;
const TABLE_FRAME = 1;
const IMAGE_NEED: ColumnNeed = { natural: 42, word: 8 };

function cellNeeds(cells: (MarkdownCell | undefined)[], nav?: Nav): ColumnNeed {
  const texts = cells.flatMap((cell) => (cell ? [(nav && withLinkMarks(cell.text, cell.spans, nav)?.text) ?? cell.text] : []));
  const need = columnNeed(texts);
  if (!cells.some((cell) => cell?.images.length)) return need;
  return { natural: Math.max(need.natural, IMAGE_NEED.natural), word: Math.max(need.word, IMAGE_NEED.word) };
}

function Table({ block, textKey, shaders, theme, rem, layout, nav }: BlockProps) {
  const columns = block.rows[0]?.cells.length ?? 0;
  const info = useContext(RootContext)?.root.info;
  const unit = info?.device.lattice[0] ?? 1;
  const advance = unit > 1 ? unit : rem * Math.max(COLUMN_WIDTH, info ? info.cellWidth / info.basePx : 0);
  const box = useRef<NodeHandle>(null);
  const rect = useRect(box, { beforePaint: true });
  const separator = theme.separatorWidth ?? 1;
  const room = rect ? Math.max(columns, (rect.width - tableChrome({ columns, separator, frame: TABLE_FRAME, padding: rem * layout.cellPaddingX, unit })) / advance) : Infinity;
  const needs = Array.from({ length: columns }, (_, c) => cellNeeds(block.rows.map((row) => row.cells[c]), nav));
  const widths = planColumns(needs, room);
  if (columns === 0) return null;
  return (
    <Box
      ref={box}
      style={{
        flexDirection: "column",
        border: { width: separator, color: theme.separator },
        padding: TABLE_FRAME,
        overflow: "hidden",
      }}
    >
      {block.rows.map((row, r) => (
        <Box
          key={r}
          style={{
            background: r === 0 ? theme.codeBg : undefined,
            border: r > 0 ? { top: [separator, theme.separator] } : undefined,
          }}
        >
          {Array.from({ length: columns }, (_, c) => {
            const cell = row.cells[c];
            const align = block.aligns[c] ?? "none";
            return (
              <Box
                key={c}
                style={{
                  flexGrow: widths[c],
                  flexBasis: 0,
                  minWidth: 0,
                  ...(cell?.images.length
                    ? { flexDirection: "column" as const, alignItems: CELL_JUSTIFY[align], gap: rem * 0.35 }
                    : { justifyContent: CELL_JUSTIFY[align] }),
                  border: c > 0 ? { left: [separator, theme.separator] } : undefined,
                  padding: {
                    left: rem * layout.cellPaddingX,
                    right: rem * layout.cellPaddingX,
                    top: rem * layout.cellPaddingY,
                    bottom: rem * layout.cellPaddingY,
                  },
                }}
              >
                {cell &&
                  cellRuns(cell).map((run, i) =>
                    "src" in run ? (
                      <ImageView key={i} src={run.src} alt={run.alt} theme={theme} rem={rem} layout={layout} nav={nav} />
                    ) : (
                      <Paragraph
                        key={i}
                        text={run.text}
                        spans={run.spans}
                        theme={theme}
                        nav={nav}
                        textKey={i === 0 ? `${textKey}:${r}:${c}` : `${textKey}:${r}:${c}:${i}`}
                        shaders={shaders}
                        opts={{ bold: r === 0, cover: r === 0 }}
                      />
                    )
                  )}
              </Box>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}

type CellRun = { text: string; spans: MarkdownSpan[] } | { src: string; alt: string };

function cellRuns(cell: MarkdownCell): CellRun[] {
  if (cell.images.length === 0) return [{ text: cell.text, spans: cell.spans }];
  const bytes = Buffer.from(cell.text);
  const runs: CellRun[] = [];
  const pushText = (start: number, end: number) => {
    while (start < end && bytes[start] === 32) start++;
    while (end > start && bytes[end - 1] === 32) end--;
    if (start === end) return;
    const text = bytes.subarray(start, end).toString();
    const spans = cell.spans
      .filter((span) => span.end > start && span.start < end)
      .map((span) => ({ ...span, start: Math.max(span.start, start) - start, end: Math.min(span.end, end) - start }));
    runs.push({ text, spans });
  };
  let at = 0;
  for (const image of cell.images) {
    pushText(at, image.at);
    runs.push({ src: image.src, alt: image.alt });
    at = image.at;
  }
  pushText(at, bytes.length);
  return runs;
}

function CodeBlock({ block, textKey, shaders, theme, rem, layout, labels, codeFamily, copyable, nav }: BlockProps) {
  const spans = useMemo(
    () =>
      highlight(block.text, block.language).map((s) => ({
        start: s.start,
        end: s.end,
        color: theme.syntax[HIGHLIGHT_CAPTURES[s.capture]] ?? theme.fg,
      })),
    [block.text, block.language, theme]
  );
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Box
      style={{
        flexDirection: "column",
        background: theme.codeBg,
        cornerRadius: rem * layout.codeRadius,
        padding: { left: rem * layout.codePaddingX, right: rem * layout.codePaddingX, top: rem * layout.codePaddingY, bottom: rem * layout.codePaddingY },
        overflow: "hidden",
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <Text
        id={textKey}
        style={{ wrap: true, color: theme.fg, fontFamily: codeFamily ?? "monospace" }}
        spans={shaded(spans, textKey, shaders)}
      >
        {block.text}
      </Text>
      {copyable && (hovered || copied) && (
        <Box
          style={{
            position: "absolute",
            inset: { top: rem * 0.25, right: rem * 0.35 },
            padding: { left: rem * 0.4, right: rem * 0.4 },
            background: theme.codeBg,
            hoverBackground: theme.separator,
            cornerRadius: rem * 0.2,
          }}
          onClick={() => {
            nav?.copy(block.text);
            setCopied(true);
          }}
        >
          <Text style={{ color: theme.muted, fontSize: rem * 0.85, wrap: false, selectable: false }}>
            {copied ? labels.copied : labels.copy}
          </Text>
        </Box>
      )}
    </Box>
  );
}
