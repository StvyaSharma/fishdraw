/** Paint (docs/3d-plan.md §9, §16 "B4"): colour genes and markings → PBR maps
 * and every material's parameters.
 *
 * Maps (all RGBA8, row 0 = v ≈ 0):
 * - `body.albedo` (sRGB), `body.orm` (R occlusion, G roughness, B metalness),
 *   `body.iridescence` (R intensity, G thin-film thickness 0..1), `body.ink`
 *   (grey line density) — body UV at `detail.bodyTexture`.
 * - `fin.albedo`, `fin.orm`, `fin.transmission` (R transmission, G thickness
 *   0..1 of `params.thickness`), `fin.ink` — the fin atlas at `detail.finTexture`.
 * - `eye.iris` (sRGB) on MATERIAL.eye.
 * Where a material has a map for a quantity, its param is the glTF factor 1
 * and the map holds the absolute value. Reads `ctx.shared.surface` when
 * present (cavity → occlusion, roughness modulation, scale edges). */
import { MATERIAL, TEXTURE, type BuildContext, type MaterialParams } from '../types.ts';
import { resolveGenes, linearToHex, mix3, type PaintGenes } from './colours.ts';
import { surfaceGrid } from './grid.ts';
import { strokeGroups } from './strokes.ts';
import { paintBody } from './body.ts';
import { paintFins } from './fins.ts';
import { paintIris } from './eye.ts';
import { skinType } from '../surface/types.ts';
import { pigmentPatterns } from '../../colour/effects/pigment.ts';

export { resolveGenes } from './colours.ts';

/** Extra texture key (not in TEXTURE): the fin atlas ink line map. */
export const FIN_INK = 'fin.ink';
/** `ctx.shared.extra` key with viewer hints. */
export const PAINT_INFO = 'paint.info';

export interface PaintInfo {
  /** Thin-film thickness range (nm) the iridescence map's G channel spans. */
  iridescenceThicknessRange: [number, number];
  /** Optional ink maps, by material. */
  ink: { body?: string; fin?: string };
  /** Milliseconds spent painting, and per step. */
  ms: number;
  steps?: Record<string, number>;
}

export function buildPaint(ctx: BuildContext): void {
  const t0 = performance.now();
  const pg = resolveGenes(ctx.genes);
  const full = ctx.options.detail === 'full';
  const pattern = pigmentPatterns.find(p => p.id === Math.round(pg.g.pigment.pattern))?.key;
  const frame = ctx.spec.toFrame.scale || 1;
  const grid = surfaceGrid(ctx, full ? { NU: 384, NV: 192 } : { NU: 160, NV: 96 },
    { pattern: ctx.params.pattern_type, mottleFreq: pattern === 'mottled' ? 0.02 / pg.g.pigment.scale * frame : 0 });
  const t1 = performance.now();
  const strokes = strokeGroups(ctx.fish, ctx.spec);
  const t2 = performance.now();

  const body = paintBody(ctx, pg, grid, strokes, true);
  const t3 = performance.now();
  ctx.setMap(MATERIAL.body, 'albedo', TEXTURE.bodyAlbedo, body.albedo);
  ctx.setMap(MATERIAL.body, 'orm', TEXTURE.bodyOrm, body.orm);
  ctx.setMap(MATERIAL.body, 'iridescence', TEXTURE.bodyIridescence, body.iridescence);
  ctx.setMap(MATERIAL.body, 'coat', TEXTURE.bodyCoat, body.coat);
  if (body.ink) ctx.setMap(MATERIAL.body, 'ink', TEXTURE.bodyInk, body.ink);

  const fins = paintFins(ctx, pg, body.albedo);
  const t4 = performance.now();
  if (fins) {
    ctx.setMap(MATERIAL.fin, 'albedo', TEXTURE.finAlbedo, fins.albedo);
    ctx.setMap(MATERIAL.fin, 'orm', TEXTURE.finOrm, fins.orm);
    ctx.setMap(MATERIAL.fin, 'transmission', TEXTURE.finTransmission, fins.transmission);
    ctx.setMap(MATERIAL.fin, 'ink', FIN_INK, fins.ink);
  }
  ctx.setMap(MATERIAL.eye, 'albedo', TEXTURE.eyeIris, paintIris(ctx, pg));

  setMaterials(ctx, pg, body.mean.iridescence, Boolean(fins));
  const info: PaintInfo = {
    iridescenceThicknessRange: [120, 420],
    ink: { body: body.ink ? TEXTURE.bodyInk : undefined, fin: fins ? FIN_INK : undefined },
    ms: performance.now() - t0,
    steps: { grid: t1 - t0, strokes: t2 - t1, body: t3 - t2, fins: t4 - t3, rest: performance.now() - t4 },
  };
  ctx.shared.extra[PAINT_INFO] = info;
}

function setMaterials(ctx: BuildContext, pg: PaintGenes, meanIridescence: number, finMaps: boolean) {
  const wet = ctx.form['skin.wetness'] ?? 0.5;
  const thick = ctx.form['fins.thickness'] ?? 1;
  const L = pg.lin;
  const set = (key: string, p: Partial<MaterialParams>) => {
    const m = ctx.material(key);
    m.params = { ...m.params, ...p };
  };
  const { finish } = skinType(ctx.params.scale_type);
  const coat = (full: number) => full * (0.7 + 0.3 * wet);
  set(MATERIAL.body, {
    roughness: 1, metalness: 1, iridescence: meanIridescence > 0.002 ? 1 : 0,
    clearcoat: coat(1), clearcoatRoughness: finish.coatRoughness, transmission: 0, ior: finish.ior, thickness: 0, color: '#ffffff',
  });
  set(MATERIAL.fin, finMaps
    ? { roughness: 1, metalness: 1, transmission: 1, thickness: 0.6 * thick, clearcoat: coat(0.4 * finish.coat.skin), clearcoatRoughness: finish.coatRoughness, iridescence: 0, ior: 1.36, color: '#ffffff' }
    : { roughness: 0.45, metalness: 0, transmission: 0.45, thickness: 0.6 * thick, clearcoat: coat(0.4 * finish.coat.skin), clearcoatRoughness: finish.coatRoughness, iridescence: 0, ior: 1.36, color: linearToHex(mix3(L.fin, L.belly, 0.3)) });

  set(MATERIAL.eye, { roughness: 0.35, metalness: pg.g.eye.iris === 2 || pg.g.eye.iris === 0 ? 0.25 : 0.1, clearcoat: 0, transmission: 0, iridescence: 0, ior: 1.4, thickness: 0, color: '#ffffff' });
  set(MATERIAL.pupil, { roughness: 0.12, metalness: 0, clearcoat: 0.5, transmission: 0, iridescence: 0, ior: 1.4, thickness: 0, color: '#040404' });
  set(MATERIAL.cornea, { roughness: 0.03, metalness: 0, clearcoat: 1, transmission: 1, iridescence: 0, ior: 1.376, thickness: 0.4, color: '#ffffff' });
  set(MATERIAL.tooth, { roughness: 0.3, metalness: 0, clearcoat: 0.4, transmission: 0.1, iridescence: 0, ior: 1.55, thickness: 0.3, color: '#ece4cf' });
  set(MATERIAL.mouth, { roughness: 0.5, metalness: 0, clearcoat: coat(0.55), clearcoatRoughness: 0.2, transmission: 0, iridescence: 0, ior: 1.38, thickness: 0, color: linearToHex(mix3([0.2, 0.045, 0.045], L.blush, 0.25)) });
  set(MATERIAL.barbel, { roughness: 0.45, metalness: 0, clearcoat: coat(finish.coat.skin), clearcoatRoughness: finish.coatRoughness, transmission: 0.05, iridescence: 0, ior: 1.37, thickness: 0.5, color: linearToHex(mix3(L.back, L.belly, 0.45)) });
}
