/** A coarse, precomputed sampling of the body surface for paint/.
 *
 * Calling Body3D per texel would be far too slow at 2048×1024, so geometry
 * and every low-frequency noise paint needs are evaluated once on an NU × NV
 * grid of (s, θ) and bilinearly interpolated per texel. Rows wrap in θ, so
 * anything read through the grid is seamless across the v seam by construction.
 * Noises are evaluated at the 3D surface point, so they are isotropic in world
 * units and continuous over the dorsal and ventral midlines. */
import type { BuildContext } from '../types.ts';
import { CENTER_X, CENTER_Y } from '../frame3d.ts';
import { smoothstep } from './colours.ts';

export interface SurfaceGrid {
  NU: number; NV: number;
  /** Per column (NU). */
  s: Float64Array;
  /** Construction-space top and bottom y of the section (side view). */
  yTop: Float64Array; yBot: Float64Array;
  girth: Float64Array;
  /** World length along the flank from the snout tip, and its derivative per unit s. */
  A: Float64Array; Lu: Float64Array;
  /** Per sample, index j·NU + i (row j = θ index). */
  X: Float32Array; Y: Float32Array; Z: Float32Array;
  /** 2D colour-anatomy v: −1 dorsal edge → +1 ventral edge, from the true height. */
  vdv: Float32Array;
  /** |n·Z|: 1 faces the side view. */
  facing: Float32Array;
  /** Side-space position used to read 2D rasters: the projection on the flanks,
   * blending into a girth-wrap near the midlines (no smearing). Construction units. */
  sideX: Float32Array; sideY: Float32Array;
  /** Far-flank offset added to (sideX, sideY) for pattern rasters, so the far
   * flank is a warped mirror (`skin.asymmetry`); 0 on the drawn flank and at the midlines. */
  warpX: Float32Array; warpY: Float32Array;
  /** Low-frequency noises, 0..1: [0] general mottle, [1] pigment-edge jitter, [2] pigment mottling, [3] legacy pattern, [4] speckle clusters, [5] clouding of the skin. */
  noise: Float32Array[];
  /** World units → framed (2D colour) units. */
  frame: number;
}

export interface GridSize { NU: number; NV: number }

export function surfaceGrid(ctx: BuildContext, size: GridSize, legacy: { pattern: number; mottleFreq: number }): SurfaceGrid {
  const { body } = ctx;
  const { NU, NV } = size;
  const n = NU * NV;
  const frame = ctx.spec.toFrame.scale || 1;
  const s = new Float64Array(NU), yTop = new Float64Array(NU), yBot = new Float64Array(NU), girth = new Float64Array(NU);
  const A = new Float64Array(NU), Lu = new Float64Array(NU);
  const X = new Float32Array(n), Y = new Float32Array(n), Z = new Float32Array(n);
  const vdv = new Float32Array(n), facing = new Float32Array(n), sideX = new Float32Array(n), sideY = new Float32Array(n);
  const warpX = new Float32Array(n), warpY = new Float32Array(n);
  const noise = [0, 1, 2, 3, 4, 5].map(() => new Float32Array(n));
  const nGen = ctx.noise('paint:mottle'), nJit = ctx.noise('paint:jitter'), nPig = ctx.noise('paint:pigmottle');
  const nLeg = ctx.noise('paint:legacy'), nSpk = ctx.noise('paint:speckle'), nWarp = ctx.noise('paint:asymmetry'), nSkin = ctx.noise('paint:skin');
  const asym = ctx.form['skin.asymmetry'] ?? 0.3;
  const warpAmp = asym * Math.max(4, body.maxHalfHeight * 0.35);
  const fGen = 0.06 * frame, fJit = 0.07 * frame, fSpk = 0.03 * frame;
  const TAU = Math.PI * 2;
  let prevFlank: [number, number, number] | null = null;
  for (let i = 0; i < NU; i++) {
    const si = i / (NU - 1);
    s[i] = si;
    const c = body.center(si), h = body.halfHeight(si);
    yTop[i] = CENTER_Y - (c[1] + h);
    yBot[i] = CENTER_Y - (c[1] - h);
    girth[i] = body.girth(si);
    const flankPt = body.point(si, Math.PI / 2);
    if (prevFlank) A[i] = A[i - 1] + Math.hypot(flankPt[0] - prevFlank[0], flankPt[1] - prevFlank[1], flankPt[2] - prevFlank[2]);
    prevFlank = flankPt;
    for (let j = 0; j < NV; j++) {
      const theta = j / NV * TAU;
      const p = body.point(si, theta);
      const k = j * NU + i;
      X[k] = p[0]; Y[k] = p[1]; Z[k] = p[2];
      vdv[k] = h > 1e-6 ? Math.max(-1, Math.min(1, (c[1] - p[1]) / h)) : -Math.cos(theta);
      const [x, y, z] = p;
      noise[0][k] = nGen(x * fGen + 50, y * fGen + 50, z * fGen + 50);
      noise[1][k] = nJit(x * fJit + 50, y * fJit + 50, z * fJit + 50);
      if (legacy.mottleFreq > 0) {
        const f = legacy.mottleFreq;
        noise[2][k] = nPig(x * f + 50, y * f + 50, z * f + 50) * 0.75 + nPig(x * f * 3 + 80, y * f * 3 + 80, z * f * 3 + 80) * 0.25;
      }
      if (legacy.pattern === 2) noise[3][k] = nLeg(x * 0.1 + 50, y * 0.1 + 50, z * 0.1 + 50);
      else if (legacy.pattern === 3) noise[3][k] = nLeg(x * 0.01 + 50, y * 0.01 + 50, z * 0.01 + 50);
      noise[5][k] = 0.65 * nSkin(x * 0.16 + 50, y * 0.16 + 50, z * 0.16 + 50) + 0.35 * nSkin(x * 0.45 + 90, y * 0.45 + 90, z * 0.45 + 90);
      noise[4][k] = nSpk(x * fSpk + 50, y * fSpk + 50, z * fSpk + 50);
    }
  }
  for (let i = 1; i < NU; i++) Lu[i] = (A[Math.min(NU - 1, i + 1)] - A[i - 1]) / ((Math.min(NU - 1, i + 1) - (i - 1)) / (NU - 1));
  Lu[0] = Lu[1];
  for (let i = 0; i < NU; i++) Lu[i] = Math.max(Lu[i], 1e-3);

  // Facing from the section tangent (neighbouring rows), then the side mapping.
  for (let i = 0; i < NU; i++) {
    const top = yTop[i], bot = yBot[i];
    for (let j = 0; j < NV; j++) {
      const k = j * NU + i;
      const a = ((j + NV - 1) % NV) * NU + i, b = ((j + 1) % NV) * NU + i;
      const dY = Y[b] - Y[a], dZ = Z[b] - Z[a];
      const len = Math.hypot(dY, dZ);
      const f = len > 1e-9 ? Math.abs(dY) / len : 0.5;
      facing[k] = f;
      const theta = j / NV * TAU;
      const half = theta <= Math.PI ? theta : TAU - theta;
      const yProj = CENTER_Y - Y[k];
      const yWrap = top + (half / Math.PI) * (bot - top);
      const w = smoothstep(0.3, 0.75, f);
      sideX[k] = X[k] + CENTER_X; sideY[k] = yWrap + (yProj - yWrap) * w;
      if (theta > Math.PI && warpAmp > 0) {
        // The far flank is a warped mirror; the warp vanishes at the midlines
        // so both flanks meet without a seam.
        const k2 = smoothstep(0.02, 0.35, Math.sin(half));
        const fw = 0.025 * frame;
        warpX[k] = (nWarp(X[k] * fw + 11, Y[k] * fw + 11, 3.3) - 0.5) * 2 * warpAmp * k2;
        warpY[k] = (nWarp(X[k] * fw + 37, Y[k] * fw + 37, 7.7) - 0.5) * 2 * warpAmp * 0.6 * k2;
      }
    }
  }
  return { NU, NV, s, yTop, yBot, girth, A, Lu, X, Y, Z, vdv, facing, sideX, sideY, warpX, warpY, noise, frame };
}

/** Per-texel interpolation weights into a grid, for a W×H body texture. */
export interface GridLookup {
  /** Per texel column: lower grid column and fraction. */
  ci: Int32Array; cf: Float32Array;
  /** Per texel row: lower and upper grid row (wrapped) and fraction. */
  rj0: Int32Array; rj1: Int32Array; rf: Float32Array;
}

export function gridLookup(grid: SurfaceGrid, W: number, H: number): GridLookup {
  const ci = new Int32Array(W), cf = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const f = (x + 0.5) / W * (grid.NU - 1);
    const i = Math.min(grid.NU - 2, Math.floor(f));
    ci[x] = i; cf[x] = f - i;
  }
  const rj0 = new Int32Array(H), rj1 = new Int32Array(H), rf = new Float32Array(H);
  for (let y = 0; y < H; y++) {
    const f = (y + 0.5) / H * grid.NV;
    const j = Math.floor(f);
    rj0[y] = j % grid.NV; rj1[y] = (j + 1) % grid.NV; rf[y] = f - j;
  }
  return { ci, cf, rj0, rj1, rf };
}

/** Linear interpolation of a per-column table at s. */
export function columnAt(grid: SurfaceGrid, table: Float64Array, s: number): number {
  const f = Math.max(0, Math.min(1, s)) * (grid.NU - 1);
  const i = Math.min(grid.NU - 2, Math.floor(f));
  return table[i] + (table[i + 1] - table[i]) * (f - i);
}

/** Bilinear sample of a per-sample channel at (s, v). */
export function sampleGrid(grid: SurfaceGrid, ch: Float32Array, s: number, v: number): number {
  const f = Math.max(0, Math.min(1, s)) * (grid.NU - 1);
  const i = Math.min(grid.NU - 2, Math.floor(f)), fu = f - i;
  const g = (((v % 1) + 1) % 1) * grid.NV;
  const j = Math.floor(g), fv = g - j;
  const j0 = (j % grid.NV) * grid.NU, j1 = ((j + 1) % grid.NV) * grid.NU;
  const a = ch[j0 + i] * (1 - fu) + ch[j0 + i + 1] * fu;
  const b = ch[j1 + i] * (1 - fu) + ch[j1 + i + 1] * fu;
  return a * (1 - fv) + b * fv;
}

/** s for a flank length A (inverse of the monotone A table). */
export function sAtLength(grid: SurfaceGrid, a: number): number {
  const { A, NU } = grid;
  if (a <= 0) return 0;
  if (a >= A[NU - 1]) return 1;
  let lo = 0, hi = NU - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (A[m] <= a) lo = m; else hi = m; }
  const span = A[hi] - A[lo];
  return (lo + (span > 0 ? (a - A[lo]) / span : 0)) / (NU - 1);
}
