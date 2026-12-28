import type { Surface } from "./react";
import type { ViewEntry, ViewRegistry } from "./registry";
import type { Page as ViewHost } from "./web/page";
import type { WebViewProps } from "./webview";

export interface PageSurfaces {
  page: Surface;
  popup: Surface;
  devtools: Surface;
}

export interface SharedView {
  readonly entry: ViewEntry;
  props(): WebViewProps;
  attach(host: ViewHost, surfaces: PageSurfaces): void;
  detach(): void;
}

const LAYOUT_FRAMES = 60;

export function laidOutScript(width: number, height: number) {
  return `new Promise((done) => {
    let frames = 0;
    const check = () => {
      const ratio = devicePixelRatio;
      const fits = Math.abs(innerWidth * ratio - ${width}) <= ratio + 1 && Math.abs(innerHeight * ratio - ${height}) <= ratio + 1;
      if (fits || ++frames > ${LAYOUT_FRAMES}) requestAnimationFrame(() => done(true));
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  })`;
}

export class SharedPage {
  private readonly views: SharedView[] = [];
  private holder: SharedView | null = null;
  private focused = false;
  private closed = false;

  constructor(
    private readonly registry: ViewRegistry,
    private readonly id: string,
    readonly host: ViewHost,
    readonly surfaces: PageSurfaces,
    readonly renderScale: number,
    private readonly held: (props: () => WebViewProps) => void,
  ) {}

  join(view: SharedView) {
    this.views.push(view);
    this.settle();
    if (this.holder !== view) view.detach();
  }

  leave(view: SharedView) {
    const at = this.views.indexOf(view);
    if (at < 0) return;
    this.views.splice(at, 1);
    if (this.holder === view) this.release();
    queueMicrotask(() => this.settle());
  }

  settle() {
    if (this.closed) return;
    const next = [...this.views].reverse().find((view) => !view.props().hidden) ?? this.views.at(-1);
    if (!next) return this.close();
    if (next === this.holder) return;
    this.release();
    this.holder = next;
    this.held(next.props);
    next.attach(this.host, this.surfaces);
    if (this.focused && !next.props().hidden && !this.registry.focused) this.registry.focused = next.entry;
    this.focused = false;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.registry.sharedPages.get(this.id) === this) this.registry.sharedPages.delete(this.id);
    this.host.stop();
    for (const surface of Object.values(this.surfaces)) surface.close();
  }

  private release() {
    const view = this.holder;
    if (!view) return;
    this.holder = null;
    if (this.registry.focused === view.entry) {
      this.focused = true;
      this.registry.focused = null;
    }
    view.detach();
  }
}
