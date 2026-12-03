/** Head parts (docs/3d-plan.md §6): eyes, teeth, barbels and nostril rims. The
 * skin itself, with the mouth, is in body.ts.
 *
 * Parts (group / material):
 * - `teeth.upper`, `teeth.lower` (tooth / tooth) — both sides merged per row
 * - `eye`, `eye.pupil`, `eye.cornea` (eye / eye, pupil, cornea) on +Z, and the
 *   `.far` copies mirrored to −Z (`mirrored: true`); iris UVs (§16)
 * - `barbels` (barbel / barbel) — every barbel, both sides
 * - `nostrils` (head / body) — anterior nostril rims, both sides */
import { MATERIAL, type BuildContext, type MeshData, type Vec3 } from './types.ts';
import { merge, mirrorZ, setAxial, tube } from './mesh.ts';
import type { Relief } from './relief.ts';
import { SKIN, type Skin } from './body.ts';
import { poseMesh } from './head/mouth.ts';
import { eyeMeshes } from './head/eyes.ts';
import { teeth } from './head/teeth.ts';
import { barbelMesh, barbelPaths } from './head/barbels.ts';

export function buildHead(ctx: BuildContext): void {
  const { relief } = ctx.body;
  const skin = ctx.shared.extra[SKIN] as Skin;
  const axial = (X: number) => ctx.body.axial(X);
  const full = ctx.options.detail === 'full';
  const seg = ctx.detail.tubeSegments;

  const { length, spacing, upper, lower } = ctx.spec.head.teeth;
  if (upper || lower) {
    const rows = teeth(skin, length, spacing, full ? 8 : 5);
    if (upper) ctx.addPart({ name: 'teeth.upper', group: 'tooth', mesh: setAxial(rows.upper, axial), material: MATERIAL.tooth });
    if (lower) ctx.addPart({ name: 'teeth.lower', group: 'tooth', mesh: poseMesh(rows.lower, skin.jaws, axial), material: MATERIAL.tooth });
  }

  const eye = eyeMeshes(relief.orbit, ctx.detail.sphereSegments, axial);
  for (const [name, mesh, material] of [['eye', eye.ball, MATERIAL.eye], ['eye.pupil', eye.pupil, MATERIAL.pupil], ['eye.cornea', eye.cornea, MATERIAL.cornea]] as const) {
    ctx.addPart({ name, group: 'eye', mesh, material });
    ctx.addPart({ name: `${name}.far`, group: 'eye', mesh: mirrorZ(mesh), material, mirrored: true });
  }

  const paths = barbelPaths(ctx.body, skin);
  if (paths.length) {
    ctx.addPart({ name: 'barbels', group: 'barbel', mesh: merge(barbelMesh(paths, seg, axial)), material: MATERIAL.barbel });
  }

  const rims = nostrilRims(relief, Math.max(5, seg));
  if (rims) ctx.addPart({ name: 'nostrils', group: 'head', mesh: setAxial(rims, axial), material: MATERIAL.body });
}

/** Small raised rims around the anterior nostrils. */
function nostrilRims(relief: Relief, segments: number): MeshData | null {
  const n = relief.nostrils[1];
  if (!n) return null;
  const ring = Array.from({ length: 15 }, (_, k): Vec3 => {
    const a = k / 14 * Math.PI * 2;
    return relief.attach(n.x + Math.cos(a) * n.r, n.y + Math.sin(a) * 0.8 * n.r).point;
  });
  const one = tube(ring, 0.25 * n.r, { segments });
  // Painted as the skin it stands on.
  const { s, theta } = relief.body.fromSide(n.x, n.y, 1);
  for (let v = 0; v < one.uvs.length; v += 2) one.uvs.set([s, theta / (Math.PI * 2)], v);
  return merge([one, mirrorZ(one)]);
}
