import type { Rgba } from "./native";

export type FontFamily = string | string[];

export interface FontFace {
  family: string;
  src: string;
  weight?: number;
  style?: "normal" | "italic";
}

export type Color = Rgba | [number, number, number] | string;

export interface Edges {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
}

export type InsetValue = number | `${number}%`;

export interface InsetEdges {
  left?: InsetValue;
  right?: InsetValue;
  top?: InsetValue;
  bottom?: InsetValue;
}

export interface ScrollbarStyle {
  width?: number;
  hoverWidth?: number;
  margin?: number;
  minThumb?: number;
  radius?: number;
  thumbColor?: Color;
  thumbHoverColor?: Color;
  trackColor?: Color;
}

export type BorderSide = [width: number, color: Color];

export type PointerShape =
  | "default" | "pointer" | "text" | "crosshair" | "wait" | "help" | "progress"
  | "cell" | "vertical-text" | "context-menu" | "alias" | "copy" | "move"
  | "no-drop" | "not-allowed" | "grab" | "grabbing" | "all-scroll" | "zoom-in" | "zoom-out"
  | "e-resize" | "n-resize" | "ne-resize" | "nw-resize" | "s-resize" | "se-resize"
  | "sw-resize" | "w-resize" | "ns-resize" | "ew-resize" | "nesw-resize" | "nwse-resize";

export type BlendMode =
  | "source-over" | "copy" | "source-in" | "source-out" | "source-atop"
  | "destination-over" | "destination-in" | "destination-out" | "destination-atop" | "xor" | "lighter"
  | "multiply" | "screen" | "overlay" | "darken" | "lighten" | "color-dodge" | "color-burn"
  | "hard-light" | "soft-light" | "difference" | "exclusion" | "hue" | "saturation" | "color" | "luminosity";

export interface GradientStop {
  at: number;
  color: Color;
}

export interface LinearGradient {
  from: [number, number];
  to: [number, number];
  stops: GradientStop[];
}

export interface MaskStop {
  at: number | `${number}px`;
  alpha: number;
}

export interface Mask {
  from: [number, number];
  to: [number, number];
  stops: MaskStop[];
}

export type Filter = { blur: number };

export interface Ellipsis {
  marker?: string;
  range?: [start: number, end: number];
  at?: "end" | "start" | "middle";
}

export type Border =
  | { width: number; color: Color }
  | { top?: BorderSide; right?: BorderSide; bottom?: BorderSide; left?: BorderSide };

export interface Style {
  flexDirection?: "row" | "column";
  flexWrap?: "nowrap" | "wrap";
  flexGrow?: number;
  flexShrink?: number;
  flexBasis?: number | `${number}%` | "auto";
  width?: number | `${number}%` | "auto";
  height?: number | `${number}%` | "auto";
  minWidth?: number | `${number}%` | "auto";
  maxWidth?: number | `${number}%` | "auto";
  maxHeight?: number | `${number}%` | "auto";
  aspectRatio?: number;
  padding?: number | Edges;
  margin?: number | Edges;
  gap?: number;
  position?: "flow" | "absolute" | "sticky";
  zIndex?: number;
  inset?: InsetEdges;
  overflow?: "visible" | "hidden" | "scroll";
  overflowX?: "visible" | "hidden" | "scroll";
  layout?: "flex" | "list";
  scrollAnchor?: "auto" | "end";
  // fixme: placeholder copy
  /** How a box with `scrollAnchor: "end"` follows content that grows while it is at its end: `"snap"` (the default) jumps to the new end in the same frame, `{ smooth: ms }` glides there, catching up with a time constant of `ms` milliseconds. Scrolling away from the end stops following. */
  scrollFollow?: "snap" | { smooth: number };
  justifyContent?: "start" | "center" | "end" | "space-between";
  alignItems?: "start" | "center" | "end" | "stretch";
  background?: Color | LinearGradient;
  // fixme: placeholder copy
  /**
   * How the background combines with what is already painted beneath it, named like canvas `globalCompositeOperation`.
   *
   * Only pixels inside the box's shape are affected. `"copy"` replaces them, so a translucent background shows the terminal instead of the content under the box.
   */
  backgroundBlend?: BlendMode;
  mask?: Mask;
  backdropFilter?: Filter[];
  cornerRadius?:
    | number
    | { topLeft?: number; topRight?: number; bottomRight?: number; bottomLeft?: number };
  border?: Border;
  color?: Color;
  fontSize?: number;
  fontFamily?: FontFamily;
  fontWeight?: number | "normal" | "bold";
  fontStyle?: "normal" | "italic";
  hoverBackground?: Color;
  hoverColor?: Color;
  opaque?: boolean;
  scrollbar?: ScrollbarStyle;
  wrap?: boolean;
  ellipsis?: boolean | Ellipsis;
  selectable?: boolean;
  pointerEvents?: "auto" | "none";
  selectionColor?: Color;
  /**
   * bespoke property so that we can get selection that feels more like a terminal
   * 
   * makes the highlight extend to the entire available space of the selection container instead of just the text
   */
  selectionMode?: "text" | "unified";
  pointerShape?: PointerShape;
  // fixme: placeholder copy
  /**
   * Lets a trackpad pinch over the box magnify what is inside it, up to `max` times its size, the way a browser zooms a page.
   *
   * The box keeps its size and clips its content. Nothing inside is laid out again, so lines keep their breaks and `useRect` keeps its values.
   */
  pinchZoom?: { max: number };
}

export function parseColor(color: Color | undefined): Rgba | undefined {
  if (color == null) return undefined;
  if (Array.isArray(color)) {
    const [r, g, b, a] = color;
    return [r, g, b, a ?? 255];
  }
  let hex = color.startsWith("#") ? color.slice(1) : color;
  if (hex.length === 3 || hex.length === 4) {
    hex = [...hex].map((c) => c + c).join("");
  }
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(hex)) {
    throw new Error(`unsupported color: ${color}`);
  }
  const int = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [int(0), int(2), int(4), hex.length === 8 ? int(6) : 255];
}

function serializePaint(paint: Color | LinearGradient): unknown {
  if (Array.isArray(paint) || typeof paint === "string") return parseColor(paint);
  return {
    from: paint.from,
    to: paint.to,
    stops: paint.stops.map((stop) => ({ at: stop.at, color: parseColor(stop.color) })),
  };
}

function serializeBorder(border: Border): Record<string, unknown> {
  if ("width" in border) {
    return { width: border.width, color: parseColor(border.color) };
  }
  const side = (s: BorderSide | undefined) => s && [s[0], parseColor(s[1])];
  return {
    top: side(border.top),
    right: side(border.right),
    bottom: side(border.bottom),
    left: side(border.left),
  };
}

export function serializeStyle(style: Style): Record<string, unknown> {
  return {
    flexDirection: style.flexDirection,
    flexWrap: style.flexWrap,
    flexGrow: style.flexGrow,
    flexShrink: style.flexShrink,
    flexBasis: style.flexBasis,
    width: style.width,
    height: style.height,
    minWidth: style.minWidth,
    maxWidth: style.maxWidth,
    maxHeight: style.maxHeight,
    aspectRatio: style.aspectRatio,
    padding: style.padding,
    margin: style.margin,
    gap: style.gap,
    position: style.position,
    zIndex: style.zIndex,
    inset: style.inset,
    overflow: style.overflow,
    overflowX: style.overflowX,
    layout: style.layout,
    scrollAnchor: style.scrollAnchor,
    scrollFollow: typeof style.scrollFollow === "object" ? style.scrollFollow.smooth : undefined,
    justifyContent: style.justifyContent,
    alignItems: style.alignItems,
    background: style.background === undefined ? undefined : serializePaint(style.background),
    backgroundBlend: style.backgroundBlend,
    mask: style.mask,
    backdropFilter: style.backdropFilter,
    cornerRadius: style.cornerRadius,
    border: style.border && serializeBorder(style.border),
    color: parseColor(style.color),
    fontSize: style.fontSize,
    fontFamily: style.fontFamily,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    hoverBackground: parseColor(style.hoverBackground),
    hoverColor: parseColor(style.hoverColor),
    wrap: style.wrap,
    ellipsis: style.ellipsis,
    selectable: style.selectable,
    pointerEvents: style.pointerEvents,
    opaque: style.opaque,
    selectionColor: parseColor(style.selectionColor),
    selectionMode: style.selectionMode,
    pointerShape: style.pointerShape,
    pinchZoom: style.pinchZoom?.max,
    scrollbar: style.scrollbar && {
      width: style.scrollbar.width,
      hoverWidth: style.scrollbar.hoverWidth,
      margin: style.scrollbar.margin,
      minThumb: style.scrollbar.minThumb,
      radius: style.scrollbar.radius,
      thumbColor: parseColor(style.scrollbar.thumbColor),
      thumbHoverColor: parseColor(style.scrollbar.thumbHoverColor),
      trackColor: parseColor(style.scrollbar.trackColor),
    },
  };
}
