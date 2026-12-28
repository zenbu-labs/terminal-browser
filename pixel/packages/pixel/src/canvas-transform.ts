import type { Style } from "./react/styles";

type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };

export class CanvasTransform {
  scale = 1;
  tx = 0;
  ty = 0;

  toCanvas(point: Point): Point {
    return { x: this.tx + point.x * this.scale, y: this.ty + point.y * this.scale };
  }

  toWorld(point: Point): Point {
    return { x: (point.x - this.tx) / this.scale, y: (point.y - this.ty) / this.scale };
  }

  project(rect: Rect): Rect {
    return { ...this.toCanvas(rect), width: rect.width * this.scale, height: rect.height * this.scale };
  }

  style(rect: Rect) {
    const { x, y, width, height } = this.project(rect);
    return { position: "absolute", inset: { left: x, top: y }, width, height } satisfies Style;
  }

  zoomTo(anchor: Point, scale: number) {
    this.place(this.toWorld(anchor), anchor, scale);
  }

  place(point: Point, anchor: Point, scale = this.scale) {
    if (!Number.isFinite(scale) || scale <= 0) return;
    this.scale = scale;
    this.tx = anchor.x - point.x * scale;
    this.ty = anchor.y - point.y * scale;
  }
}
