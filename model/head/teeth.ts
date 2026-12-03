/** Teeth (docs/3d-plan.md §6): back-curved cones standing on both jaws, just
 * inside the lips. They are as long and as close as the 2D teeth, spaced along
 * the jaw's edge itself (which turns round the front of the mouth), longest
 * ahead of the middle and shrinking to the corner and the tip. The rows
 * interlock. Each row (both
 * sides) is one mesh; the lower row is built on the closed jaw (`poseMesh` opens it). */
import type { MeshData, Vec3 } from '../types.ts';
import { merge, mirrorZ, tube, v3 } from '../mesh.ts';
import type { Skin } from '../body.ts';

export function teeth({ edges, jaws }: Skin, length: number, spacing: number, segments: number): { upper: MeshData; lower: MeshData } {
  // The jaw's edge, corner → front, by arc length.
  const rim = edges.rim.map(pair => pair[0]), arc = [0];
  for (let i = 1; i < rim.length; i++) arc.push(arc[i - 1] + v3.len(v3.sub(rim[i], rim[i - 1])));
  const total = arc[arc.length - 1];
  const at = (d: number): Vec3 => {
    let i = 0;
    while (i < rim.length - 2 && arc[i + 1] < d) i++;
    return v3.lerp(rim[i], rim[i + 1], Math.min(1, Math.max(0, (d - arc[i]) / Math.max(1e-9, arc[i + 1] - arc[i]))));
  };
  const back: Vec3 = v3.norm([jaws.corner[0] - jaws.tip[0], jaws.corner[1] - jaws.tip[1], 0]);
  let down: Vec3 = [-back[1], back[0], 0];
  if (jaws.belowCut(jaws.corner[0] + down[0], jaws.corner[1] + down[1]) < 0) down = v3.scale(down, -1);
  const n = Math.max(2, Math.floor(total / Math.max(1, spacing)));
  const row = (out: Vec3, phase: number): MeshData => {
    const one = merge(Array.from({ length: n }, (_, k) => {
      const t = (k + phase) / n, d = t * total, edge = at(d);
      const along = v3.norm(v3.sub(at(d + 0.01 * total), at(d - 0.01 * total)));
      let inward = v3.norm(v3.cross(out, along));
      if (v3.dot(inward, [back[0], back[1], -1]) < 0) inward = v3.scale(inward, -1);
      // Never longer than the jaw it stands on is stout.
      const full = Math.min(0.4 * length, 0.09 * jaws.length, 0.25 * jaws.depth);
      const len = full * (0.2 + 0.8 * Math.sin(Math.PI * t ** 1.4));
      const radius = Math.min(0.3 * len, 0.36 * total / n, 0.45 * edge[2]);
      const root = v3.add(edge, v3.scale(inward, Math.min(1.8 * radius, 0.6 * edge[2])));
      const path = [-0.06, 0.1, 0.35, 0.7, 1].map(f => v3.add(root, v3.add(v3.scale(out, f * len), v3.scale(back, 0.2 * f * f * len))));
      return tube(path, f => radius * (1 - f) ** 0.8, { segments, capStart: true });
    }));
    return merge([one, mirrorZ(one)]);
  };
  return { upper: row(down, 0.75), lower: row(v3.scale(down, -1), 0.25) };
}
