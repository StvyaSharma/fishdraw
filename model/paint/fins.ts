/** Fin atlas maps: albedo (sRGB), ORM, transmission (R transmission, G
 * thickness 0..1) and ink, painted cell by cell in `ctx.finAtlas`.
 *
 * Local fin coordinates follow the atlas contract and fins.ts's layout: u is
 * the arc fraction of the ray roots along the base (rays sit at those u), v
 * runs root → edge along each ray. From that every texel knows its construction-
 * space position, the distance to the nearest ray, to the margin and to the
 * body, which is all the 2D fin effect and the pattern need. */
import type { FinSpec, Point } from '../../fishdraw.ts';
import type { BuildContext, FinAtlasEntry, TextureMap } from '../types.ts';
import { cellRules, pigmentCells } from '../../colour/pigment.ts';
import { pigmentPatterns } from '../../colour/effects/pigment.ts';
import { sampleField, srgbToLinear, type Field } from '../raster.ts';
import { FIN_LAYOUT_KEY, type FinPaintLayout } from '../fins.ts';
import { clamp01, hash3, mix3, smoothstep, srgbByte, type PaintGenes, type RGB } from './colours.ts';
import { legacyField } from './markings.ts';

const M = 33;

interface FinGeom {
  n: number;
  /** Atlas u of each ray: arc fraction of the ray roots along the base (as fins.ts lays them out). */
  us: Float64Array;
  /** n rays × M samples (x, y) along each ray by arc fraction. */
  P: Float64Array;
  len: Float64Array;
}

function resample(line: readonly Point[], m: number): Point[] {
  if (line.length === 0) return Array.from({ length: m }, () => [0, 0] as Point);
  if (line.length === 1) return Array.from({ length: m }, () => [line[0][0], line[0][1]] as Point);
  const acc = [0];
  for (let i = 1; i < line.length; i++) acc.push(acc[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const total = acc[acc.length - 1] || 1;
  const out: Point[] = [];
  let j = 0;
  for (let k = 0; k < m; k++) {
    const t = total * k / (m - 1);
    while (j < line.length - 2 && acc[j + 1] < t) j++;
    const span = acc[j + 1] - acc[j];
    const f = span > 0 ? Math.min(1, Math.max(0, (t - acc[j]) / span)) : 0;
    out.push([line[j][0] + (line[j + 1][0] - line[j][0]) * f, line[j][1] + (line[j + 1][1] - line[j][1]) * f]);
  }
  return out;
}

function finGeometry(fin: FinSpec): FinGeom {
  let rays: Point[][];
  if (fin.rays.length >= 2) rays = fin.rays.map(r => resample(r, M));
  else {
    // No rays (adipose) or one: straight pseudo-rays from the base to the margin.
    const K = 9;
    const base = resample(fin.base.length ? fin.base : fin.outline, K);
    let margin = resample(fin.margin.length ? fin.margin : fin.outline, K);
    const d = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (d(margin[0], base[0]) + d(margin[K - 1], base[K - 1]) > d(margin[0], base[K - 1]) + d(margin[K - 1], base[0])) margin = margin.reverse();
    rays = base.map((b, i) => Array.from({ length: M }, (_, m) => [b[0] + (margin[i][0] - b[0]) * m / (M - 1), b[1] + (margin[i][1] - b[1]) * m / (M - 1)] as Point));
  }
  const n = rays.length;
  const us = new Float64Array(n);
  for (let i = 1; i < n; i++) us[i] = us[i - 1] + Math.hypot(rays[i][0][0] - rays[i - 1][0][0], rays[i][0][1] - rays[i - 1][0][1]);
  const total = us[n - 1];
  for (let i = 0; i < n; i++) us[i] = total > 1e-9 ? us[i] / total : n > 1 ? i / (n - 1) : 0;
  const P = new Float64Array(n * M * 2), len = new Float64Array(n);
  rays.forEach((r, i) => {
    let l = 0;
    r.forEach((p, m) => {
      P[(i * M + m) * 2] = p[0]; P[(i * M + m) * 2 + 1] = p[1];
      if (m) l += Math.hypot(p[0] - r[m - 1][0], p[1] - r[m - 1][1]);
    });
    len[i] = Math.max(l, 1e-3);
  });
  return { n, us, P, len };
}

export interface FinMaps { albedo: TextureMap; orm: TextureMap; transmission: TextureMap; ink: TextureMap }

/** Interpolates the membrane's free edge (local v) at local u. */
function edgeAt(edge: readonly { u: number; v: number }[] | undefined, u: number): number {
  if (!edge?.length) return 1;
  if (u <= edge[0].u) return edge[0].v;
  for (let i = 1; i < edge.length; i++) {
    if (u <= edge[i].u) {
      const a = edge[i - 1], b = edge[i];
      return b.u - a.u > 1e-9 ? a.v + (b.v - a.v) * (u - a.u) / (b.u - a.u) : Math.max(a.v, b.v);
    }
  }
  return edge[edge.length - 1].v;
}

const SRGB_LIN = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));

/** Linear body colour at a construction-space point (the +Z flank's albedo),
 * cached on a 0.5-unit grid: the fin roots and fillets
 * take the skin's colour so the fin grows out of the body without a seam. */
function bodyColourSampler(ctx: BuildContext, albedo: TextureMap | undefined) {
  if (!albedo) return null;
  const cache = new Map<number, RGB>();
  const { width: W, height: H, data } = albedo;
  return (x: number, y: number): RGB => {
    const qx = Math.round(x * 2), qy = Math.round(y * 2);
    const key = qx * 65536 + qy;
    let c = cache.get(key);
    if (!c) {
      const { s, theta } = ctx.body.fromSide(qx / 2, qy / 2, 1);
      const px = Math.min(W - 1, Math.max(0, Math.floor(s * W)));
      const py = Math.min(H - 1, Math.max(0, Math.floor(theta / (Math.PI * 2) * H)));
      const o = (py * W + px) * 4;
      c = [SRGB_LIN[data[o]], SRGB_LIN[data[o + 1]], SRGB_LIN[data[o + 2]]];
      cache.set(key, c);
    }
    return c;
  };
}

export function paintFins(ctx: BuildContext, pg: PaintGenes, bodyAlbedo?: TextureMap): FinMaps | null {
  const atlas = ctx.finAtlas;
  if (!atlas.length) return null;
  const T = ctx.detail.finTexture;
  const { g, lin: L, style } = pg;
  const fg = g.fins, pig = g.pigment;
  const frame = ctx.spec.toFrame.scale || 1;
  const wet = ctx.form['skin.wetness'] ?? 0.5;
  const thick = ctx.form['fins.thickness'] ?? 1;
  const params = ctx.params;

  const albedo = new Uint8ClampedArray(T * T * 4), orm = new Uint8ClampedArray(T * T * 4);
  const trans = new Uint8ClampedArray(T * T * 4), ink = new Uint8ClampedArray(T * T * 4);
  const tintA = clamp01((30 + 70 * fg.tint) / 255 * 1.7);
  const membrane = mix3(mix3(L.paper, L.belly, 0.5), L.fin, tintA);
  const baseA = clamp01((30 + 70 * fg.base * fg.tint) / 255 * 1.5);
  const marginColour = [L.pigment, mix3(L.pigment, L.ink, 0.3), L.accent, L.back][Math.round(fg.margin)] ?? L.pigment;
  const patternKey = pigmentPatterns.find(p => p.id === Math.round(pig.pattern))?.key ?? 'none';
  const patternOn = Boolean(pig.fins) && patternKey !== 'none';
  const patternColour = mix3(L.pigment, L.ink, 0.15);
  const patA = Math.min(0.95, (110 + 90 * style.contrast) / 255 * 1.3);
  const threshold = 0.62 - 0.3 * pig.coverage;
  const edgeW = 0.035 + 0.07 * style.wetness;
  // Fill the gutters with plain membrane so mip levels do not bleed.
  for (let k = 0; k < T * T; k++) {
    const o = k * 4;
    albedo[o] = srgbByte(membrane[0]); albedo[o + 1] = srgbByte(membrane[1]); albedo[o + 2] = srgbByte(membrane[2]); albedo[o + 3] = 255;
    orm[o] = 255; orm[o + 1] = Math.round((0.52 - 0.1 * wet) * 255); orm[o + 2] = 0; orm[o + 3] = 255;
    trans[o] = Math.round(0.6 * 255); trans[o + 1] = 60; trans[o + 2] = 0; trans[o + 3] = 255;
    ink[o] = 0; ink[o + 1] = 0; ink[o + 2] = 0; ink[o + 3] = 255;
  }

  // A planar pigment sheet over all fins, for 'pattern on fins'.
  let sheetAt: ((x: number, y: number) => number) | null = null;
  if (patternOn) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const e of atlas) for (const [x, y] of e.fin.outline) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    for (const e of atlas) for (const r of e.fin.rays) for (const [x, y] of r) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    if (patternKey === 'mottled') {
      const nz = ctx.noise('paint:finmottle');
      const f = 0.02 / pig.scale * frame;
      sheetAt = (x, y) => smoothstep(0.3, 0.7, nz(x * f, y * f, 21) * 0.75 + nz(x * f * 3, y * f * 3, 22) * 0.25);
    } else if (Number.isFinite(x0)) {
      const cell = 3 * pig.scale / frame;
      let cols = Math.max(12, Math.round((x1 - x0) / cell)), rows = Math.max(8, Math.round((y1 - y0) / cell));
      const limit = 8000;
      if (cols * rows > limit) { const s = Math.sqrt(limit / (cols * rows)); cols = Math.round(cols * s); rows = Math.round(rows * s); }
      const sheet = pigmentCells(cols, rows, cellRules[patternKey as keyof typeof cellRules], ctx.random('paint:finPigment'));
      const sx = (cols - 1) / Math.max(1e-6, x1 - x0), sy = (rows - 1) / Math.max(1e-6, y1 - y0);
      sheetAt = (x, y) => {
        const gx = Math.max(0, Math.min(cols - 1.001, (x - x0) * sx)), gy = Math.max(0, Math.min(rows - 1.001, (y - y0) * sy));
        const i = Math.floor(gx), j = Math.floor(gy), tx = gx - i, ty = gy - j;
        const at = (a: number, b: number) => sheet[b * cols + a];
        return (at(i, j) * (1 - tx) + at(i + 1, j) * tx) * (1 - ty) + (at(i, j + 1) * (1 - tx) + at(i + 1, j + 1) * tx) * ty;
      };
    }
  }
  // Legacy patterns continue onto the dorsal fin, as the 2D hatching does.
  const legacy = params.pattern_type >= 1 && params.pattern_type <= 3 ? params.pattern_type : 0;
  const legacyNoise = ctx.noise('paint:finlegacy');
  const legacySeed = ctx.random('paint:finlegacy').next() * 1e6 | 0;
  const legacyColour = mix3(L.pigment, L.ink, 0.3);
  const legacyDots = (x: number, y: number) => {
    const sp = 21 * params.pattern_scale;
    const cx = Math.floor(x / sp), cy = Math.floor(y / sp);
    let best = 0;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const px = (cx + a + hash3(cx + a, cy + b, 1, legacySeed)) * sp, py = (cy + b + hash3(cx + a, cy + b, 2, legacySeed)) * sp;
      const r = (hash3(cx + a, cy + b, 3, legacySeed) * 5 + 10) * params.pattern_scale * 0.52;
      best = Math.max(best, smoothstep(r, r * 0.6, Math.hypot(x - px, y - py)));
    }
    return best;
  };
  const surf = ctx.shared.surface.fins ?? {};
  const paleTip = mix3(L.paper, L.belly, 0.6);
  const fleshy = mix3(L.back, L.belly, 0.25);
  const fieldAt = (f: Field | undefined, u: number, v: number) => (f ? sampleField(f, u, v) : NaN);
  const nMargin = ctx.noise('paint:finmargin');
  const layouts = (ctx.shared.extra[FIN_LAYOUT_KEY] as FinPaintLayout[] | undefined) ?? [];
  const bodyAt = bodyColourSampler(ctx, bodyAlbedo);

  for (const entry of atlas) paintFin(entry);

  function paintFin(entry: FinAtlasEntry) {
    const { fin, rect } = entry;
    const geom = finGeometry(fin);
    const { n, us, P, len } = geom;
    const adipose = fin.texture === 'adipose';
    const spiny = fin.texture === 'spiny';
    const finlet = fin.texture === 'finlet' || fin.kind === 'finlet';
    const dorsal = fin.kind === 'dorsal' || fin.kind === 'dorsal2';
    // As in the 2D fin effect, the pectorals get neither the dark base nor the margin.
    const pectoral = fin.kind === 'pectoral';
    const edge = layouts.find(l => l.index === entry.index)?.edge;
    const px0 = Math.max(0, Math.floor(rect.u0 * T) - 2), px1 = Math.min(T - 1, Math.ceil(rect.u1 * T) + 1);
    const py0 = Math.max(0, Math.floor(rect.v0 * T) - 2), py1 = Math.min(T - 1, Math.ceil(rect.v1 * T) + 1);
    const du = rect.u1 - rect.u0, dv = rect.v1 - rect.v0;
    const texelWorld = Math.max(...Array.from(len)) / Math.max(1, (py1 - py0));
    const marginW = fg.marginWidth / frame;
    const finIndex = entry.index;
    let cr = 0, cg = 0, cb = 0;
    const over = (col: RGB, a: number) => {
      if (!(a > 0)) return;
      if (a > 1) a = 1;
      cr += (col[0] - cr) * a; cg += (col[1] - cg) * a; cb += (col[2] - cb) * a;
    };
    for (let px = px0; px <= px1; px++) {
      const lu = clamp01(((px + 0.5) / T - rect.u0) / du);
      let i = 0;
      while (i < n - 2 && us[i + 1] <= lu) i++;
      const span = n > 1 ? us[i + 1] - us[i] : 1;
      const t = n > 1 ? Math.max(0, Math.min(1, span > 1e-9 ? (lu - us[i]) / span : 0)) : 0;
      const rayLen = n > 1 ? len[i] * (1 - t) + len[i + 1] * t : len[0];
      const ragged = 0.7 + 0.6 * nMargin(lu * 6 + finIndex * 3.1, 8.3);
      // Spiny membranes end at the web, below the spine tips (fins.ts's edge).
      const edgeV = spiny ? Math.max(0.05, edgeAt(edge, lu)) : 1;
      const nearNoise = 0.8 + 0.2 * nMargin(lu * 9 + finIndex * 1.7, 12.1);
      for (let py = py0; py <= py1; py++) {
        const lv = clamp01(((py + 0.5) / T - rect.v0) / dv);
        const fm = lv * (M - 1);
        const m = Math.min(M - 2, Math.floor(fm)), tm = fm - m;
        let x: number, y: number, spacing: number;
        const qa = (i * M + m) * 2, qb = ((i + 1) * M + m) * 2;
        const ax = P[qa] + (P[qa + 2] - P[qa]) * tm, ay = P[qa + 1] + (P[qa + 3] - P[qa + 1]) * tm;
        if (n > 1) {
          const bx = P[qb] + (P[qb + 2] - P[qb]) * tm, by = P[qb + 1] + (P[qb + 3] - P[qb + 1]) * tm;
          x = ax + (bx - ax) * t; y = ay + (by - ay) * t;
          spacing = Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
        } else { x = ax; y = ay; spacing = 1e9; }
        const dTip = Math.max(0, edgeV - lv) * rayLen, dBase = lv * rayLen;
        const lvm = Math.min(1, lv / edgeV);
        const dRay = Math.min(t, 1 - t) * spacing;

        cr = membrane[0]; cg = membrane[1]; cb = membrane[2];
        // Membranes are thin and clear: most light passes, tinted by the pigment.
        let tr = 0.9 - 0.3 * tintA + (spiny ? 0.05 : 0);
        let th = 0.18;
        if (adipose) {
          cr = fleshy[0]; cg = fleshy[1]; cb = fleshy[2];
          tr = 0.06; th = 1;
        } else {
          // Densest at the base, thinning toward the free edge.
          const near = smoothstep(28 / frame, 4 / frame, dBase) * nearNoise;
          if (fg.base > 0.05 && !pectoral) over(L.back, baseA * near);
          over(paleTip, 0.18 * smoothstep(0.3, 1, lvm));
          tr -= 0.35 * smoothstep(5 / frame, 0, dBase);
          th += 0.5 * smoothstep(6 / frame, 0, dBase);
        }
        let dark = 0;
        if (patternOn && sheetAt && !adipose) {
          const d = sheetAt(x, y) + (hash3(px >> 2, py >> 2, finIndex, 9) - 0.5) * 0.06;
          const cov = patternKey === 'network'
            ? Math.max(0.35, smoothstep(0.17, 0.06, Math.abs(d - threshold)))
            : smoothstep(threshold - edgeW, threshold + edgeW, d);
          over(patternColour, cov * patA);
          dark = Math.max(dark, cov * patA);
        }
        if (legacy && dorsal) {
          const mm = legacy === 1 ? legacyDots(x, y) : legacyField(legacy, params.pattern_scale, x, y,
            legacy === 2 ? legacyNoise(x * 0.1, y * 0.1) : legacyNoise(x * 0.01, y * 0.01), texelWorld);
          over(legacyColour, mm * 0.7);
          dark = Math.max(dark, mm * 0.7);
        }
        // Margin on the free edge (finlets are mostly margin colour, as on tuna).
        if (fg.margin && !adipose && !pectoral) {
          const w = finlet ? Math.max(marginW * ragged, rayLen * 0.65) : marginW * ragged;
          const cov = smoothstep(w + 0.35, Math.max(0, w - 0.35), dTip) * (lv <= edgeV + 0.02 ? 1 : 0.4);
          over(marginColour, cov * 0.78);
          dark = Math.max(dark, cov * (fg.margin === 2 ? 0.3 : 0.8));
        }
        // Rays: bony, more opaque and a little darker than the membrane.
        let rayLine = 0;
        if (n > 1 && !adipose) {
          // Never thinner than a texel, so small atlases (preview) keep their rays.
          // World size of a texel across the rays here (rays are far apart in
          // world units but close in the atlas when the base is long).
          const texelU = spacing / Math.max(1e-6, span * du * T);
          const rw = Math.max((spiny ? 0.75 : 0.45) * (0.55 + 0.45 * (1 - lv)) * Math.sqrt(thick), 1.2 * Math.max(texelWorld, texelU));
          rayLine = smoothstep(rw, rw * 0.35, dRay);
          // Fine but visible ray lines: bone is denser and darker than membrane.
          over(spiny ? L.back : mix3(L.pigment, L.fin, 0.4), (spiny ? 0.42 : 0.34) * rayLine);
          tr = tr * (1 - 0.75 * rayLine);
          th = th + (1 - th) * 0.75 * rayLine;
        }
        // The root and its fillet wear the body's skin.
        if (bodyAt) {
          const wb = adipose ? smoothstep(3, 0.5, dBase) : smoothstep(2.2, 0.4, dBase) * 0.9;
          if (wb > 0) {
            over(bodyAt(x, y), wb);
            tr *= 1 - wb;
            th += (1 - th) * wb;
            dark *= 1 - wb;
          }
        }
        tr *= 1 - 0.6 * dark;
        // Occlusion where the fin leaves the body.
        const finAo = adipose ? 0 : 0.45 * smoothstep(5 / frame, 0, dBase);
        const k = py * T + px, o = k * 4;
        albedo[o] = srgbByte(cr); albedo[o + 1] = srgbByte(cg); albedo[o + 2] = srgbByte(cb); albedo[o + 3] = 255;
        const uu = (px + 0.5) / T, vv = (py + 0.5) / T;
        const cav = surf.cavity ? fieldAt(surf.cavity, uu, vv) : NaN, rm = surf.roughness ? fieldAt(surf.roughness, uu, vv) : NaN;
        const rough = Math.max(0.08, Math.min(0.95, 0.52 - 0.1 * wet + (Number.isNaN(rm) ? 0 : rm * 0.3) + 0.06 * rayLine + (adipose ? -0.08 : 0)));
        orm[o] = Math.round(clamp01((Number.isNaN(cav) ? 1 : cav) * (1 - finAo)) * 255);
        orm[o + 1] = Math.round(rough * 255);
        orm[o + 2] = 0;
        trans[o] = Math.round(clamp01(tr) * 255);
        trans[o + 1] = Math.round(clamp01(th) * 255);
        const inkV = Math.max(n > 1 ? smoothstep(0.32, 0.12, dRay) : 0, smoothstep(0.45, 0.15, dTip));
        const iv = Math.round(clamp01(inkV) * 255);
        ink[o] = iv; ink[o + 1] = iv; ink[o + 2] = iv;
      }
    }
  }
  return {
    albedo: { width: T, height: T, data: albedo, colorSpace: 'srgb' },
    orm: { width: T, height: T, data: orm, colorSpace: 'linear' },
    transmission: { width: T, height: T, data: trans, colorSpace: 'linear' },
    ink: { width: T, height: T, data: ink, colorSpace: 'linear' },
  };
}
