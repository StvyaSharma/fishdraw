/** Markings traits (traits/markings.ts and the legacy pattern_type 0–4 of
 * fish_parts) as pigment on the body.
 *
 * - Ids ≥ 5 (stripes, chevrons, reticulation, rings, dark back, and any trait an
 *   extension adds) come from the drawing itself: the marking strokes are
 *   rasterised in side space as soft pigment and read on both flanks through
 *   the side mapping (the far flank is a warped mirror).
 * - The ocellus is evaluated analytically from `spec.ocellus` on both flanks.
 * - The legacy ids hide their pattern inside the scale strokes, so they are
 *   re-grown natively with the same rules: 1 blotchy dots (pattern_dot), 2 noise
 *   mottling darker on the back, 3 noise-bent vertical bars of period 30·scale,
 *   4 fine stipple thinning toward the belly. */
import type { Anatomy } from '../anatomy.ts';
import { CENTER_Y } from '../frame3d.ts';
import type { FishParams, FishSpec, Point } from '../../fishdraw.ts';
import type { Random } from '../../colour/random.ts';
import { createField, splatDisc, type Field } from '../raster.ts';
import { columnAt, sAtLength, sampleGrid, type SurfaceGrid } from './grid.ts';
import { SideRaster, boxOf } from './side.ts';
import type { StrokeGroups } from './strokes.ts';
import { smoothstep } from './colours.ts';

export function bodyBox(spec: FishSpec) {
  return boxOf([spec.body.top, spec.body.bottom, spec.head.top, spec.head.bottom]);
}

/** Marking pigment in side space: `dark` melanophore density and, for ringed
 * spots, a `pale` halo (iridophores / leucophores) under it. */
export interface MarkingFields { dark: SideRaster; pale: SideRaster | null }

/** Markings as filled pigment fields, never as pen lines (Phase D). Chromatophore
 * patterns are areas: the 2D strokes only say where the areas are.
 * - 5 stripes, 6 chevrons: each band is drawn as several parallel passes;
 *   a closing (blur, threshold, soften) fuses the passes into one filled band
 *   with soft but defined edges.
 * - 7 reticulation: the strokes are the edges of irregular polygonal cells; a
 *   distance field turns them into a continuous dark net of width ~1/4 of the
 *   cell spacing (varying a little along its length) around pale cells.
 * - 9 ringed spots: a filled dark spot in a pale halo.
 * - 10 dark back: one continuous melanophore field.
 * The ocellus (8) is analytic (`ocellusAt`). */
export function markingRaster(params: FishParams, spec: FishSpec, strokes: StrokeGroups, cell: number,
  noise: (x: number, y: number) => number = () => 0.5): MarkingFields | null {
  const id = params.pattern_type;
  if (id < 5 || id === 8 || !strokes.markings.length) return null;
  const ps = Number.isFinite(params.pattern_scale) && params.pattern_scale > 0 ? params.pattern_scale : 1;
  // The dark back is a wide soft field: a coarse raster is enough.
  const dark = new SideRaster(bodyBox(spec), id === 10 ? Math.max(cell, 0.9) : cell, 12);
  let pale: SideRaster | null = null;
  if (id === 5 || id === 6) {
    for (const poly of strokes.markings) dark.stroke(poly, 1.1, 1, 0.4);
    // Closing: passes a few units apart merge, separate bands stay apart.
    dark.blur(id === 5 ? 2.6 : 2.4);
    dark.map(v => smoothstep(0.06, 0.3, v));
    dark.blur(1.0);
  } else if (id === 7) {
    for (const poly of strokes.markings) dark.stroke(poly, Math.max(0.5, cell), 1, 0);
    const d = dark.distance(0.5);
    const spacing = 22 * ps;
    const half = 0.13 * spacing;
    for (let i = 0; i < d.length; i++) {
      const [x, y] = dark.at(i);
      // The net thickens and thins irregularly, as melanophore bands do.
      const w = half * (0.7 + 0.6 * noise(x * 0.08, y * 0.08));
      dark.data[i] = smoothstep(w + 0.9, w - 0.9, d[i]);
    }
    dark.blur(0.6);
  } else if (id === 9) {
    // Each spot is drawn as an outer and an inner ring, either of which may be
    // broken where a fin lay over it: a spot is an outermost ring that closes.
    const box = (poly: readonly Point[]) => boxOf([poly as Point[]]);
    const rings = strokes.markings.filter(poly => {
      const b = box(poly), [p, q] = [poly[0], poly[poly.length - 1]];
      return poly.length > 8 && Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.35 * Math.max(b.x1 - b.x0, b.y1 - b.y0);
    });
    const within = (a: readonly Point[], o: readonly Point[]) => {
      const p = box(a), q = box(o), cx = (p.x0 + p.x1) / 2, cy = (p.y0 + p.y1) / 2;
      return p.x1 - p.x0 < q.x1 - q.x0 && cx > q.x0 && cx < q.x1 && cy > q.y0 && cy < q.y1;
    };
    pale = new SideRaster(bodyBox(spec), cell, 12);
    for (const ring of rings) if (!rings.some(o => o !== ring && within(ring, o))) {
      const b = box(ring), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      pale.fill(ring);
      dark.fill(ring.map(([x, y]) => [cx + (x - cx) * 0.6, cy + (y - cy) * 0.6] as Point));
    }
    dark.blur(1);
    pale.blur(1.4);
  } else if (id === 10) {
    for (const poly of strokes.markings) dark.stroke(poly, 1.2, 1, 0.6);
    // Dorsal hatching -> a solid dark back that thins where the hatching does.
    // On a live fish the dark back is one continuous field of melanophores, not
    // separate strokes (a stroke-by-stroke back reads as streaks under a gloss).
    // Blurred more along the body than across it: the hatching's ragged lower
    // ends become one soft, wandering edge rather than vertical streaks.
    dark.blur(Math.max(12, 12 * ps), Math.max(5, 5 * ps));
    dark.map(v => smoothstep(0.04, 0.3, v));
  } else {
    // Markings added by extensions: soft filled strokes, closed like bands.
    for (const poly of strokes.markings) dark.stroke(poly, 1.2, 1, 0.5);
    dark.blur(1.6);
    dark.map(v => smoothstep(0.12, 0.4, v));
    dark.blur(0.6);
  }
  return { dark, pale };
}

/** Ambient occlusion baked in side space (Phase D): fin-body joints (the median
 * fin bases on the midlines, the pectoral and pelvic bases on the flank), the
 * throat under the head and the orbit. 0 open ... 1 fully occluded. */
export function occlusionRaster(spec: FishSpec, { gill, eye }: Anatomy, cell: number): SideRaster {
  const box = bodyBox(spec);
  const ao = new SideRaster(box, cell, 8);
  const H = Math.max(10, box.y1 - box.y0);
  for (const fin of spec.fins) {
    if (!fin.base.length) continue;
    const paired = fin.kind === 'pectoral' || fin.kind === 'pelvic';
    const r = paired ? 0.05 * H : fin.attach === 'caudal' ? 0.03 * H : 0.035 * H;
    ao.stroke(fin.base, Math.max(1.5, r), paired ? 0.75 : 0.6, 0.85);
  }
  const [gx, gy] = gill.points[gill.points.length - 1];
  ao.stroke([[gx - 0.25 * H, gy + 0.02 * H], [gx + 0.05 * H, gy]], 0.08 * H, 0.45, 1);
  // A soft ring of shadow where the eyeball meets the lid.
  const ring: Point[] = [];
  for (let k = 0; k <= 40; k++) { const a = k / 40 * Math.PI * 2; ring.push([eye.x + Math.cos(a) * eye.r * 1.08, eye.y + Math.sin(a) * eye.r * 1.08]); }
  ao.stroke(ring, Math.max(1, eye.r * 0.3), 0.7, 1);
  ao.blur(2);
  return ao;
}

export interface Ocellus { dark: number; pale: number }

/** The ocellus (eye spot): a dark core, a pale ring and a thin dark rim. */
export function ocellusAt(spec: FishSpec, phase: number, x: number, y: number, out: Ocellus): Ocellus {
  out.dark = 0; out.pale = 0;
  const oc = spec.ocellus;
  if (!oc) return out;
  const dx = (x - oc.center[0]) / oc.aspect, dy = y - oc.center[1];
  const rr = Math.hypot(dx, dy);
  if (rr > oc.radius * 1.3) return out;
  const a = Math.atan2(dy, dx);
  const d = rr / (oc.radius * (1 + Math.sin(a * 3 + phase) * 0.06 + Math.sin(a * 5 - phase) * 0.035));
  // A solid black core, a crisp pale ring, then a soft dusky outer shadow
  // fading into the skin (no drawn outline).
  const core = smoothstep(0.68, 0.62, d);
  const rim = 0.3 * smoothstep(0.88, 1.0, d) * smoothstep(1.35, 1.02, d);
  out.dark = Math.max(core, rim);
  out.pale = smoothstep(0.6, 0.66, d) * smoothstep(0.95, 0.88, d);
  return out;
}

/** Scatter points over the surface on a jittered grid of world spacing
 * `spacing` (equal-area: every column holds girth / spacing points). */
export function scatter(grid: SurfaceGrid, spacing: number, random: Random, visit: (s: number, v: number) => void, limit = 40000) {
  const length = grid.A[grid.NU - 1];
  let sp = spacing;
  // Estimate and cap the count.
  let est = 0;
  for (let i = 0; i < grid.NU; i++) est += grid.girth[i] * (length / (grid.NU - 1));
  est /= sp * sp;
  if (est > limit) sp *= Math.sqrt(est / limit);
  const cols = Math.max(1, Math.round(length / sp));
  for (let i = 0; i < cols; i++) {
    const a0 = (i + 0.5) / cols * length;
    const R = Math.max(1, Math.round(columnAt(grid, grid.girth, sAtLength(grid, a0)) / sp));
    const phase = random.next();
    for (let j = 0; j < R; j++) {
      const a = a0 + (random.next() - 0.5) * 0.9 * (length / cols);
      const v = (j + phase + (random.next() - 0.5) * 0.9) / R;
      visit(sAtLength(grid, a), ((v % 1) + 1) % 1);
    }
  }
}

/** Splat a world-radius disc at (s, v) into a body-UV field. */
export function splatWorld(field: Field, grid: SurfaceGrid, s: number, v: number, radius: number, value = 1, softness = 0.4, aspect = 1) {
  const lu = columnAt(grid, grid.Lu, s), g = Math.max(1e-3, columnAt(grid, grid.girth, s));
  splatDisc(field, s, v, Math.min(0.5, radius * aspect / lu), Math.min(0.5, radius / g), value, 'max', softness);
}

/** Legacy dot patterns (pattern_type 1 and 4) as a body-UV density field. */
export function legacyDots(params: FishParams, grid: SurfaceGrid, W: number, H: number, random: Random): Field | null {
  const id = params.pattern_type, scale = params.pattern_scale;
  if (id !== 1 && id !== 4) return null;
  const field = createField(W, H);
  if (id === 1) {
    scatter(grid, 21 * scale, random, (s, v) => {
      const r = (random.next() * 5 + 10) * scale;
      splatWorld(field, grid, s, v, r * 0.52, 1, 0.55);
    });
  } else {
    scatter(grid, 5 * scale, random, (s, v) => {
      const y = CENTER_Y - sampleGrid(grid, grid.Y, s, v);
      const t = y > 0 ? y / 300 : 0.5;
      const keep = random.next();
      if ((t > 0.4 || y < 0) && t > keep) return;
      freckle(field, grid, s, v, 0.8, random);
    });
  }
  return field;
}

/** Legacy mottling (2) and bars (3) at a texel. `n3` is the grid's legacy noise. */
export function legacyField(id: number, scale: number, sideX: number, sideY: number, n3: number, texel: number): number {
  if (id === 2) {
    // Dark where noise·max(0.35, (y − 10)/280) < 0.2: mostly dark on the back.
    const m = 0.2 - n3 * Math.max(0.35, (sideY - 10) / 280);
    return smoothstep(-0.012, 0.012, m);
  }
  if (id === 3) {
    const period = 30 * scale;
    const p = (sideX + n3 * 30) / period;
    const f = p - 2 * Math.floor(p / 2); // 0..2: dark in [1, 2)
    const into = Math.min(f - 1, 2 - f) * period; // signed world distance into the dark bar
    const edge = Math.max(0.6, texel);
    return smoothstep(-edge, edge, into);
  }
  return 0;
}

/** A cluster of melanophores: many small and faint, few large and dark. */
function freckle(field: Field, grid: SurfaceGrid, s: number, v: number, r: number, random: Random) {
  const size = 0.5 + 1.3 * random.next() ** 2.5;
  splatWorld(field, grid, s, v, r * size, 0.3 + 0.7 * random.next(), 0.8, 0.8 + 0.6 * random.next());
}

/** Melanophores of bare skin, thickest on the back. */
export function freckleField(grid: SurfaceGrid, amount: number, W: number, H: number, random: Random): Field | null {
  if (!amount) return null;
  const field = createField(W, H);
  scatter(grid, 2.6 / Math.sqrt(amount), random, (s, v) => {
    const p = smoothstep(0.9, -0.5, sampleGrid(grid, grid.vdv, s, v)) * 1.6 * sampleGrid(grid, grid.noise[5], s, v);
    if (random.next() < p) freckle(field, grid, s, v, 0.75, random);
  });
  return field;
}

export function speckleField(grid: SurfaceGrid, genes: Record<string, number>, W: number, H: number, random: Random): Field | null {
  if (!genes.on) return null;
  const field = createField(W, H);
  const spacing = 3.2 / Math.sqrt(genes.density) / grid.frame;
  const r = 0.55 * genes.size / grid.frame;
  scatter(grid, spacing, random, (s, v) => {
    const vdv = sampleGrid(grid, grid.vdv, s, v);
    const p = smoothstep(1, -0.6, vdv) * (0.4 + 0.9 * sampleGrid(grid, grid.noise[4], s, v));
    if (random.next() < p) freckle(field, grid, s, v, r, random);
  });
  return field;
}
