/** Body height → tangent-space normal map. Same convention and formula as
 * raster.ts `heightToNormal` (tangent +u, bitangent +v, metric-true slopes),
 * but with the metric tabulated per column, which is several times faster at
 * 2048×1024 than a per-texel metric callback. */
import type { Field } from '../raster.ts';
import type { TextureMap } from '../types.ts';
import type { BodyGrid } from './grid.ts';

export function bodyNormalMap(height: Field, grid: BodyGrid, strength = 1): TextureMap {
  const { width: W, height: H, data } = height;
  const MR = 24;
  // ds per column at MR stations around (bilinear in the grid's metric).
  const dsTab = new Float32Array(W * MR), dv = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const u = (x + 0.5) / W;
    for (let j = 0; j < MR; j++) dsTab[x * MR + j] = grid.metric(u, (j + 0.5) / MR)[0];
    dv[x] = grid.metric(u, 0.5)[1];
  }
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const ym = ((y - 1 + H) % H) * W, yp = ((y + 1) % H) * W, row = y * W;
    let fy = (y + 0.5) / H * MR - 0.5;
    fy = ((fy % MR) + MR) % MR;
    const j0 = Math.floor(fy), j1 = (j0 + 1) % MR, ay = fy - j0;
    for (let x = 0; x < W; x++) {
      const du = dsTab[x * MR + j0] * (1 - ay) + dsTab[x * MR + j1] * ay;
      const xm = x > 0 ? x - 1 : 0, xp = x < W - 1 ? x + 1 : W - 1;
      const wx = Math.max(1e-9, (xp - xm) / W * du);
      const wy = Math.max(1e-9, 2 / H * dv[x]);
      const gx = (data[row + xp] - data[row + xm]) / wx * strength;
      const gy = (data[yp + x] - data[ym + x]) / wy * strength;
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const o = (row + x) * 4;
      out[o] = Math.round((-gx * inv * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((-gy * inv * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      out[o + 3] = 255;
    }
  }
  return { width: W, height: H, data: out, colorSpace: 'linear' };
}
