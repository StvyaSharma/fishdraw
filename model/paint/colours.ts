/** The colour genes as paint/ reads them: every group filled exactly the way
 * `colourPlan` fills missing genes, and the palette in linear light. */
import { geneGroups } from '../../colour/index.ts';
import { palette, type Palette } from '../../colour/palette.ts';
import { stream } from '../../colour/random.ts';
import type { Genes } from '../../colour/types.ts';
import { hexToLinear, linearToSrgb } from '../raster.ts';

export type RGB = [number, number, number];

/** Linear-light palette entries (paint/ composites in linear light). */
export interface LinearPalette {
  back: RGB; belly: RGB; sheen: RGB; pigment: RGB; accent: RGB; fin: RGB; texture: RGB; ink: RGB; blush: RGB;
  paper: RGB;
}

export interface PaintGenes {
  /** `group` → that group's genes without the prefix. */
  g: Record<string, Record<string, number>>;
  palette: Palette;
  lin: LinearPalette;
  family: number;
  style: { contrast: number; wetness: number; granulation: number };
}

const rgb = (hex: string): RGB => { const c = hexToLinear(hex); return [c[0], c[1], c[2]]; };

/** Same defaults as colour/index.ts `scoped`: a missing gene samples from
 * `stream('defaults', group)` in declaration order, only when missing. */
export function resolveGenes(genes: Genes): PaintGenes {
  const g: Record<string, Record<string, number>> = {};
  for (const group of geneGroups()) {
    const random = stream('defaults', group.key);
    g[group.key] = Object.fromEntries(group.genes.map(spec => [spec.key, genes[`${group.key}.${spec.key}`] ?? spec.sample(random)]));
  }
  const p = g.palette;
  const pal = palette({ family: p.family, hueShift: p.hueShift, saturation: p.saturation, depth: p.depth, ink: p.ink });
  const lin: LinearPalette = {
    back: rgb(pal.back), belly: rgb(pal.belly), sheen: rgb(pal.sheen), pigment: rgb(pal.pigment), accent: rgb(pal.accent),
    fin: rgb(pal.fin), texture: rgb(pal.texture), ink: rgb(pal.ink), blush: rgb(pal.blush), paper: rgb('#fffaf0'),
  };
  const s = g.style;
  return { g, palette: pal, lin, family: Math.round(p.family), style: { contrast: s.contrast, wetness: s.wetness, granulation: s.granulation } };
}

export const mix3 = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export function linearToHex(c: RGB): string {
  return '#' + c.map(v => Math.round(Math.max(0, Math.min(1, linearToSrgb(Math.max(0, Math.min(1, v))))) * 255).toString(16).padStart(2, '0')).join('');
}

/** linear 0..1 → sRGB byte, through a table (4096 steps). */
const LUT = (() => {
  const t = new Uint8Array(4097);
  for (let i = 0; i <= 4096; i++) t[i] = Math.round(linearToSrgb(i / 4096) * 255);
  return t;
})();
export function srgbByte(c: number): number {
  return LUT[c <= 0 ? 0 : c >= 1 ? 4096 : (c * 4096 + 0.5) | 0];
}

/** How strongly each palette family is built on reflective guanine: silver and
 * azure fish are mirrors, reef yellows and embers mostly pigment. */
export const GUANINE: Record<number, number> = { 0: 1, 1: 0.6, 2: 0.3, 3: 0.35, 4: 0.9, 5: 0.55, 6: 0.3, 7: 0.6 };

export { clamp01, smoothstep } from '../surface/common.ts';

/** A stable hash of integer coordinates → [0, 1). */
export function hash3(x: number, y: number, z: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177) + Math.imul(seed, 144269504)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
