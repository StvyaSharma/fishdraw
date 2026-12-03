/** Binary STL: every part merged into one triangle soup for 3D printing.
 *
 * Coordinates are rotated from the model's Y-up world to the Z-up convention
 * slicers expect (X stays head → tail, the fish's back points along +Z), in
 * model units (one construction unit — read as a millimetre).
 *
 * Watertightness caveat: STL has no topology. The body loft is closed and the
 * fins are thickened shells, but parts are merged, not boolean-unioned, so fins,
 * eyes and teeth overlap the body. Most slicers union overlapping shells; for
 * CAD use, run a mesh repair/union first. Transparent shells (corneas) are
 * included and print solid. */
import type { FishModel } from '../types.ts';
import { exportableParts } from './gltf.ts';

export interface STLOptions {
  /** Multiplies every coordinate (default 1: one model unit = 1 mm). */
  scale?: number;
  /** Leave out parts by group, e.g. `['mouth']`. */
  excludeGroups?: readonly string[];
}

/** Triangles the STL will contain. */
export function stlTriangleCount(model: FishModel, options: STLOptions = {}): number {
  return exportableParts(model).filter(p => !options.excludeGroups?.includes(p.group))
    .reduce((n, p) => n + p.mesh.indices.length / 3, 0);
}

export function exportSTL(model: FishModel, options: STLOptions = {}): Uint8Array {
  const parts = exportableParts(model).filter(p => !options.excludeGroups?.includes(p.group));
  const count = stlTriangleCount(model, options);
  const scale = options.scale ?? 1;
  const out = new Uint8Array(84 + count * 50);
  const dv = new DataView(out.buffer);
  const header = `fishdraw STL ${model.seed}`.slice(0, 80);
  for (let i = 0; i < header.length; i++) out[i] = header.charCodeAt(i) & 0x7f;
  dv.setUint32(80, count, true);
  let o = 84;
  for (const part of parts) {
    const p = part.mesh.positions, idx = part.mesh.indices;
    for (let t = 0; t < idx.length; t += 3) {
      // Y-up → Z-up: (x, y, z) → (x, −z, y), a proper rotation (winding kept).
      const v = [idx[t], idx[t + 1], idx[t + 2]].map(i => [p[i * 3] * scale, -p[i * 3 + 2] * scale, p[i * 3 + 1] * scale]);
      const ax = v[1][0] - v[0][0], ay = v[1][1] - v[0][1], az = v[1][2] - v[0][2];
      const bx = v[2][0] - v[0][0], by = v[2][1] - v[0][1], bz = v[2][2] - v[0][2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const l = Math.hypot(nx, ny, nz);
      if (l > 0 && Number.isFinite(l)) { nx /= l; ny /= l; nz /= l; } else { nx = ny = nz = 0; }
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
      o += 12;
      for (const [x, y, z] of v) {
        dv.setFloat32(o, x, true); dv.setFloat32(o + 4, y, true); dv.setFloat32(o + 8, z, true);
        o += 12;
      }
      dv.setUint16(o, 0, true);
      o += 2;
    }
  }
  return out;
}
