import { createContext } from "react";
import Reconciler from "react-reconciler";
import { DefaultEventPriority, NoEventPriority } from "react-reconciler/constants";

import { createNativeEngine, HostOptions, NativeEngine, type TrackpadHelper } from "./native";
import { Color, parseColor, serializeStyle, Style } from "./styles";
import { serializeShader, type ShaderUse } from "./shader";
import { Surface, surfaceId } from "./surface";
import { cancelKeys, isCancelable, PropagatingEvent } from "./events";

export const APP_VIEW = 0;
const MEASURE_PASSES = 4;
export const DEVTOOLS_VIEW = 1;

export interface ClickEvent extends PropagatingEvent {
  x: number;
  y: number;
  offset?: number;
  character?: number;
}

export interface ContextMenuEvent extends PropagatingEvent {
  offset?: number;
  x: number;
  y: number;
}

export interface ScrollEvent {
  offset: number;
  max: number;
  offsetX: number;
  maxX: number;
  following: boolean;
}

export type ScrollAxis = "x" | "y";
export type ScrollAlign = "start" | "nearest";

export interface EventMods {
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  super: boolean;
}

export interface WheelEvent extends PropagatingEvent {
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  precise: boolean;
  mods: EventMods;
}

export interface PointerEvent extends PropagatingEvent {
  kind: "down" | "up" | "move";
  button: "left" | "middle" | "right" | "none";
  mods: {
    shift: boolean;
    alt: boolean;
    ctrl: boolean;
    super: boolean;
  };
  x: number;
  y: number;
}

export interface DragEvent extends PropagatingEvent {
  phase: "start" | "move" | "end";
  x: number;
  y: number;
  offset?: number;
  mods: EventMods;
}

export interface MouseMoveEvent extends PropagatingEvent {
  x: number;
  y: number;
  offset?: number;
}

export interface MouseDownEvent extends PropagatingEvent {
  button: "left" | "middle" | "right" | "none";
  mods: EventMods;
  x: number;
  y: number;
}

export interface KeyEvent extends PropagatingEvent {
  key: string;
  kind: "press" | "repeat" | "release";
  text?: string;
  mods: EventMods;
}

export interface SelectionPart {
  key: string;
  start: number;
  end: number;
}

export interface CopyPart extends SelectionPart {
  rects: { x: number; y: number; w: number; h: number }[];
}

export interface CopyEvent extends PropagatingEvent {
  text: string;
  parts: CopyPart[];
}

export interface ContainerSelection {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  parts: SelectionPart[];
}

export interface PointerHandlers {
  onClick?: (event: ClickEvent) => void;
  onClickCapture?: (event: ClickEvent) => void;
  onContextMenu?: (event: ContextMenuEvent) => void;
  onContextMenuCapture?: (event: ContextMenuEvent) => void;
  onWheel?: (event: WheelEvent) => void;
  onWheelCapture?: (event: WheelEvent) => void;
  onPointer?: (event: PointerEvent) => void;
  onPointerCapture?: (event: PointerEvent) => void;
  onMouseDown?: (event: MouseDownEvent) => void;
  onMouseDownCapture?: (event: MouseDownEvent) => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onMouseMove?: (event: MouseMoveEvent) => void;
  onMouseMoveCapture?: (event: MouseMoveEvent) => void;
  onDrag?: (event: DragEvent) => void;
  onDragCapture?: (event: DragEvent) => void;
  onKey?: (event: KeyEvent) => void;
  onKeyCapture?: (event: KeyEvent) => void;
}

export interface BoxProps extends PointerHandlers {
  style?: Style;
  id?: string;
  hidden?: boolean;
  shader?: ShaderUse;
  onShaderEnd?: (id: string) => void;
  onClickOutside?: (event: ClickEvent) => void;
  modal?: boolean;
  onScroll?: (event: ScrollEvent) => void;
  onStick?: (stuck: boolean) => void;
  onSelection?: (selection: ContainerSelection) => void;
  onCopy?: (event: CopyEvent) => void;
  contentHeight?: number;
  surface?: Surface;
  children?: React.ReactNode;
}

export interface ShapeStroke {
  width: number;
  color: Color;
  cap?: "butt" | "round" | "square";
  join?: "miter" | "round" | "bevel";
  dash?: number[];
}

export interface PathProps extends PointerHandlers {
  style?: Style;
  id?: string;
  hidden?: boolean;
  d: string;
  stroke?: ShapeStroke;
  fill?: Color;
  viewBox?: number;
  glyph?: string;
}

export interface TextSpan {
  start: number;
  end: number;
  color?: Color;
  background?: Color;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  link?: string;
  shader?: ShaderUse;
}

export interface TextProps extends PointerHandlers {
  linkMenuOnly?: boolean;
  linkDragOnly?: boolean;
  style?: Style;
  id?: string;
  onShaderEnd?: (id: string) => void;
  spans?: TextSpan[];
  children?: React.ReactNode;
}

export interface MarkRef {
  id: number;
  offset: number;
  /**
   * in the case the engine creates the mark (a paste event where it deserializes the bespoke paste format)
   * the application needs to know about the deserialized data to start internally tracking it
   */
  data?: string;
}

export type PasteSource = "clipboard" | "osc" | "file";

export interface PastedImage {
  path: string;
  width: number;
  height: number;
  source: PasteSource;
}

export class PasteEvent {
  defaultPrevented = false;

  constructor(
    readonly text: string,
    readonly path: string | null,
    readonly image: PastedImage | null,
  ) {}

  preventDefault() {
    this.defaultPrevented = true;
  }
}

export interface CaretInfo {
  cursor: number;
  x: number;
  y: number;
  w: number;
  h: number;
  selection: { start: number; end: number } | null;
}

export interface InputLine {
  start: number;
  end: number;
}

export type ChangeSource = "type" | "paste" | "edit";

export interface ChangeInfo extends CaretInfo {
  source: ChangeSource;
  marks: MarkRef[];
}

export type CaretShape = "bar" | "block" | "underscore";

export interface InputGutter {
  color: Color;
  activeColor: Color;
}

export interface InputProps extends PointerHandlers {
  style?: Style;
  id?: string;
  onShaderEnd?: (id: string) => void;
  defaultValue?: string;
  value?: string;
  defaultMarks?: MarkRef[];
  renderMark?: (id: number) => React.ReactNode;
  serializeMark?: (id: number) => string | undefined;
  caretColor?: Style["color"];
  caretShape?: CaretShape;
  selectionColor?: Style["color"];
  autoFocus?: boolean;
  spans?: TextSpan[];
  gutter?: InputGutter;
  activeLine?: Color;
  onChange?: (text: string, change: ChangeInfo) => void;
  onCaret?: (caret: CaretInfo) => void;
  onLines?: (lines: InputLine[]) => void;
  onSubmit?: (text: string, marks: MarkRef[]) => void;
  onPaste?: (event: PasteEvent) => void;
}

export interface MarkedTextProps {
  linkMenuOnly?: boolean;
  linkDragOnly?: boolean;
  style?: Style;
  id?: string;
  text: string;
  marks: MarkRef[];
  spans?: TextSpan[];
  renderMark?: (id: number) => React.ReactNode;
  serializeMark?: (id: number) => string | undefined;
  onClick?: (event: ClickEvent) => void;
}

export interface ImageAdvancedProps {
  confirmedEqualTo?: string[];
}

export interface ImageProps {
  style?: Style;
  id?: string;
  src: string;
  glyph?: string;
  onClick?: (event: ClickEvent) => void;
  placeholder?: React.ReactNode;
  error?: React.ReactNode;
  advanced?: ImageAdvancedProps;
}

export type AnyProps = BoxProps &
  TextProps &
  InputProps &
  Partial<ImageProps> &
  Partial<Omit<MarkedTextProps, "style" | "id" | "onClick">> &
  Partial<PathProps> & {
    slot?: "placeholder" | "error";
    mark?: number;
  };

export interface Instance {
  id: number;
  bridge: Bridge;
  view: number;
  type: string;
  props: AnyProps;
  parent: Instance | Container | null;
  children: Instance[];
  mounted: boolean;
  hidden: boolean;
  lastSent: string | null;
}

export interface Container {
  bridge: Bridge;
  view: number;
  children: Instance[];
}

type Op = Record<string, unknown>;

export interface FlushSample {
  seq: number;
  view: number;
  ops: number;
  start: number;
  dur: number;
  measured: boolean;
}

export class Bridge {
  engine: NativeEngine;
  propsById: Array<Map<number, AnyProps>> = [new Map(), new Map()];
  seenChanges: Array<Map<number, number>> = [new Map(), new Map()];
  containers: Array<Container | null> = [null, null];
  onFlush: ((sample: FlushSample) => void) | null = null;
  onTreeMutation: ((view: number) => void) | null = null;
  afterCommit: ((view: number) => void) | null = null;
  layoutIds: () => number[] = () => [];
  onMeasured: ((layout: string) => void) | null = null;
  private queues: Op[][] = [[], []];
  private nextId = 1;
  private seq = 0;
  private measureWaiters: Array<() => void> = [];
  private measurePasses = 0;
  private committedSinceMeasure = false;

  constructor(engine: NativeEngine) {
    this.engine = engine;
    if (!defaultBridge) defaultBridge = this;
  }

  allocId(): number {
    return this.nextId++;
  }

  push(view: number, op: Op) {
    this.queues[view].push(op);
  }

  measureBeforePaint(done: () => void) {
    this.measureWaiters.push(done);
  }

  renderNode(view: number, id: number): Buffer | null {
    this.flush();
    return this.engine.renderNode?.(view, id) ?? null;
  }

  wantsMeasure(): boolean {
    const settling = this.measurePasses > 0 && this.committedSinceMeasure;
    return this.engine.measure != null && (this.measureWaiters.length > 0 || settling);
  }

  commit(view: number) {
    if (view === APP_VIEW) this.committedSinceMeasure = true;
    if (this.afterCommit) this.afterCommit(view);
    else this.flush();
  }

  flush() {
    const measuring = this.wantsMeasure();
    const waiters = this.measureWaiters.splice(0);
    for (let view = 0; view < this.queues.length; view++) {
      const ops = this.queues[view];
      const app = view === APP_VIEW;
      if (ops.length === 0 && !(app && measuring)) continue;
      this.queues[view] = [];
      const seq = ++this.seq;
      const payload = JSON.stringify({ view, seq, ops });
      const start = performance.timeOrigin + performance.now();
      if (app && measuring) this.measure(payload);
      else this.engine.applyOps(payload);
      if (this.onFlush) {
        const dur = performance.timeOrigin + performance.now() - start;
        this.onFlush({ seq, view, ops: ops.length, start, dur, measured: app && measuring });
      }
    }
    if (measuring) for (const done of waiters) done();
  }

  private measure(payload: string) {
    this.committedSinceMeasure = false;
    const ids = this.layoutIds();
    const measured = this.engine.measure!(payload, APP_VIEW, ids);
    if (measured == null) return this.stopMeasuring([{ op: "queryLayout", ids }]);
    this.onMeasured?.(measured.layout);
    this.measurePasses = measured.moved ? this.measurePasses + 1 : 0;
    if (this.measurePasses >= MEASURE_PASSES) this.stopMeasuring([]);
  }

  private stopMeasuring(ops: Op[]) {
    this.measurePasses = 0;
    this.engine.applyOps(JSON.stringify({ view: APP_VIEW, seq: ++this.seq, ops: [...ops, { op: "releasePaint" }] }));
  }
}

let defaultBridge: Bridge | null = null;

export function getBridge(wrapper?: string, trackpadHelper?: TrackpadHelper): Bridge {
  if (!defaultBridge) defaultBridge = new Bridge(createNativeEngine(undefined, wrapper, undefined, undefined, undefined, trackpadHelper));
  return defaultBridge;
}


let devtoolsBridgeRef: Bridge | null = null;

export function devtoolsBridge(): Bridge {
  return devtoolsBridgeRef ?? getBridge();
}

export function setDevtoolsBridge(bridge: Bridge): void {
  devtoolsBridgeRef = bridge;
}

function textOf(children: React.ReactNode): string {
  if (children == null || typeof children === "boolean") return "";
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }
  if (Array.isArray(children)) return children.map(textOf).join("");
  throw new Error("<Text> children must be strings or numbers");
}

function listens(props: AnyProps, name: string): boolean {
  const handlers = props as Record<string, unknown>;
  return typeof handlers[name] === "function" || typeof handlers[`${name}Capture`] === "function";
}

function cancels(props: AnyProps, name: string): boolean {
  const handlers = props as Record<string, unknown>;
  return isCancelable(handlers[name]) || isCancelable(handlers[`${name}Capture`]);
}

function keysToWaitFor(props: AnyProps): string[] {
  const handlers = [props.onKey, props.onKeyCapture].filter(isCancelable);
  const lists = handlers.map(cancelKeys);
  if (lists.some((keys) => keys === null)) return [];
  return [...new Set(lists.flatMap((keys) => keys ?? []))];
}

function serializeProps(
  type: string,
  props: AnyProps,
  hidden: boolean,
  prevProps?: AnyProps
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    style: serializeStyle(props.style ?? {}),
    key: props.id,
    clickable: listens(props, "onClick"),
    hidden: hidden || !!props.hidden,
    contentHeight: props.contentHeight,
    scrollEvents: !!props.onScroll,
    stickEvents: !!props.onStick,
    wheelEvents: listens(props, "onWheel"),
    wheelCancel: cancels(props, "onWheel"),
    pointerEvents: listens(props, "onPointer"),
    hoverEvents: !!(props.onMouseEnter || props.onMouseLeave),
    outsideClickEvents: !!props.onClickOutside,
    contextMenuEvents: listens(props, "onContextMenu"),
    linkMenuOnly: "linkMenuOnly" in props && props.linkMenuOnly,
    linkDragOnly: "linkDragOnly" in props && props.linkDragOnly,
    modal: !!props.modal,
    dragEvents: listens(props, "onDrag"),
    selectionEvents: !!props.onSelection,
    moveEvents: listens(props, "onMouseMove"),
    mouseDownEvents: listens(props, "onMouseDown"),
    mouseDownCancel: cancels(props, "onMouseDown"),
    keyEvents: listens(props, "onKey"),
    keyCancel: cancels(props, "onKey"),
    cancelKeys: keysToWaitFor(props),
    slot: props.slot,
    mark: props.mark,
    surface: props.surface ? surfaceId(props.surface) : undefined,
  };
  if ((type === "text" || type === "input" || type === "marked-text") && props.spans?.length) {
    base.spans = props.spans.filter((s) => s.color != null).map((s) => ({
      start: s.start,
      end: s.end,
      color: parseColor(s.color!),
      background: s.background && parseColor(s.background),
      bold: s.bold,
      italic: s.italic,
      underline: s.underline,
      strikethrough: s.strikethrough,
      link: s.link,
    }));
    const shaded = props.spans.filter((s) => s.shader);
    if (shaded.length) base.shaders = shaded.map((s) => ({ start: s.start, end: s.end, ...serializeShader(s.shader!) }));
  }
  if (type === "box" && props.shader) base.shader = serializeShader(props.shader);
  if (type === "shape-path" && (props.stroke || props.fill)) {
    base.shape = {
      d: props.d ?? "",
      viewBox: props.viewBox,
      glyph: props.glyph,
      fill: props.fill && parseColor(props.fill),
      stroke: props.stroke && {
        width: props.stroke.width,
        color: parseColor(props.stroke.color),
        cap: props.stroke.cap,
        join: props.stroke.join,
        dash: props.stroke.dash,
      },
    };
  }
  if (type === "text") {
    base.text = textOf(props.children);
  } else if (type === "marked-text") {
    base.text = props.text ?? "";
    base.marks = props.marks;
  } else if (type === "image") {
    base.image = {
      src: props.src ?? "",
      confirmedEqualTo: props.advanced?.confirmedEqualTo,
      glyph: props.glyph,
    };
  } else if (type === "input") {
    const valueChanged = !prevProps || props.value !== prevProps.value;
    base.input = {
      initial: props.defaultValue ?? props.value ?? "",
      value: valueChanged ? props.value : undefined,
      marks: props.defaultMarks,
      caretColor: parseColor(props.caretColor),
      caretShape: props.caretShape,
      selectionColor: parseColor(props.selectionColor),
      autoFocus: !!props.autoFocus,
      submit: !!props.onSubmit,
      lines: !!props.onLines,
      pastes: !!props.onPaste,
      pasteCancel: isCancelable(props.onPaste),
      gutter: props.gutter && {
        color: parseColor(props.gutter.color),
        activeColor: parseColor(props.gutter.activeColor),
      },
      activeLine: parseColor(props.activeLine),
    };
  }
  return base;
}

function mutated(b: Bridge, view: number) {
  b.onTreeMutation?.(view);
}

function pushPropsIfChanged(
  instance: Instance,
  serialized: Record<string, unknown>
): boolean {
  const input = serialized.input as { value?: string; seenChange?: number } | undefined;
  if (input?.value !== undefined) input.seenChange = instance.bridge.seenChanges[instance.view].get(instance.id) ?? 0;
  const json = JSON.stringify(serialized);
  if (json === instance.lastSent) return false;
  instance.lastSent = json;
  instance.bridge.push(instance.view, {
    op: "update",
    id: instance.id,
    props: serialized,
  });
  return true;
}

function materialize(b: Bridge, instance: Instance) {
  if (instance.mounted) return;
  instance.mounted = true;
  const serialized = serializeProps(instance.type, instance.props, instance.hidden);
  instance.lastSent = JSON.stringify(serialized);
  b.push(instance.view, {
    op: "create",
    id: instance.id,
    props: serialized,
  });
  for (const child of instance.children) {
    materialize(b, child);
    b.push(instance.view, {
      op: "insertBefore",
      parent: instance.id,
      child: child.id,
      before: null,
    });
  }
}

function detachFromParent(child: Instance) {
  const parent = child.parent;
  if (!parent) return;
  const index = parent.children.indexOf(child);
  if (index !== -1) parent.children.splice(index, 1);
  child.parent = null;
}

function insert(
  parent: Instance | Container,
  parentId: number,
  child: Instance,
  before: Instance | null
) {
  const b = child.bridge;
  materialize(b, child);
  detachFromParent(child);
  const siblings = parent.children;
  const at = before ? siblings.indexOf(before) : -1;
  if (at === -1) siblings.push(child);
  else siblings.splice(at, 0, child);
  child.parent = parent;
  b.push(child.view, {
    op: "insertBefore",
    parent: parentId,
    child: child.id,
    before: before?.id ?? null,
  });
  mutated(b, child.view);
}

function remove(child: Instance) {
  detachFromParent(child);
  child.bridge.push(child.view, { op: "remove", id: child.id });
  mutated(child.bridge, child.view);
}

const CONTAINER_NODE_ID = 0;

let currentUpdatePriority: number = NoEventPriority;

type HostContext = Record<string, never>;
const HOST_CONTEXT: HostContext = {};

const hostConfig = {
  rendererPackageName: "pixel-react",
  rendererVersion: "19.2.0",
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  isPrimaryRenderer: true,
  noTimeout: -1 as const,

  createInstance(type: string, props: AnyProps, rootContainer: Container): Instance {
    const b = rootContainer.bridge;
    const instance: Instance = {
      id: b.allocId(),
      bridge: b,
      view: rootContainer.view,
      type,
      props,
      parent: null,
      children: [],
      mounted: false,
      hidden: false,
      lastSent: null,
    };
    b.propsById[instance.view].set(instance.id, props);
    return instance;
  },

  createTextInstance(): never {
    throw new Error("Raw text must be wrapped in <Text>");
  },

  shouldSetTextContent(type: string): boolean {
    return type === "text";
  },

  appendInitialChild(parent: Instance, child: Instance) {
    parent.children.push(child);
    child.parent = parent;
  },

  finalizeInitialChildren(): boolean {
    return false;
  },

  commitUpdate(
    instance: Instance,
    _type: string,
    oldProps: AnyProps,
    newProps: AnyProps
  ) {
    const b = instance.bridge;
    const prevProps = instance.props;
    instance.props = newProps;
    b.propsById[instance.view].set(instance.id, newProps);
    const serialized = serializeProps(
      instance.type,
      newProps,
      instance.hidden,
      oldProps ?? prevProps
    );
    if (pushPropsIfChanged(instance, serialized)) {
      mutated(instance.bridge, instance.view);
    }
  },

  appendChild(parent: Instance, child: Instance) {
    insert(parent, parent.id, child, null);
  },

  appendChildToContainer(container: Container, child: Instance) {
    insert(container, CONTAINER_NODE_ID, child, null);
  },

  insertBefore(parent: Instance, child: Instance, before: Instance) {
    insert(parent, parent.id, child, before);
  },

  insertInContainerBefore(container: Container, child: Instance, before: Instance) {
    insert(container, CONTAINER_NODE_ID, child, before);
  },

  removeChild(_parent: Instance, child: Instance) {
    remove(child);
  },

  removeChildFromContainer(_container: Container, child: Instance) {
    remove(child);
  },

  clearContainer(container: Container) {
    container.children = [];
    container.bridge.push(container.view, { op: "clear", id: CONTAINER_NODE_ID });
    mutated(container.bridge, container.view);
  },

  detachDeletedInstance(instance: Instance) {
    const b = instance.bridge;
    b.propsById[instance.view].delete(instance.id);
    b.seenChanges[instance.view].delete(instance.id);
    b.push(instance.view, { op: "forget", id: instance.id });
  },

  hideInstance(instance: Instance) {
    instance.hidden = true;
    const serialized = serializeProps(instance.type, instance.props, true, instance.props);
    if (pushPropsIfChanged(instance, serialized)) {
      mutated(instance.bridge, instance.view);
    }
  },

  unhideInstance(instance: Instance, props: AnyProps) {
    const prevProps = instance.props;
    instance.hidden = false;
    instance.props = props;
    const serialized = serializeProps(instance.type, props, false, prevProps);
    if (pushPropsIfChanged(instance, serialized)) {
      mutated(instance.bridge, instance.view);
    }
  },

  hideTextInstance() {},
  unhideTextInstance() {},
  commitTextUpdate() {},
  resetTextContent() {},
  commitMount() {},

  getRootHostContext(): HostContext {
    return HOST_CONTEXT;
  },

  getChildHostContext(parentContext: HostContext): HostContext {
    return parentContext;
  },

  getPublicInstance(instance: Instance) {
    const type = instance.type;
    return {
      id: instance.id,
      focus: () => {
        if (type !== "input") return;
        const b = instance.bridge;
        b.push(instance.view, { op: "focus", id: instance.id });
        b.flush();
      },
      blur: () => {
        if (type !== "input") return;
        const b = instance.bridge;
        b.push(instance.view, { op: "blur", id: instance.id });
        b.flush();
      },
      scrollTo: (offset: number, smooth = false, reveal = false, axis: ScrollAxis = "y") => {
        const b = instance.bridge;
        b.push(instance.view, { op: "scrollTo", id: instance.id, offset, smooth, reveal, axis });
        b.flush();
      },
      scrollBy: (delta: number, reveal = false, axis: ScrollAxis = "y") => {
        const b = instance.bridge;
        b.push(instance.view, { op: "scrollBy", id: instance.id, delta, reveal, axis });
        b.flush();
      },
      scrollIntoView: (smooth = false, reveal = false, align: ScrollAlign = "start") => {
        const b = instance.bridge;
        b.push(instance.view, { op: "scrollIntoView", id: instance.id, smooth, reveal, align });
        b.flush();
      },
      splice: (start: number, end: number, text: string) => {
        if (type !== "input") return;
        const b = instance.bridge;
        b.push(instance.view, { op: "inputSplice", id: instance.id, start, end, text });
        b.flush();
      },
      selectAll: () => {
        if (type !== "input") return;
        const b = instance.bridge;
        b.push(instance.view, { op: "inputSelectAll", id: instance.id });
        b.flush();
      },
      addMark: (mark: number, offset?: number) => {
        if (type !== "input") return;
        const b = instance.bridge;
        b.push(instance.view, { op: "insertMark", id: instance.id, mark, offset });
        b.flush();
      },
      removeMark: (mark: number) => {
        if (type !== "input") return;
        const b = instance.bridge;
        b.push(instance.view, { op: "removeMark", id: instance.id, mark });
        b.flush();
      },
      toImage: () => instance.bridge.renderNode(instance.view, instance.id),
    };
  },

  prepareForCommit(): null {
    return null;
  },

  resetAfterCommit(container: Container) {
    container.bridge.commit(container.view);
  },

  preparePortalMount() {},

  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,

  setCurrentUpdatePriority(priority: number) {
    currentUpdatePriority = priority;
  },

  getCurrentUpdatePriority(): number {
    return currentUpdatePriority;
  },

  resolveUpdatePriority(): number {
    return currentUpdatePriority === NoEventPriority ? DefaultEventPriority : currentUpdatePriority;
  },

  shouldAttemptEagerTransition(): boolean {
    return false;
  },

  trackSchedulerEvent() {},

  resolveEventType(): null {
    return null;
  },

  resolveEventTimeStamp(): number {
    return -1.1;
  },

  requestPostPaintCallback() {},

  maySuspendCommit(): boolean {
    return false;
  },

  maySuspendCommitOnUpdate(): boolean {
    return false;
  },

  maySuspendCommitInSyncRender(): boolean {
    return false;
  },

  preloadInstance(): boolean {
    return true;
  },

  startSuspendingCommit() {},

  suspendInstance() {},

  waitForCommitToBeReady(): null {
    return null;
  },

  NotPendingTransition: null,

  HostTransitionContext: createContext<unknown>(null),

  resetFormInstance() {},

  getInstanceFromNode(): null {
    return null;
  },

  getInstanceFromScope(): null {
    return null;
  },

  prepareScopeUpdate() {},
  beforeActiveInstanceBlur() {},
  afterActiveInstanceBlur() {},
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const reconciler = Reconciler(hostConfig as any);
