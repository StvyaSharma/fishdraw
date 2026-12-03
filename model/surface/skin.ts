/** The body's skin in UV (u = s, v = θ/2π): scales laid one over another,
 * hindmost first, then the pores and, on naked skin, the muscle chevrons. Every
 * height is in proportion to `skin.relief`. */
import type { Body3D } from '../frame3d.ts';
import { createField, splatGaussian, type Field } from '../raster.ts';
import type { BodyGrid } from './grid.ts';
import { Cover, scaleStrength } from './cover.ts';
import { lateralLine } from './lateral.ts';
import { pores } from './pores.ts';
import { placeScales, type Placed } from './scales.ts';
import type { Finish, Scale, SkinType } from './types.ts';
import { TAU, bandLimit, clamp01, gauss, hash3, hashMore, mix, smoothstep } from './common.ts';

export interface SkinFields {
  /** World units. */
  height: Field;
  cavity: Field;
  /** Roughness and coat of the dry skin. */
  roughness: Field;
  coat: Field;
  /** 0..1 band along each scale's free edge. */
  scaleEdge: Field;
  /** A random 0..1 per scale; 0.5 on bare skin. */
  scaleId: Field;
}

export interface SkinInput { type: SkinType; scaleScale: number; relief: number; headTexture: number; seed: number; /** Skin with nothing on it: under the scutes. */ bare?: (s: number, theta: number) => boolean }

export function bodySkin(body: Body3D, grid: BodyGrid, { type, scaleScale, relief, headTexture, seed, bare }: SkinInput): SkinFields {
  const { W, H } = grid, { scale } = type;
  const f: SkinFields = {
    height: createField(W, H), cavity: createField(W, H, 1), roughness: createField(W, H), coat: createField(W, H),
    scaleEdge: createField(W, H), scaleId: createField(W, H, 0.5),
  };
  const cover = new Cover(body, scale);
  const lateral = lateralLine(body);
  const unit = scaleScale * Math.sqrt((grid.along[W - 1] - grid.along[grid.colAt(body.sGill)]) * grid.maxGirth / 2);
  let placed: Placed[] = [];
  if (scale) {
    const outline = outlineOf(scale);
    placed = placeScales(body, grid, cover, scale, scale.size * unit, lateral).filter(p => !bare?.(p.s, p.theta));
    placed.forEach((p, k) => drawScale(f, grid, scale, outline, p, relief, hash3(seed, k, 77)));
  }
  if (type.myosepta) drawMyosepta(f, grid, cover, type.myosepta * relief, 0.07 * unit, seed);
  const bone = headTexture / 60;
  drawOpercle(f, body, grid, bone, relief);
  for (const p of pores(body, lateral, placed, Math.sqrt(bone))) {
    const x = grid.colAt(p.s), ru = p.r / grid.ds[x], rv = p.r / grid.girth[x];
    splatGaussian(f.height, p.s, p.theta / TAU, ru, rv, -0.4 * relief * p.r);
    splatGaussian(f.cavity, p.s, p.theta / TAU, ru, rv, -0.5 * relief);
  }
  finishSkin(f, grid, type.finish);
  return f;
}

/** Steps of an outline table. */
const N = 256;

interface Outline { edge: Float32Array; cos: Float32Array }

/** The scale's free edge by |y| / half-width, and the cosine of its slope (for edge distances). */
function outlineOf(scale: Scale): Outline {
  const edge = Float32Array.from({ length: N + 1 }, (_, k) => scale.edge(k / N));
  const aspect = scale.reach * scale.pitch / (scale.width / 2), d = 4;
  const cos = edge.map((_, k) => {
    const a = Math.max(0, k - d), b = Math.min(N, k + d);
    return 1 / Math.hypot(1, aspect * (edge[a] - edge[b]) * N / (b - a));
  });
  return { edge, cos };
}

/** One scale, over whatever lies there. Its own coordinates are columns (a) and
 * rows (b) of the lattice, so it is sheared and sized as the lattice is. */
function drawScale(f: SkinFields, grid: BodyGrid, scale: Scale, { edge, cos }: Outline, p: Placed, relief: number, id: number): void {
  const { W, H } = grid, v = p.theta / TAU;
  const dx = grid.metric(p.s, v)[0] / W, dy = grid.girth[grid.colAt(p.s)] / H, texel = Math.max(dx, dy);
  // One column and one row on, in texels; then their lengths in world units.
  const px = p.column[0] * W, py = p.column[1] / TAU * H, rx = p.row[0] * W, ry = p.row[1] / TAU * H;
  const det = px * ry - py * rx, pitch = Math.hypot(px * dx, py * dy), w = Math.hypot(rx * dx, ry * dy);
  const on = scaleStrength(p.cover) * bandLimit(w * scale.width, texel, 1, 3);
  if (on <= 0 || Math.abs(det) < 1e-6) return;
  // Grains that do not touch lie loosely, in all sizes.
  const loose = Math.max(0, 1 - scale.width), size = 1 + loose * 1.6 * (hashMore(id, 1) - 0.5);
  const half = size * scale.width / 2, tip = size * scale.reach, fore = scale.plate ? tip : 1.15;
  const amp = relief * scale.step * w * on, bevel = Math.max(0.1 * w, 1.2 * texel), rim = 0.3 * w, shade = Math.max(0.1 * w, texel);
  const tilt = scale.plate ? 0 : 0.25, tiltA = tilt * (hashMore(id, 2) - 0.5) * pitch / w, tiltB = tilt * (hashMore(id, 3) - 0.5);
  const cx = p.s * W - 0.5 + loose * px * (hashMore(id, 4) - 0.5), cy = v * H - 0.5 + loose * ry * (hashMore(id, 5) - 0.5);
  const back = tip + shade / pitch, side = half + texel / w;
  const ex = Math.max(fore, back) * Math.abs(px) + side * Math.abs(rx), ey = Math.max(fore, back) * Math.abs(py) + side * Math.abs(ry);
  const x0 = Math.max(0, Math.ceil(cx - ex)), x1 = Math.min(W - 1, Math.floor(cx + ex)), y0 = Math.ceil(cy - ey), y1 = Math.floor(cy + ey);
  const height = f.height.data, cavity = f.cavity.data, rims = f.scaleEdge.data, ids = f.scaleId.data, scaled = f.roughness.data;
  for (let y = y0; y <= y1; y++) {
    const Y = y - cy, row = ((y % H + H) % H) * W;
    for (let x = x0; x <= x1; x++) {
      const X = x - cx, a = (X * ry - Y * rx) / det, b = Math.abs((Y * px - X * py) / det);
      if (a > back || a < -fore || b > side) continue;
      const t = Math.min(1, b / half), k = (t * N) | 0, e = edge[k] * tip, i = row + x;
      const d = Math.min((scale.plate ? e - Math.abs(a) : e - a) * cos[k] * pitch, (half - b) * w);
      const over = clamp01(d / texel + 0.5);
      if (over === 0) {
        // The free edge shades what lies behind it.
        if (a > 0 && d > -shade) cavity[i] *= 1 - 0.5 * relief * on * (1 + d / shade);
        continue;
      }
      const lip = smoothstep(0, bevel, d);
      let h = scale.plate ? lip : clamp01((a + fore) / (e + fore)) * (0.4 + 0.6 * lip) * (1 - 0.25 * t * t);
      h += (tiltA * a + tiltB * b) * lip;
      if (scale.keels) h *= 0.6 + 0.4 * Math.cos(Math.PI * scale.keels * b / half);
      height[i] += (amp * h - height[i]) * over;
      cavity[i] += (1 - cavity[i]) * over;
      rims[i] += (on * smoothstep(rim, 0, d) - rims[i]) * over;
      ids[i] += ((id - 0.5) * on + 0.5 - ids[i]) * over;
      scaled[i] += (on - scaled[i]) * over;
    }
  }
}

/** Muscle blocks under naked skin: chevrons pointing forward at mid-flank, a
 * furrow between one and the next, each of its own tone. */
function drawMyosepta(f: SkinFields, grid: BodyGrid, cover: Cover, depth: number, spacing: number, seed: number): void {
  const { W, H } = grid, apex = 0.42 * Math.PI;
  for (let y = 0; y < H; y++) {
    const fold = grid.fold[y], d = fold - apex, shift = 2.2 * (Math.sqrt(d * d + 0.03) - Math.sqrt(0.03)) / (d < 0 ? apex : Math.PI - apex);
    for (let x = 0, i = y * W; x < W; x++, i++) {
      const on = scaleStrength(cover.at(grid.s[x], fold)) * smoothstep(0, 0.2 * Math.PI, fold);
      if (on === 0) continue;
      const q = grid.along[x] / spacing + shift, block = Math.round(q), off = q - block, g = gauss(Math.abs(off) / 0.2) * on;
      f.height.data[i] -= 0.05 * depth * spacing * g;
      f.scaleEdge.data[i] = g;
      f.scaleId.data[i] = 0.5 + on * (hash3(seed, Math.floor(q), d < 0 ? 1 : 2) - 0.5) * smoothstep(0, 0.15, Math.abs(off));
      f.roughness.data[i] = on;
    }
  }
}

/** Growth rings of the gill cover's bone, parallel to its free edge. */
function drawOpercle(f: SkinFields, body: Body3D, grid: BodyGrid, bone: number, relief: number): void {
  const { W, H } = grid, a = body.anatomy, depth = a.headDepth, ring = 0.05 * depth;
  for (let x = grid.colAt(body.sAtX(a.eye.x)), end = grid.colAt(grid.gillMax); x <= end; x++) for (let y = 0; y < H; y++) {
    const p = body.toSide(grid.s[x], grid.theta[y]), behind = -a.behindGill(p.x, p.y);
    if (behind <= 0) continue;
    const on = smoothstep(0, 0.1 * depth, p.x - a.preopercleAt(p.y)) * smoothstep(0, ring, behind) * smoothstep(0, 0.3, a.gill.along(p.y));
    if (on <= 0) continue;
    const r = 0.5 + 0.5 * Math.cos(TAU * Math.sqrt(behind / ring * 3)), i = y * W + x;
    f.height.data[i] -= 0.03 * ring * relief * bone * on * r;
    f.scaleEdge.data[i] = Math.max(f.scaleEdge.data[i], 0.2 * Math.min(1, bone) * on * r * r);
  }
}

/** How far each texel is scaled (so far in `roughness`) → its roughness and coat. */
function finishSkin(f: SkinFields, grid: BodyGrid, { roughness, coat }: Finish): void {
  for (let y = 0, i = 0; y < grid.H; y++) {
    const belly = smoothstep(0.5, 0.9, grid.vent[y]);
    for (let x = 0; x < grid.W; x++, i++) {
      const scaled = f.roughness.data[i];
      f.roughness.data[i] = clamp01(mix(roughness.skin, roughness.scale, scaled) + roughness.belly * belly);
      f.coat.data[i] = clamp01(mix(coat.skin, coat.scale, scaled) + coat.belly * belly);
      f.cavity.data[i] = clamp01(f.cavity.data[i]);
    }
  }
}
