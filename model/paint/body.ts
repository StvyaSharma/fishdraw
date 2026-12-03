/** Body maps in body UV (u = s along the body, v = θ/2π around it):
 * albedo (sRGB), ORM (R occlusion, G roughness, B metalness), iridescence
 * (R intensity, G film thickness 0..1) and the optional ink line map.
 *
 * Everything is composited per texel in linear light, in the watercolour's
 * stage order: ground → countershade → blush → sheen → head → pattern →
 * markings → ocellus → speckle → eye bar → scale edges. */
import type { BuildContext, TextureMap } from '../types.ts';
import { CENTER_X } from '../frame3d.ts';
import { sampleField, type Field } from '../raster.ts';
import { pigmentPatterns } from '../../colour/effects/pigment.ts';
import { cellRules } from '../../colour/pigment.ts';
import { bodyPigmentCells, sampleSheet, type CellSheet } from './cells.ts';
import { GUANINE, clamp01, hash3, mix3, smoothstep, srgbByte, type PaintGenes, type RGB } from './colours.ts';
import { columnAt, gridLookup, type SurfaceGrid } from './grid.ts';
import { legacyDots, legacyField, freckleField, markingRaster, occlusionRaster, ocellusAt, speckleField, type Ocellus } from './markings.ts';
import { skinType } from '../surface/types.ts';
import type { StrokeGroups } from './strokes.ts';
import { inkRaster } from './ink.ts';

export interface BodyMaps {
  albedo: TextureMap; orm: TextureMap; iridescence: TextureMap; coat: TextureMap; ink: TextureMap | null;
  /** The automaton sheet, for tests and fins. */
  sheet: CellSheet | null;
  /** Mean roughness / metalness / iridescence over the skin, for material params. */
  mean: { roughness: number; metalness: number; iridescence: number };
}

/** A surface field at W×H (resampled when surface/ used another size). */
function fieldAt(f: Field | undefined, W: number, H: number): Field | null {
  if (!f) return null;
  if (f.width === W && f.height === H) return f;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = sampleField(f, (x + 0.5) / W, (y + 0.5) / H);
  return { width: W, height: H, data: out };
}

export function paintBody(ctx: BuildContext, pg: PaintGenes, grid: SurfaceGrid, strokes: StrokeGroups, withInk: boolean): BodyMaps {
  const [W, H] = ctx.detail.bodyTexture;
  const full = ctx.options.detail === 'full';
  const { spec, params, body } = ctx;
  const { g, lin, style } = pg;
  const L = lin;
  const look = gridLookup(grid, W, H);
  const { NU } = grid;
  const frame = grid.frame;

  // ---- per texel column tables ------------------------------------------
  const sCol = new Float64Array(W), aCol = new Float64Array(W), topCol = new Float64Array(W), botCol = new Float64Array(W);
  const nWander = ctx.noise('paint:wander'), nSheen = ctx.noise('paint:sheen');
  for (let x = 0; x < W; x++) {
    const s = (x + 0.5) / W;
    sCol[x] = s;
    aCol[x] = columnAt(grid, grid.A, s);
    topCol[x] = columnAt(grid, grid.yTop, s);
    botCol[x] = columnAt(grid, grid.yBot, s);
  }

  // ---- pattern sources ----------------------------------------------------
  const pig = g.pigment;
  const patternKey = pigmentPatterns.find(p => p.id === Math.round(pig.pattern))?.key ?? 'none';
  let sheet: CellSheet | null = null;
  if (patternKey in cellRules) {
    sheet = bodyPigmentCells(grid, cellRules[patternKey as keyof typeof cellRules], 3 * pig.scale / frame, ctx.random('paint:pigment'));
  }
  const rasterCell = full ? 0.3 : 0.6;
  const nNet = ctx.noise('paint:net');
  const marks = markingRaster(params, spec, strokes, rasterCell, (x, y) => nNet(x, y, 3.3));
  // Soft fields need no fine raster.
  const occl = occlusionRaster(spec, ctx.body.anatomy, Math.max(rasterCell, 0.5));
  const ink = withInk ? inkRaster(ctx.fish.spec, strokes, full ? 0.25 : 0.5) : null;
  const dots = legacyDots(params, grid, W, H, ctx.random('paint:legacy'));
  const speckle = speckleField(grid, g.speckle, W, H, ctx.random('paint:speckle'));
  const surf = ctx.shared.surface.body ?? {};
  const cavity = fieldAt(surf.cavity, W, H), skinRough = fieldAt(surf.roughness, W, H), edges = fieldAt(surf.scaleEdge, W, H), coats = fieldAt(surf.coat, W, H);
  // Pigment sits in the scale pockets: each scale's own offset moves pattern
  // edges onto scale boundaries, and guanine sparkles scale by scale.
  const scaleIds = fieldAt(surf.scaleId, W, H);
  const oc: Ocellus = { dark: 0, pale: 0 };
  const ocPhase = ctx.random('paint:ocellus').next() * Math.PI * 2;

  // ---- gene-derived constants --------------------------------------------
  const ground = g.ground, cs = g.countershade, bl = g.blush, sh = g.sheen, eb = g.eyeBar;
  const groundA = 0.5 + 0.5 * ground.strength;
  const base = mix3(L.paper, L.belly, groundA);
  // A live dorsum is fully pigmented: the glazes cover more than on paper.
  const csA = Math.min(0.9, (30 + 70 * cs.strength) * (0.6 + 0.6 * style.contrast) / 255 * 1.6);
  const blA = (40 + 80 * bl.strength) / 255;
  const shA = (35 + 75 * sh.strength) / 255;
  const patA = Math.min(0.95, (110 + 90 * style.contrast) / 255 * 1.3);
  const edgeW = 0.035 + 0.07 * style.wetness;
  const threshold = 0.62 - 0.3 * pig.coverage;
  // Melanophores over the body's own xantho/erythrophores: marks carry a little of the body hue.
  const patternColour = mix3(mix3(L.pigment, L.back, 0.22), L.ink, 0.08);
  // Guanine reflects nearly white light: the band's albedo is a pale, barely
  // tinted silver, and its colour comes from metalness and the thin film.
  const sheenLum = 0.2126 * L.sheen[0] + 0.7152 * L.sheen[1] + 0.0722 * L.sheen[2];
  const sheenGrey = Math.min(0.85, Math.max(0.45, sheenLum * 1.25));
  const sheenColour = mix3([sheenGrey, sheenGrey, sheenGrey * 1.01], L.sheen, 0.2);
  // Barred fish: the bars carry the body's red-to-melanin pigment, the
  // interbars stay pale (lionfish, sergeant majors, tiger barbs).
  const bars = patternKey === 'bars';
  const barColour = mix3(mix3(L.back, L.pigment, 0.5), L.ink, 0.06);
  const interbar = mix3(L.paper, L.belly, 0.55);
  const markId = params.pattern_type;
  const markColour = markId === 10 ? mix3(L.pigment, L.back, 0.35) : mix3(L.pigment, L.ink, markId === 7 ? 0.55 : 0.35);
  // Ringed-spot halos and reticulation cells: pale, a little warmer than the ground.
  const markPale = mix3(L.paper, L.belly, 0.35);
  const markA = 0.88 * (0.75 + 0.25 * style.contrast);
  const legacyColour = mix3(L.pigment, L.ink, 0.3);
  const legacyA = 0.72 * (0.8 + 0.2 * style.contrast);
  // The eye spot: a solid near-black core in a crisp pale ring.
  const ocDark = mix3(L.ink, [0.006, 0.006, 0.008], 0.7);
  const ocPale = mix3(L.paper, L.belly, 0.2);
  const speckColour = g.speckle.tone ? L.accent : mix3(L.pigment, L.ink, 0.2);
  const ebA = Math.min(0.96, (150 + 80 * style.contrast) / 255 * 1.2);
  const ebColour = mix3(L.pigment, L.ink, 0.25);
  const snoutColour = mix3(L.back, L.pigment, 0.35);
  const guan = GUANINE[pg.family] ?? 0.4;
  const wet = ctx.form['skin.wetness'] ?? 0.5;
  const { finish, pigment } = skinType(params.scale_type);
  const wetter = 0.05 - 0.1 * wet;
  const { rim, tone, mottle } = pigment;
  const freckles = freckleField(grid, pigment.freckle, W, H, ctx.random('paint:freckle'));
  const freckleColour = mix3(L.ink, L.back, 0.35), cloud = grid.noise[5];
  const gran = style.granulation;
  const sGill = body.sGill;
  const { eye, gill } = ctx.body.anatomy;
  const seed = ctx.random('paint:grain').next() * 1e6 | 0;

  // ---- outputs -------------------------------------------------------------
  const albedo = new Uint8ClampedArray(W * H * 4), orm = new Uint8ClampedArray(W * H * 4), iri = new Uint8ClampedArray(W * H * 4), coat = new Uint8ClampedArray(W * H * 4);
  const inkOut = ink ? new Uint8ClampedArray(W * H * 4) : null;
  let sumR = 0, sumM = 0, sumI = 0;
  const n0c = grid.noise[0], n1c = grid.noise[1], n2c = grid.noise[2], n3c = grid.noise[3];
  const c: RGB = [0, 0, 0];
  const over = (col: RGB, a: number) => {
    if (a <= 0) return;
    if (a > 1) a = 1;
    c[0] += (col[0] - c[0]) * a; c[1] += (col[1] - c[1]) * a; c[2] += (col[2] - c[2]) * a;
  };
  const texelWorld = grid.A[NU - 1] / W;

  // ---- smooth layers on the grid ---------------------------------------------
  // Ground, countershading, blush, sheen and the dusky snout vary slowly, so
  // they are composited once per grid sample and interpolated per texel.
  const GN = grid.NU * grid.NV;
  const baseR = new Float32Array(GN), baseG = new Float32Array(GN), baseB = new Float32Array(GN);
  const sheenG = new Float32Array(GN), darkG = new Float32Array(GN);
  const lnCs = Math.log(1 - csA), lnBl = Math.log(1 - blA), lnSh = Math.log(1 - shA);
  for (let i = 0; i < grid.NU; i++) {
    const s = grid.s[i];
    const Xc = grid.X[i] + CENTER_X;
    const wander = nWander(Xc * 0.015 * frame, 1.3), sheenN = nSheen(Xc * 0.01 * frame, 4.4);
    const edge = cs.boundary + (wander - 0.5) * 0.9 * cs.wander;
    const taper = Math.sin(Math.PI * Math.max(0.05, Math.min(0.95, s)));
    const centre = sh.centre + (sheenN - 0.5) * 0.35;
    const bandW = sh.width * (0.5 + 0.5 * taper);
    const reach = smoothstep(bl.reach + 0.1, bl.reach - 0.25, s);
    const snoutS = smoothstep(sGill * 0.85, sGill * 0.1, s);
    for (let j = 0; j < grid.NV; j++) {
      const k = j * grid.NU + i;
      const vdv = grid.vdv[k], n0 = n0c[k];
      c[0] = base[0]; c[1] = base[1]; c[2] = base[2];
      // Countershading: stacked glazes of the back colour, darkest along the back.
      const csF = smoothstep(edge + cs.softness, edge - cs.softness, vdv) * (0.85 + 0.15 * n0);
      const glazes = Math.max(0, Math.min(3, (csF - 0.15) / 0.3 + 1));
      const csCov = 1 - Math.exp(lnCs * glazes);
      over(L.back, csCov);
      if (bl.on) {
        const f = smoothstep(0.15, 0.75, vdv) * reach * (0.7 + 0.3 * n0);
        over(L.blush, 1 - Math.exp(lnBl * 2 * smoothstep(0.15, 0.7, f)));
      }
      const d = (vdv - centre) / bandW;
      const sheenF = Math.exp(-d * d) * (0.75 + 0.25 * n0);
      if (sh.on) over(sheenColour, 1 - Math.exp(lnSh * 2 * smoothstep(0.2, 0.75, sheenF)));
      if (snoutS > 0) over(snoutColour, smoothstep(0.1, -0.7, vdv) * snoutS * 0.35 * cs.strength);
      baseR[k] = c[0]; baseG[k] = c[1]; baseB[k] = c[2];
      sheenG[k] = sheenF; darkG[k] = csCov * 0.85;
    }
  }

  // Two passes (Phase D, for speed at full detail): pigment and markings are
  // soft at the texel scale, so they are composited on a grid D times coarser
  // and interpolated; everything that follows the scales (pockets, per-scale
  // tone, roughness and guanine), speckle, occlusion and ink runs per texel.
  const D = full ? 2 : 1;
  const CW = Math.ceil(W / D), CH = Math.ceil(H / D);
  const CN = CW * CH;
  const aR = new Float32Array(CN), aG = new Float32Array(CN), aB = new Float32Array(CN), aDark = new Float32Array(CN);
  const aAo = new Float32Array(CN), aIr = new Float32Array(CN), aIg = new Float32Array(CN);
  for (let Y = 0; Y < CH; Y++) {
    const y = Math.min(H - 1, Y * D);
    const j0 = look.rj0[y] * NU, j1 = look.rj1[y] * NU, fv = look.rf[y];
    const v = (y + 0.5) / H;
    for (let X = 0; X < CW; X++) {
      const x = Math.min(W - 1, X * D);
      const i = look.ci[x], fu = look.cf[x];
      const o0 = j0 + i, o1 = j1 + i;
      const w00 = (1 - fu) * (1 - fv), w10 = fu * (1 - fv), w01 = (1 - fu) * fv, w11 = fu * fv;
      const bil = (ch: Float32Array) => ch[o0] * w00 + ch[o0 + 1] * w10 + ch[o1] * w01 + ch[o1 + 1] * w11;
      const vdv = bil(grid.vdv);
      const sx = bil(grid.sideX), sy = bil(grid.sideY);
      const n0 = bil(n0c), n1 = bil(n1c);
      const s = sCol[x];
      const k = y * W + x;
      const sid = scaleIds ? scaleIds.data[k] - 0.5 : 0;
      c[0] = bil(baseR); c[1] = bil(baseG); c[2] = bil(baseB);
      let dark = bil(darkG);
      const sheenF = bil(sheenG);

      // Pigment pattern.
      const fade = 1 - pig.dorsal * smoothstep(-0.5, 0.9, vdv);
      if (patternKey !== 'none') {
        let d = 0;
        if (sheet) d = sampleSheet(sheet, aCol[x], v);
        else if (patternKey === 'mottled') d = smoothstep(0.3, 0.7, bil(n2c));
        const field = d * fade + (n1 - 0.5) * 0.1 + sid * 0.09;
        if (patternKey === 'network') {
          // A filled reticulation: a continuous dark net around pale cells
          // (the automaton's blobs), not lines drawn around each cell.
          const cellA = smoothstep(threshold - 0.04 - edgeW, threshold - 0.04 + edgeW, field);
          const netA = (1 - cellA) * patA * (0.55 + 0.45 * fade);
          over(patternColour, netA);
          dark = Math.max(dark, netA);
        } else if (patternKey === 'mottled') {
          const kk = smoothstep(threshold - edgeW, threshold + edgeW, field) + smoothstep(threshold + 0.2 - edgeW, threshold + 0.2 + edgeW, field);
          const a = 1 - (1 - patA * 0.55) ** kk;
          over(patternColour, a);
          dark = Math.max(dark, a);
        } else {
          const cov = smoothstep(threshold - edgeW, threshold + edgeW, field);
          if (bars) over(interbar, (1 - cov) * 0.6 * fade * smoothstep(1.05, 0.2, vdv));
          over(bars ? barColour : patternColour, cov * patA);
          dark = Math.max(dark, cov * patA);
          if (pig.core) {
            const core = smoothstep(threshold + 0.22 - edgeW, threshold + 0.22 + edgeW, field) * patA * 0.8;
            const kk = 1 - 0.5 * core; c[0] *= kk; c[1] *= kk; c[2] *= kk;
          }
        }
      }

      // Markings traits.
      if (markId === 2 || markId === 3) {
        const m = legacyField(markId, params.pattern_scale, sx + bil(grid.warpX), sy + bil(grid.warpY), bil(n3c), texelWorld);
        over(legacyColour, m * legacyA);
        dark = Math.max(dark, m * legacyA);
      } else if (marks) {
        let mx = sx + bil(grid.warpX);
        const my = sy + bil(grid.warpY);
        let headFade = 1;
        if (markId === 10 && s < sGill + 0.08) {
          // The 2D hatching stops at the gill line; a live dark back runs on over
          // the head, thinning toward the snout.
          const gx = gill.x(my) + 6;
          if (mx < gx) { headFade = 0.55 + 0.45 * smoothstep(sGill * 0.2, sGill, s); mx = gx; }
        }
        const raw = marks.dark.sample(mx, my);
        // Scale-by-scale edges: within the soft transition each scale leans in or out.
        const m = clamp01(raw + sid * 1.4 * raw * (1 - raw)) * markA * headFade;
        if (marks.pale) {
          const p = marks.pale.sample(mx, my);
          if (p > 0) over(markPale, p * 0.8);
        } else if (markId === 7) {
          // Reticulation: the cells read paler than the ground between the net.
          over(markPale, (1 - raw) * 0.16 * (1 - clamp01(dark)));
        }
        over(markColour, m);
        dark = Math.max(dark, m);
      }
      if (spec.ocellus) {
        ocellusAt(spec, ocPhase, sx + bil(grid.warpX) * 0.3, sy + bil(grid.warpY) * 0.3, oc);
        if (oc.pale > 0) over(ocPale, oc.pale * 0.85);
        if (oc.dark > 0) { over(ocDark, oc.dark * 0.92); dark = Math.max(dark, oc.dark); }
      }

      // Eye bar: a band through the eye on both sides, over the nape.
      if (eb.on) {
        const reachX = eye.r * eb.width * 1.5 + Math.abs((sy - eye.y) * eb.slant);
        const inHead = Math.abs(sx - eye.x) < reachX ? smoothstep(gill.x(sy) + 1.5, gill.x(sy) - 1.5, sx) : 0;
        if (inHead > 0) {
          const d = Math.abs(sx - eye.x + (sy - eye.y) * eb.slant);
          const f = 1 - d / (eye.r * eb.width * (1 + (n0 - 0.5) * 0.5));
          const a = smoothstep(-0.06, 0.06, f) * inHead * ebA;
          over(ebColour, a);
          dark = Math.max(dark, a);
        }
      }

      const q = Y * CW + X;
      aR[q] = c[0]; aG[q] = c[1]; aB[q] = c[2]; aDark[q] = dark;
      aAo[q] = clamp01(occl.sample(sx, sy));
      // Guanine: the lateral band plus a silvery belly (hidden under pigment below).
      aIr[q] = finish.guanine * ((sh.on ? sheenF * sh.strength * (0.45 + 0.55 * guan) : 0) + guan * 0.32 * smoothstep(-0.5, 0.6, vdv));
      aIg[q] = 0.3 + 0.4 * n0 + 0.15 * (vdv + 1);
    }
  }

  // ---- per texel ------------------------------------------------------------
  const cx0 = new Int32Array(W), cx1 = new Int32Array(W), cfx = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const f = x / D, i = Math.min(CW - 1, Math.floor(f));
    cx0[x] = i; cx1[x] = Math.min(CW - 1, i + 1); cfx[x] = Math.min(1, f - i);
  }
  for (let y = 0; y < H; y++) {
    const fy = y / D, Y0 = Math.floor(fy) % CH, Y1 = (Y0 + 1) % CH, ty = fy - Math.floor(fy);
    const r0 = Y0 * CW, r1 = Y1 * CW;
    const j0 = look.rj0[y] * NU, j1 = look.rj1[y] * NU, fv = look.rf[y];
    for (let x = 0; x < W; x++) {
      const a0 = r0 + cx0[x], a1 = r0 + cx1[x], b0 = r1 + cx0[x], b1 = r1 + cx1[x];
      const tx = cfx[x];
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const up = (ch: Float32Array) => ch[a0] * w00 + ch[a1] * w10 + ch[b0] * w01 + ch[b1] * w11;
      c[0] = up(aR); c[1] = up(aG); c[2] = up(aB);
      let dark = up(aDark);
      const ao = up(aAo);
      const k = y * W + x;
      const sid = scaleIds ? scaleIds.data[k] - 0.5 : 0;

      // Dots need every texel.
      if (dots) {
        const m = (markId === 1 ? smoothstep(0.35, 0.65, dots.data[k]) : smoothstep(0.1, 0.7, dots.data[k])) * legacyA;
        over(legacyColour, m);
        dark = Math.max(dark, m);
      }
      if (speckle) {
        const m = speckle.data[k] * 0.9;
        if (m > 0) { over(speckColour, m); if (!g.speckle.tone) dark = Math.max(dark, m * 0.5); }
      }

      // Melanin collects in the scale pockets, more where the skin is pigmented;
      // scales differ slightly in tone; granulation breaks up flat colour. Baked
      // occlusion (fin joints, throat, orbit) darkens the albedo a
      // little too, so it reads under direct light.
      const se = edges ? edges.data[k] : 0;
      const gi = look.ci[x];
      const n0 = (n0c[j0 + gi] * (1 - fv) + n0c[j1 + gi] * fv);
      if (freckles) over(freckleColour, 0.6 * freckles.data[k]);
      const fu = look.cf[x], o0 = j0 + gi, o1 = j1 + gi;
      const clouded = mottle * 2 * (((cloud[o0] * (1 - fu) + cloud[o0 + 1] * fu) * (1 - fv) + (cloud[o1] * (1 - fu) + cloud[o1 + 1] * fu) * fv) - 0.5);
      const grain = (hash3(x, y, 7, seed) - 0.5) * 0.06 * gran + (n0 - 0.5) * 0.08 * gran;
      // Pigment is darkest along each scale's free edge (as on carp, perch, herring).
      const shade = (1 - rim * (0.55 + 0.35 * dark) * se) * (1 + grain + sid * tone + clouded) * (1 - 0.35 * ao);
      c[0] *= shade; c[1] *= shade; c[2] *= shade;

      const o = k * 4;
      albedo[o] = srgbByte(c[0]); albedo[o + 1] = srgbByte(c[1]); albedo[o + 2] = srgbByte(c[2]); albedo[o + 3] = 255;

      let ir = up(aIr) * (1 - 0.85 * clamp01(dark));
      // Guanine platelets: each scale is its own small mirror; some flash, some
      // stay dull, and their edges (pigment) are dull.
      ir = clamp01(ir * (1 + 2 * finish.sparkle * sid) * (1 - 0.6 * se));
      const metal = Math.min(0.85, ir);
      const rough = Math.max(0.08, Math.min(0.95, (skinRough ? skinRough.data[k] : finish.roughness.skin) + wetter - 0.4 * clouded + 0.08 * se + 0.1 * finish.sparkle * sid - 0.1 * ir + 0.05 * dark));
      const occ = (cavity ? clamp01(cavity.data[k]) : 1) * (1 - 0.75 * ao);
      orm[o] = (occ * 255 + 0.5) | 0; orm[o + 1] = (rough * 255 + 0.5) | 0; orm[o + 2] = (metal * 255 + 0.5) | 0; orm[o + 3] = 255;
      const film = (coats ? coats.data[k] : finish.coat.skin) * (1 - 0.5 * se) * (1 + 0.5 * clouded);
      coat[o] = coat[o + 1] = coat[o + 2] = (clamp01(film) * 255 + 0.5) | 0; coat[o + 3] = 255;
      iri[o] = (ir * 255 + 0.5) | 0;
      iri[o + 1] = (clamp01(up(aIg) + 0.25 * sid) * 255 + 0.5) | 0;
      iri[o + 2] = 0; iri[o + 3] = 255;
      sumR += rough; sumM += metal; sumI += ir;
      if (ink && inkOut) {
        const w0 = (1 - fu) * (1 - fv), w1 = fu * (1 - fv), w2 = (1 - fu) * fv, w3 = fu * fv;
        const sx = grid.sideX[o0] * w0 + grid.sideX[o0 + 1] * w1 + grid.sideX[o1] * w2 + grid.sideX[o1 + 1] * w3;
        const sy = grid.sideY[o0] * w0 + grid.sideY[o0 + 1] * w1 + grid.sideY[o1] * w2 + grid.sideY[o1 + 1] * w3;
        const sil = smoothstep(0.6, 1.8, Math.min(sy - topCol[x], botCol[x] - sy));
        const val = Math.round(clamp01(ink.sample(sx, sy) * sil) * 255);
        inkOut[o] = val; inkOut[o + 1] = val; inkOut[o + 2] = val; inkOut[o + 3] = 255;
      }
    }
  }
  const n = W * H;
  return {
    albedo: { width: W, height: H, data: albedo, colorSpace: 'srgb' },
    orm: { width: W, height: H, data: orm, colorSpace: 'linear' },
    iridescence: { width: W, height: H, data: iri, colorSpace: 'linear' },
    coat: { width: W, height: H, data: coat, colorSpace: 'linear' },
    ink: inkOut ? { width: W, height: H, data: inkOut, colorSpace: 'linear' } : null,
    sheet,
    mean: { roughness: sumR / n, metalness: sumM / n, iridescence: sumI / n },
  };
}
