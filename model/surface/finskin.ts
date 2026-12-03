/** Modest fin-membrane relief in the shared fin atlas: fine striations running
 * base → tip (the collagen fibres and the rays' lepidotrichia showing through
 * the membrane), faint transverse wrinkles, and a smooth thinning margin.
 * Adipose fins get fleshy skin micro-relief instead. Fin UV: local u along the
 * base, v base → tip (plan §16 finAtlas).
 *
 * With fins.ts's `fins.layout` (ray positions in atlas u, the membrane's free
 * edge, joint spacing), the relief follows the real rays: a raised ridge on
 * each ray with segment joints on soft rays and the split in their outer
 * third, a slight sag of membrane between rays with fibres parallel to them,
 * and the margin fade at the true membrane edge (spiny webs end below v = 1). */
import type { FinAtlasEntry } from '../types.ts';
import type { FinPaintLayout } from '../fins.ts';
import { createField, type Field, type Metric } from '../raster.ts';
import type { TextureMap } from '../types.ts';
import { TAU, bandLimit, clamp, smoothstep, vnoise2 } from './common.ts';

export interface FinSkin {
  height: Field;
  cavity: Field;
  roughness: Field;
  metric: Metric;
  /** Tangent-space normal map (raster.heightToNormal convention), per atlas rect. */
  normal(): TextureMap;
}

/** Where a ridge meets the membrane (the crease at its foot), 0..1. */
const ridgeEdge = (r: number) => 4 * r * (1 - r);

const arc = (line: readonly (readonly number[])[]) => {
  let L = 0;
  for (let i = 1; i < line.length; i++) {
    const dx = line[i][0] - line[i - 1][0], dy = line[i][1] - line[i - 1][1];
    if (Number.isFinite(dx) && Number.isFinite(dy)) L += Math.hypot(dx, dy);
  }
  return L;
};

/** Interpolates a by-u table at u (clamped at the ends). */
function edgeAt(edge: readonly { u: number; v: number }[], u: number): number {
  if (!edge.length) return 1;
  if (u <= edge[0].u) return edge[0].v;
  for (let i = 1; i < edge.length; i++) {
    if (u <= edge[i].u) {
      const a = edge[i - 1], b = edge[i];
      return b.u - a.u > 1e-9 ? a.v + (b.v - a.v) * (u - a.u) / (b.u - a.u) : Math.max(a.v, b.v);
    }
  }
  return edge[edge.length - 1].v;
}

export function finSkin(atlas: readonly FinAtlasEntry[], size: number, relief: number, seed: number,
  layouts: readonly FinPaintLayout[] = []): FinSkin {
  const height = createField(size, size), cavity = createField(size, size, 1), roughness = createField(size, size);
  const metrics: { rect: FinAtlasEntry['rect']; du: number; dv: number }[] = [];
  for (const entry of atlas) {
    const { fin, rect } = entry;
    const baseLen = Math.max(1, arc(fin.base));
    let rayLen = 0, nr = 0;
    for (const r of fin.rays ?? []) { const l = arc(r); if (l > 0) { rayLen += l; nr++; } }
    if (nr) rayLen /= nr;
    else if (fin.margin?.length && fin.base.length) {
      const c = (pts: readonly (readonly number[])[]) => pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length], [0, 0]);
      const a = c(fin.base), b = c(fin.margin);
      rayLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    rayLen = Math.max(1, rayLen);
    const du = baseLen / Math.max(1e-6, rect.u1 - rect.u0), dv = rayLen / Math.max(1e-6, rect.v1 - rect.v0);
    metrics.push({ rect, du, dv });
    const fleshy = fin.kind === 'adipose' || fin.texture === 'adipose';
    const x0 = Math.max(0, Math.floor(rect.u0 * size)), x1 = Math.min(size - 1, Math.ceil(rect.u1 * size));
    const y0 = Math.max(0, Math.floor(rect.v0 * size)), y1 = Math.min(size - 1, Math.ceil(rect.v1 * size));
    const texel = Math.max(baseLen / ((x1 - x0 + 1) || 1), rayLen / ((y1 - y0 + 1) || 1));
    const bFlesh = bandLimit(1.6, texel);
    const layout = layouts.find(l => l.index === entry.index);
    if (!fleshy && layout && layout.rays.length > 1) raysRelief(entry, layout, fin.margin?.length ? arc(fin.margin) : baseLen, baseLen, x0, x1, y0, y1, texel);
    else for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const along = ((y + 0.5) / size - rect.v0) / (rect.v1 - rect.v0) * rayLen, across = ((x + 0.5) / size - rect.u0) / (rect.u1 - rect.u0) * baseLen;
      height.data[y * size + x] = 0.05 * relief * bFlesh * (vnoise2(seed + 3 + entry.index, across / 1.6, along / 1.6) - 0.5);
    }
  }
  /** Relief that follows fins.ts's rays (see the file comment). */
  function raysRelief(entry: FinAtlasEntry, layout: FinPaintLayout, marginLen: number, baseLen: number,
    x0: number, x1: number, y0: number, y1: number, texel: number) {
    const { rect } = entry;
    const rays = [...layout.rays].sort((a, b) => a.u - b.u);
    const nr = rays.length;
    const spiny = layout.texture === 'spiny';
    const ampRay = 0.23 * relief * (spiny ? 1.4 : 1);
    const ampFibre = relief * 0.025;
    const sag = relief * 0.05;
    const joint = layout.joint;
    const bJoint = bandLimit(joint, texel, 1.6, 3.2);
    for (let x = x0; x <= x1; x++) {
      const lu = clamp(((x + 0.5) / size - rect.u0) / (rect.u1 - rect.u0), 0, 1);
      let k = 0;
      while (k < nr - 2 && rays[k + 1].u <= lu) k++;
      const ra = rays[k], rb = rays[k + 1];
      const gapU = Math.max(1e-6, rb.u - ra.u);
      const t = clamp((lu - ra.u) / gapU, 0, 1);
      const edgeV = edgeAt(layout.edge, lu);
      for (let y = y0; y <= y1; y++) {
        const lv = clamp(((y + 0.5) / size - rect.v0) / (rect.v1 - rect.v0), 0, 1);
        const i = y * size + x;
        // World width of the fan across the fin at this height, and of this gap.
        const span = baseLen * (1 - lv) + marginLen * lv;
        const gapW = Math.max(0.2, gapU * span);
        const rayW = Math.max((spiny ? 0.7 : 0.42) * (1 - 0.35 * lv), 1.1 * texel);
        let ridge = 0;
        const ridgeAt = (dWorld: number, w: number) => {
          const q = dWorld / w;
          return q < 1 ? 0.5 + 0.5 * Math.cos(Math.PI * q) : 0;
        };
        for (const [r, dU] of [[ra, t * gapU], [rb, (1 - t) * gapU]] as const) {
          const along = lv * r.length;
          let h = 0;
          if (r.branch && lv > 0.6) {
            // The soft ray splits in two, the daughters drifting apart toward the tip.
            const g = 0.03 + 0.25 * clamp((lv - 0.62) / 0.38, 0, 1) ** 1.2;
            const off = g * gapU / 3 * span;
            const d = dU * span;
            h = Math.max(ridgeAt(Math.abs(d - off), rayW * 0.8), ridgeAt(d + off, rayW * 0.8)) * 0.8;
          } else {
            h = ridgeAt(dU * span, rayW);
          }
          if (h > 0 && r.kind === 'soft' && lv > 0.12 && bJoint > 0) {
            // Segment joints: a fine groove every `joint` along the ray.
            const ph = along / joint;
            h *= 1 - 0.55 * bJoint * Math.max(0, Math.cos(TAU * ph)) ** 16;
          }
          ridge = Math.max(ridge, h);
        }
        const inMembrane = lv <= edgeV + 1e-3;
        const fade = inMembrane ? 1 - smoothstep(Math.max(0, edgeV - 0.12), edgeV, lv) * 0.6 : 0;
        // Membrane sags between rays and carries fine fibres parallel to them.
        const fibres = bandLimit(gapW / 4, texel) * (0.5 + 0.5 * Math.cos(TAU * t * 4));
        const wrinkle = vnoise2(seed + 9 + entry.index, lu * span / 3.5, lv * 40 / 0.9) - 0.5;
        const membrane = inMembrane
          ? -sag * Math.sin(Math.PI * t) * smoothstep(0, 0.1, lv) + ampFibre * (fibres + 0.4 * wrinkle) * fade
          : 0;
        height.data[i] = ampRay * ridge + membrane;
        cavity.data[i] = 1 - Math.min(0.35, relief * 0.5) * (inMembrane ? smoothstep(0.15, 0.6, ridgeEdge(ridge)) : 0);
        roughness.data[i] = -0.06 * ridge + 0.05 * (1 - ridge);
      }
    }
  }

  // Metric lookup: which atlas rect a uv falls in.
  let last = metrics[0];
  const inside = (m: typeof last, u: number, v: number) => u >= m.rect.u0 && u <= m.rect.u1 && v >= m.rect.v0 && v <= m.rect.v1;
  const metric: Metric = (u, v) => {
    if (last && inside(last, u, v)) return [last.du, last.dv];
    for (const m of metrics) if (inside(m, u, v)) { last = m; return [m.du, m.dv]; }
    return [size, size];
  };
  const normal = (): TextureMap => {
    const out = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < size * size; i++) { out[i * 4] = 128; out[i * 4 + 1] = 128; out[i * 4 + 2] = 255; out[i * 4 + 3] = 255; }
    const d = height.data;
    for (const m of metrics) {
      const x0 = Math.max(0, Math.floor(m.rect.u0 * size)), x1 = Math.min(size - 1, Math.ceil(m.rect.u1 * size));
      const y0 = Math.max(0, Math.floor(m.rect.v0 * size)), y1 = Math.min(size - 1, Math.ceil(m.rect.v1 * size));
      const wx = 2 / size * m.du, wy = 2 / size * m.dv;
      for (let y = y0; y <= y1; y++) {
        const ym = Math.max(y0, y - 1) * size, yp = Math.min(y1, y + 1) * size, row = y * size;
        const ky = (Math.min(y1, y + 1) - Math.max(y0, y - 1)) / 2 || 1;
        for (let x = x0; x <= x1; x++) {
          const kx = (Math.min(x1, x + 1) - Math.max(x0, x - 1)) / 2 || 1;
          const gx = (d[row + Math.min(x1, x + 1)] - d[row + Math.max(x0, x - 1)]) / (wx * kx);
          const gy = (d[yp + x] - d[ym + x]) / (wy * ky);
          const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
          const o = (row + x) * 4;
          out[o] = Math.round((-gx * inv * 0.5 + 0.5) * 255);
          out[o + 1] = Math.round((-gy * inv * 0.5 + 0.5) * 255);
          out[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
        }
      }
    }
    return { width: size, height: size, data: out, colorSpace: 'linear' };
  };
  return { height, cavity, roughness, metric, normal };
}
