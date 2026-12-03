/** A raster in construction (side-view) space: 2D strokes and regions are
 * drawn here once, then read on the body through the surface grid's side
 * mapping (Body3D.toSide), so they land exactly where the drawing puts them. */
import type { Point, Polyline } from '../../fishdraw.ts';
import { blur } from '../raster.ts';

export interface Box { x0: number; y0: number; x1: number; y1: number }

export class SideRaster {
  readonly x0: number; readonly y0: number; readonly cell: number;
  readonly W: number; readonly H: number;
  data: Float32Array;

  constructor(box: Box, cell: number, pad = 0) {
    this.cell = cell;
    this.x0 = box.x0 - pad; this.y0 = box.y0 - pad;
    this.W = Math.max(2, Math.ceil((box.x1 - box.x0 + 2 * pad) / cell) + 1);
    this.H = Math.max(2, Math.ceil((box.y1 - box.y0 + 2 * pad) / cell) + 1);
    this.data = new Float32Array(this.W * this.H);
  }

  /** A soft capsule chain (max-combined): full `value` within `radius·(1−soft)`, fading to 0 at `radius`. */
  stroke(poly: readonly Point[], radius: number, value = 1, soft = 0.5) {
    if (!poly.length) return;
    const { cell, W, H, data } = this;
    const r = Math.max(radius, cell * 0.5);
    const inner = r * (1 - soft);
    const seg = (ax: number, ay: number, bx: number, by: number) => {
      const minX = Math.max(0, Math.floor((Math.min(ax, bx) - r - this.x0) / cell));
      const maxX = Math.min(W - 1, Math.ceil((Math.max(ax, bx) + r - this.x0) / cell));
      const minY = Math.max(0, Math.floor((Math.min(ay, by) - r - this.y0) / cell));
      const maxY = Math.min(H - 1, Math.ceil((Math.max(ay, by) + r - this.y0) / cell));
      const dx = bx - ax, dy = by - ay, ll = dx * dx + dy * dy;
      for (let gy = minY; gy <= maxY; gy++) {
        const py = this.y0 + gy * cell;
        for (let gx = minX; gx <= maxX; gx++) {
          const px = this.x0 + gx * cell;
          let t = ll > 0 ? ((px - ax) * dx + (py - ay) * dy) / ll : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = px - ax - dx * t, ey = py - ay - dy * t;
          const d2 = ex * ex + ey * ey;
          if (d2 >= r * r) continue;
          const d = Math.sqrt(d2);
          let w = d <= inner ? 1 : (r - d) / (r - inner);
          w = w * w * (3 - 2 * w) * value;
          const i = gy * W + gx;
          if (w > data[i]) data[i] = w;
        }
      }
    };
    if (poly.length === 1) seg(poly[0][0], poly[0][1], poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i++) seg(poly[i - 1][0], poly[i - 1][1], poly[i][0], poly[i][1]);
  }

  /** Fills a closed polygon (even-odd), max-combined with `value`. */
  fill(poly: readonly Point[], value = 1) {
    if (poly.length < 3) return;
    const { cell, W, H, data } = this;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    const gx0 = Math.max(0, Math.floor((minX - this.x0) / cell)), gx1 = Math.min(W - 1, Math.ceil((maxX - this.x0) / cell));
    const gy0 = Math.max(0, Math.floor((minY - this.y0) / cell)), gy1 = Math.min(H - 1, Math.ceil((maxY - this.y0) / cell));
    const n = poly.length;
    for (let gy = gy0; gy <= gy1; gy++) {
      const py = this.y0 + gy * cell;
      for (let gx = gx0; gx <= gx1; gx++) {
        const px = this.x0 + gx * cell;
        let inside = false;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const [xi, yi] = poly[i], [xj, yj] = poly[j];
          if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
        }
        const k = gy * W + gx;
        if (inside && value > data[k]) data[k] = value;
      }
    }
  }

  /** Gaussian-ish blur with a radius in construction units. */
  blur(radius: number, radiusY = radius) {
    const r = radius / this.cell, ry = radiusY / this.cell;
    if (r < 0.5 && ry < 0.5) return;
    this.data = blur({ width: this.W, height: this.H, data: this.data }, r, ry).data;
  }

  /** Euclidean-ish distance (construction units, 8-neighbour chamfer) from
   * every cell to the nearest cell whose value is at least `level`. */
  distance(level = 0.5): Float32Array {
    const { W, H, data, cell } = this;
    const d = new Float32Array(W * H);
    const INF = 1e9, a = cell, b = cell * Math.SQRT2;
    for (let i = 0; i < d.length; i++) d[i] = data[i] >= level ? 0 : INF;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + a);
      if (y > 0) {
        v = Math.min(v, d[i - W] + a);
        if (x > 0) v = Math.min(v, d[i - W - 1] + b);
        if (x < W - 1) v = Math.min(v, d[i - W + 1] + b);
      }
      d[i] = v;
    }
    for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      let v = d[i];
      if (x < W - 1) v = Math.min(v, d[i + 1] + a);
      if (y < H - 1) {
        v = Math.min(v, d[i + W] + a);
        if (x < W - 1) v = Math.min(v, d[i + W + 1] + b);
        if (x > 0) v = Math.min(v, d[i + W - 1] + b);
      }
      d[i] = v;
    }
    return d;
  }

  /** Cell centre in construction space. */
  at(i: number): [number, number] {
    return [this.x0 + (i % this.W) * this.cell, this.y0 + Math.floor(i / this.W) * this.cell];
  }

  map(fn: (v: number) => number) {
    for (let i = 0; i < this.data.length; i++) this.data[i] = fn(this.data[i]);
  }

  /** Bilinear; 0 outside. */
  sample(x: number, y: number): number {
    const fx = (x - this.x0) / this.cell, fy = (y - this.y0) / this.cell;
    if (!(fx >= 0 && fy >= 0 && fx < this.W - 1 && fy < this.H - 1)) return 0;
    const i = fx | 0, j = fy | 0, tx = fx - i, ty = fy - j;
    const o = j * this.W + i, d = this.data;
    return (d[o] * (1 - tx) + d[o + 1] * tx) * (1 - ty) + (d[o + this.W] * (1 - tx) + d[o + this.W + 1] * tx) * ty;
  }
}

export function boxOf(polys: readonly Polyline[]): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of polys) for (const [x, y] of p) {
    if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
  }
  if (!Number.isFinite(b.x0)) return { x0: 0, y0: 0, x1: 1, y1: 1 };
  return b;
}

export function distanceToPolyline(p: Point, line: readonly Point[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i];
    const dx = bx - ax, dy = by - ay, ll = dx * dx + dy * dy;
    let t = ll > 0 ? ((p[0] - ax) * dx + (p[1] - ay) * dy) / ll : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = p[0] - ax - dx * t, ey = p[1] - ay - dy * t;
    const d = Math.sqrt(ex * ex + ey * ey);
    if (d < best) best = d;
  }
  if (line.length === 1) best = Math.hypot(p[0] - line[0][0], p[1] - line[0][1]);
  return best;
}
