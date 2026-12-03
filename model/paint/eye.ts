/** The iris texture (TEXTURE.eyeIris). Iris UV convention (plan §16): (0.5,
 * 0.5) is the pupil centre and radius 0.5 the iris edge. Colour from the eye
 * effect's iris gene; the pupil's outline from the anatomy;
 * eye_type 1 adds the drawing's concentric ring band, eye_type 0 its inner arc. */
import type { BuildContext, TextureMap } from '../types.ts';
import { hexToLinear } from '../raster.ts';
import { clamp01, mix3, smoothstep, srgbByte, type PaintGenes, type RGB } from './colours.ts';

export function irisColour(pg: PaintGenes): RGB {
  const hex = ['#c9962e', pg.palette.accent, '#b8c2c8', '#b2412c'][Math.round(pg.g.eye.iris)] ?? '#c9962e';
  const c = hexToLinear(hex);
  return [c[0], c[1], c[2]];
}

export function paintIris(ctx: BuildContext, pg: PaintGenes): TextureMap {
  const S = ctx.options.detail === 'full' ? 256 : 128;
  const out = new Uint8ClampedArray(S * S * 4);
  const iris = irisColour(pg);
  const eye = ctx.body.anatomy.eye;
  const nz = ctx.noise('paint:iris');
  const outer = mix3(iris, [0.02, 0.02, 0.02], 0.82);
  // Living irises are less saturated than the gene's swatch and carry guanine
  // flecks and melanin spots.
  const lum = 0.2126 * iris[0] + 0.7152 * iris[1] + 0.0722 * iris[2];
  const base = mix3(iris, [lum, lum, lum], 0.18);
  const fleck = mix3(base, [1, 0.97, 0.88], 0.45);
  const spot = mix3(base, [0.02, 0.018, 0.015], 0.7);
  const pupil: RGB = [0.006, 0.006, 0.007];
  // eye_type 1: rings every 2 units from the rim, over the outer 60 % of the radius.
  const rings: number[] = [];
  if (eye.type === 1) for (let i = 0; i < Math.floor(eye.r * 0.6 / 2); i++) rings.push(1 - 2 * i / Math.max(1e-6, eye.r));
  const lineW = 0.55 / Math.max(1, eye.r);
  // Radial fibres: angular noise tables, modulated with the radius.
  const A = 512;
  const fibreA = new Float32Array(A), fibreB = new Float32Array(A);
  for (let i = 0; i < A; i++) {
    const a = i / A * Math.PI * 2;
    fibreA[i] = 0.55 * nz(Math.cos(a) * 9 + 20, Math.sin(a) * 9 + 20, 1.5) + 0.45 * nz(Math.cos(a) * 48 + 20, Math.sin(a) * 48 + 20, 2.5);
    fibreB[i] = 0.5 * nz(Math.cos(a) * 14 + 40, Math.sin(a) * 14 + 40, 4.5) + 0.5 * nz(Math.cos(a) * 70 + 40, Math.sin(a) * 70 + 40, 5.5);
  }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x + 0.5) / S - 0.5, v = (y + 0.5) / S - 0.5;
    const d = Math.hypot(u, v) * 2;
    const a = Math.atan2(v, u), edge = eye.pupil(a);
    // Radial fibres and a pale pupillary ruff, darkening to the limbus.
    const ai = ((Math.floor((a / (Math.PI * 2) + 1) * A) % A) + A) % A;
    const wr = 0.5 + 0.5 * Math.sin(d * 9);
    const fibre = fibreA[ai] * wr + fibreB[ai] * (1 - wr);
    let c = mix3(base, mix3(base, [1, 1, 1], 0.3), smoothstep(edge + 0.12, edge + 0.02, d));
    // Radial fibres (crypts and ridges), stronger than before so they read.
    const striae = 0.5 + 0.5 * Math.sin(a * 71 + fibreA[ai] * 14) * Math.sin(a * 23 + fibreB[ai] * 9);
    const fk = 0.5 + 0.6 * fibre + 0.4 * striae;
    c = [c[0] * fk, c[1] * fk, c[2] * fk];
    // Guanine flecks and dark melanin spots scattered over the iris.
    const fl = nz(u * 38 + 5, v * 38 + 9, 7.5), sp = nz(u * 22 + 13, v * 22 + 3, 9.5);
    c = mix3(c, fleck, smoothstep(0.6, 0.78, fl) * 0.5 * smoothstep(1, 0.6, d));
    c = mix3(c, spot, smoothstep(0.62, 0.8, sp) * 0.5);
    // Darker above (shaded by the orbit and often pigmented), a dark limbal ring.
    c = mix3(c, outer, smoothstep(-0.1, 0.5, v * 2) * 0.32);
    c = mix3(c, outer, smoothstep(0.72, 0.98, d) * 0.85);
    let line = 0;
    for (const r of rings) line = Math.max(line, smoothstep(lineW, 0, Math.abs(d - r)));
    if (eye.type === 0) {
      // The 2D eye's inner half ring at 0.8 r, on the lower-rear half.
      const inArc = Math.cos(a - Math.PI / 4) > 0 ? 1 : 0;
      line = Math.max(line, inArc * smoothstep(lineW * 1.2, 0, Math.abs(d - 0.8)));
    }
    // The drawing's ring band survives only as faint growth zones, not pen lines.
    c = mix3(c, outer, line * 0.22);
    c = mix3(c, pupil, smoothstep(edge + 0.025, edge - 0.01, d));
    if (d > 1) c = mix3(c, outer, smoothstep(1, 1.04, d));
    const o = (y * S + x) * 4;
    out[o] = srgbByte(clamp01(c[0])); out[o + 1] = srgbByte(clamp01(c[1])); out[o + 2] = srgbByte(clamp01(c[2])); out[o + 3] = 255;
  }
  return { width: S, height: S, data: out, colorSpace: 'srgb' };
}
