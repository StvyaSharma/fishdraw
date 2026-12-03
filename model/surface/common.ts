/** Small numeric helpers shared by the relief generators. Everything here is
 * deterministic and allocation-free in the hot paths. */

export const TAU = Math.PI * 2;

export const clamp = (x: number, a: number, b: number) => x < a ? a : x > b ? b : x;
export const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** A 32-bit integer hash of up to three integers and a seed, as 0..1. */
export function hash3(seed: number, a: number, b: number, c = 0): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1274126177) + Math.imul(seed | 0, 144269504)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** Integer hash → second, third… independent values of the same cell. */
export function hashMore(h: number, k: number): number {
  let x = Math.imul((h * 4294967296) | 0, 0x27d4eb2d) ^ Math.imul(k + 1, 0x165667b1);
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d);
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39);
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}

/** Fades detail whose wavelength (world units) is too small for the texel size. */
export function bandLimit(wavelength: number, texel: number, lo = 2.2, hi = 4.5): number {
  return smoothstep(lo, hi, wavelength / Math.max(1e-9, texel));
}

/** exp(−t²). */
export const gauss = (t: number) => Math.exp(-t * t);

/** Cheap 2D value noise (one octave, smooth) in 0..1. */
export function vnoise2(seed: number, x: number, y: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  let u = x - xi, v = y - yi;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  const a = hash3(seed, xi, yi), b = hash3(seed, xi + 1, yi), c = hash3(seed, xi, yi + 1), d = hash3(seed, xi + 1, yi + 1);
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}
