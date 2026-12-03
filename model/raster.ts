/** UV-space raster utilities for surface/ and paint/.
 *
 * Convention: texel (x, y) of a W×H field is centred at
 * `u = (x + 0.5) / W`, `v = (y + 0.5) / H`, row-major, row 0 at v ≈ 0
 * (three.js DataTexture with flipY = false reads it the same way; glTF export
 * must flip v). Fields wrap in v (around the girth) and clamp in u (along the
 * body) unless a function says otherwise. */
import type { TextureMap } from './types.ts';

export interface Field { width: number; height: number; data: Float32Array }
export type RGBA = [number, number, number, number];
/** World length per unit u and per unit v at a point. */
export type Metric = (u: number, v: number) => [number, number];
export type SplatOp = 'max' | 'min' | 'add' | 'set' | 'over';

const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
const wrap = (i: number, n: number) => ((i % n) + n) % n;

export function createField(width: number, height: number, fill = 0): Field {
  const data = new Float32Array(width * height);
  if (fill) data.fill(fill);
  return { width, height, data };
}

/** Bilinear sample: clamps in u, wraps in v. */
export function sampleField(f: Field, u: number, v: number): number {
  const { width: W, height: H, data } = f;
  let x = u * W - 0.5;
  const y = v * H - 0.5;
  x = Math.min(W - 1, Math.max(0, x));
  const x0 = Math.min(W - 2, Math.floor(x)), fx = W > 1 ? x - x0 : 0;
  const yf = Math.floor(y), fy = y - yf;
  const y0 = wrap(yf, H), y1 = wrap(yf + 1, H);
  const xa = Math.max(0, x0), xb = Math.min(W - 1, x0 + 1);
  const a = data[y0 * W + xa] * (1 - fx) + data[y0 * W + xb] * fx;
  const b = data[y1 * W + xa] * (1 - fx) + data[y1 * W + xb] * fx;
  return a * (1 - fy) + b * fy;
}

function apply(data: Float32Array, i: number, value: number, weight: number, op: SplatOp) {
  if (weight <= 0) return;
  switch (op) {
    case 'max': data[i] = Math.max(data[i], value * weight); break;
    case 'min': data[i] += (Math.min(data[i], value) - data[i]) * weight; break;
    case 'add': data[i] += value * weight; break;
    case 'set': if (weight >= 0.5) data[i] = value; break;
    case 'over': data[i] = data[i] * (1 - weight) + value * weight; break;
  }
}

/** Visit texels inside an axis-aligned ellipse around (u, v) with UV radii
 * (ru, rv), handing the normalised distance d (0 centre, 1 edge). */
function visitEllipse(f: Field, u: number, v: number, ru: number, rv: number, visit: (i: number, d: number) => void) {
  const { width: W, height: H } = f;
  const rx = Math.max(ru * W, 0.5), ry = Math.max(rv * H, 0.5);
  const cx = u * W - 0.5, cy = v * H - 0.5;
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(W - 1, Math.ceil(cx + rx));
  const y0 = Math.floor(cy - ry), y1 = Math.ceil(cy + ry);
  if (y1 - y0 >= H) {
    // Wider than the whole girth: visit each row once.
    for (let y = 0; y < H; y++) for (let x = x0; x <= x1; x++) {
      let dy = Math.abs(y - cy) % H; dy = Math.min(dy, H - dy);
      const d = Math.hypot((x - cx) / rx, dy / ry);
      if (d <= 1) visit(y * W + x, d);
    }
    return;
  }
  for (let y = y0; y <= y1; y++) {
    const row = wrap(y, H) * W;
    const dy = (y - cy) / ry;
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot((x - cx) / rx, dy);
      if (d <= 1) visit(row + x, d);
    }
  }
}

/** A disc (ellipse in UV) with a soft edge: `softness` is the fraction of the
 * radius used for the falloff. */
export function splatDisc(f: Field, u: number, v: number, ru: number, rv: number, value = 1, op: SplatOp = 'max', softness = 0.3) {
  const s = Math.max(1e-6, softness);
  visitEllipse(f, u, v, ru, rv, (i, d) => {
    const w = d < 1 - s ? 1 : clamp01((1 - d) / s);
    apply(f.data, i, value, w * w * (3 - 2 * w), op);
  });
}

/** A gaussian bump with UV sigmas; cut off at 3σ. */
export function splatGaussian(f: Field, u: number, v: number, su: number, sv: number, amplitude = 1, op: SplatOp = 'add') {
  visitEllipse(f, u, v, su * 3, sv * 3, (i, d) => apply(f.data, i, amplitude, Math.exp(-4.5 * d * d), op));
}

/** Separable blur (three box passes ≈ gaussian), radii in texels. Wraps in v, clamps in u. */
export function blur(f: Field, rx: number, ry = rx): Field {
  const { width: W, height: H } = f;
  let src = f.data.slice();
  let dst = new Float32Array(W * H);
  const passX = (r: number) => {
    if (r < 1) return;
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[row + Math.min(W - 1, Math.max(0, k))];
      for (let x = 0; x < W; x++) {
        dst[row + x] = acc / (2 * r + 1);
        acc += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    [src, dst] = [dst, src];
  };
  const passY = (r: number) => {
    if (r < 1) return;
    // Row-major with one running sum per column (same additions in the same
    // order as a column-by-column pass, but cache-friendly).
    const acc = new Float64Array(W);
    for (let k = -r; k <= r; k++) { const o = wrap(k, H) * W; for (let x = 0; x < W; x++) acc[x] += src[o + x]; }
    const div = 2 * r + 1;
    for (let y = 0; y < H; y++) {
      const row = y * W, add = wrap(y + r + 1, H) * W, sub = wrap(y - r, H) * W;
      for (let x = 0; x < W; x++) {
        dst[row + x] = acc[x] / div;
        acc[x] += src[add + x] - src[sub + x];
      }
    }
    [src, dst] = [dst, src];
  };
  const bx = Math.max(0, Math.round(rx / Math.sqrt(3))), by = Math.max(0, Math.round(ry / Math.sqrt(3)));
  for (let i = 0; i < 3; i++) { passX(bx); passY(by); }
  return { width: W, height: H, data: src };
}

/** Sample a metric function on a coarse grid once, then interpolate: per-texel
 * calls into Body3D would be far too slow at 2048×1024. */
export function metricGrid(metric: Metric, cols = 64, rows = 32): Metric {
  const du = new Float32Array(cols * rows), dv = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const [a, b] = metric((x + 0.5) / cols, (y + 0.5) / rows);
    du[y * cols + x] = Number.isFinite(a) ? a : 1;
    dv[y * cols + x] = Number.isFinite(b) ? b : 1;
  }
  const fu: Field = { width: cols, height: rows, data: du };
  const fv: Field = { width: cols, height: rows, data: dv };
  return (u, v) => [sampleField(fu, u, v), sampleField(fv, u, v)];
}

/** Height (world units) → tangent-space normal map (linear). Tangent = +u,
 * bitangent = +v (MeshData tangent convention). `metric` gives world length per
 * unit u/v so slopes are metric-true; pass a `metricGrid` for big maps. */
export function heightToNormal(height: Field, metric: Metric | [number, number], strength = 1): TextureMap {
  const { width: W, height: H, data } = height;
  const out = new Uint8ClampedArray(W * H * 4);
  const m: Metric = typeof metric === 'function' ? metric : () => metric;
  for (let y = 0; y < H; y++) {
    const ym = wrap(y - 1, H) * W, yp = wrap(y + 1, H) * W, row = y * W;
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++) {
      const [du, dv] = m((x + 0.5) / W, v);
      const xm = Math.max(0, x - 1), xp = Math.min(W - 1, x + 1);
      const wx = Math.max(1e-9, (xp - xm) / W * du);
      const wy = Math.max(1e-9, 2 / H * dv);
      const gx = (data[row + xp] - data[row + xm]) / wx * strength;
      const gy = (data[yp + x] - data[ym + x]) / wy * strength;
      const inv = 1 / Math.hypot(gx, gy, 1);
      const o = (row + x) * 4;
      out[o] = Math.round((-gx * inv * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((-gy * inv * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      out[o + 3] = 255;
    }
  }
  return { width: W, height: H, data: out, colorSpace: 'linear' };
}

export function mapField(f: Field, fn: (value: number, u: number, v: number) => number): Field {
  const out = createField(f.width, f.height);
  for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) {
    const i = y * f.width + x;
    out.data[i] = fn(f.data[i], (x + 0.5) / f.width, (y + 0.5) / f.height);
  }
  return out;
}

// ---- colour compositing -------------------------------------------------

export function srgbToLinear(c: number) { return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
export function linearToSrgb(c: number) { return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055; }

/** '#rrggbb' (or '#rgb') → linear RGBA. */
export function hexToLinear(hex: string, alpha = 1): RGBA {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [0, 0, 0, alpha];
  return [srgbToLinear(((n >> 16) & 255) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255), alpha];
}

