/** Per-column / per-row tables of the body texture, so the per-texel loops
 * never call into Body3D (docs/3d-plan.md §1: v = θ/2π is uniform in girth arc
 * length, so a texel's girth position is just v · girth(s)). */
import type { Body3D } from '../frame3d.ts';
import type { Metric } from '../raster.ts';
import { TAU, clamp, mix } from './common.ts';

export interface BodyGrid {
  W: number;
  H: number;
  /** s (= u) of each texel column. */
  s: Float64Array;
  /** World length per unit s along the flank. */
  ds: Float64Array;
  /** World arc length from the snout tip along the flank. */
  along: Float64Array;
  /** Section perimeter. */
  girth: Float64Array;
  maxGirth: number;
  /** θ of each texel row. */
  theta: Float64Array;
  /** θ folded onto one flank, 0 dorsal … π ventral (continuous across both seams). */
  fold: Float64Array;
  /** (1 − cos θ)/2: 0 dorsal → 1 ventral. */
  vent: Float64Array;
  /** s of the gill line (operculum edge) for each row; the head lies at s < gillS. */
  gillS: Float64Array;
  /** Max of gillS. */
  gillMax: number;
  /** metric for raster.heightToNormal (world length per unit u, per unit v). */
  metric: Metric;
  /** Column index of s (clamped). */
  colAt(s: number): number;
}

export function bodyGrid(body: Body3D, W: number, H: number): BodyGrid {
  const s = new Float64Array(W), ds = new Float64Array(W), along = new Float64Array(W), girth = new Float64Array(W);
  let maxGirth = 1e-6;
  for (let x = 0; x < W; x++) {
    const sx = (x + 0.5) / W;
    s[x] = sx;
    girth[x] = Math.max(1e-4, body.girth(sx));
    ds[x] = Math.max(1e-4, body.metric(sx, body.shoulderTheta(sx)).ds);
    maxGirth = Math.max(maxGirth, girth[x]);
  }
  along[0] = ds[0] * s[0];
  for (let x = 1; x < W; x++) along[x] = along[x - 1] + (ds[x] + ds[x - 1]) / 2 / W;

  const theta = new Float64Array(H), fold = new Float64Array(H), vent = new Float64Array(H);
  for (let y = 0; y < H; y++) {
    const t = (y + 0.5) / H * TAU;
    theta[y] = t;
    fold[y] = t <= Math.PI ? t : TAU - t;
    vent[y] = (1 - Math.cos(t)) / 2;
  }

  // The gill line as s per row (the +Z flank, mirrored by folding θ).
  const gill = body.anatomy.gill.points.map(([x, y]) => body.fromSide(x, y, 1)).sort((a, b) => a.theta - b.theta);
  const gillS = new Float64Array(H);
  let gillMax = 0;
  for (let y = 0; y < H; y++) {
    let i = 0;
    while (i < gill.length - 2 && gill[i + 1].theta < fold[y]) i++;
    const a = gill[i], b = gill[i + 1];
    gillS[y] = mix(a.s, b.s, clamp((fold[y] - a.theta) / Math.max(1e-9, b.theta - a.theta), 0, 1));
    gillMax = Math.max(gillMax, gillS[y]);
  }

  // A coarse metric grid (s outer, θ inner: Body3D caches per s) for slopes
  // that see the steeper dorsal/ventral profile.
  const MC = 96, MR = 24;
  const mds = new Float64Array(MC * MR);
  for (let i = 0; i < MC; i++) {
    const sx = (i + 0.5) / MC;
    for (let j = 0; j < MR; j++) {
      const m = body.metric(sx, (j + 0.5) / MR * TAU).ds;
      mds[i * MR + j] = Number.isFinite(m) && m > 0 ? m : 1;
    }
  }
  const colAt = (sv: number) => clamp(Math.floor(sv * W), 0, W - 1);
  const metric: Metric = (u, v) => {
    const fx = clamp(u * MC - 0.5, 0, MC - 1);
    const i0 = Math.min(MC - 2, Math.floor(fx)), ax = fx - i0;
    let fy = v * MR - 0.5;
    fy = ((fy % MR) + MR) % MR;
    const j0 = Math.floor(fy), j1 = (j0 + 1) % MR, ay = fy - j0;
    const a = mds[i0 * MR + j0] * (1 - ay) + mds[i0 * MR + j1] * ay;
    const b = mds[(i0 + 1) * MR + j0] * (1 - ay) + mds[(i0 + 1) * MR + j1] * ay;
    return [a + (b - a) * ax, girth[colAt(u)]];
  };

  return { W, H, s, ds, along, girth, maxGirth, theta, fold, vent, gillS, gillMax, metric, colAt };
}
