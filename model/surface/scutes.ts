/** Scutes (scale_type 9): keeled, posteriorly pointed bony plates in the drawing's
 * three rows a side (along the back, the flank and the belly's edge), the length
 * of the trunk except where a fin is rooted. The row on the back is one row, on
 * the midline.
 *
 * Each is a closed shell on the skin: a domed plate with a keel rising toward
 * its rear point, and an underside, sharing an outline sunk a little below the
 * skin. It is skin hardened, so it is painted as the skin it stands on: its UVs
 * are the body's (s, θ / 2π). */
import { CENTER_X, CENTER_Y, type Body3D } from '../frame3d.ts';
import type { Random } from '../../colour/random.ts';
import { grid as gridMesh, merge, mirrorZ } from '../mesh.ts';
import type { Point } from '../../fishdraw.ts';
import type { MeshData, Vec3 } from '../types.ts';
import type { BodyGrid } from './grid.ts';
import { TAU, clamp, smoothstep } from './common.ts';
import { distanceToPolyline } from '../paint/side.ts';

/** Height of each row, −1 back … 1 belly, as drawn (traits/textures.ts). */
const ROWS = { dorsal: -1, lateral: -0.12, ventrolateral: 0.74 } as const;

export interface Scute { row: keyof typeof ROWS; s: number; theta: number; length: number; width: number; keel: number }

/** Where the plates stand on the +Z flank. */
export function placeScutes(body: Body3D, grid: BodyGrid, random: Random, size: number): Scute[] {
  const out: Scute[] = [];
  for (const [row, height] of Object.entries(ROWS) as [keyof typeof ROWS, number][]) {
    for (let s = grid.gillMax + 0.02; ;) {
      const x = grid.colAt(s), taper = 0.45 + 0.55 * Math.sqrt(grid.girth[x] / grid.maxGirth);
      const step = size * taper * (0.88 + 0.24 * random.next()), centre = s + step / 2 / grid.ds[x];
      s += step / grid.ds[x];
      if (s > 0.98) break;
      const top = body.point(centre, 0)[1], bottom = body.point(centre, Math.PI)[1];
      const at: Point = [body.center(centre)[0] + CENTER_X, CENTER_Y - (top + (bottom - top) * (height + 1) / 2)];
      const width = Math.min(0.8 * step, 0.11 * grid.girth[grid.colAt(centre)]), length = Math.min(1.04 * step, 2.2 * width);
      // The plates on the sides lie flatter than the ridge of the back.
      const keel = width * (0.25 + 0.15 * random.next()) * (row === 'dorsal' ? 1 : 0.5);
      if (body.spec.fins.some(f => f.base.length > 1 && distanceToPolyline(at, f.base) < 0.7 * width)) continue;
      out.push({ row, s: centre, theta: row === 'dorsal' ? 0 : body.fromSide(...at).theta, length, width, keel });
    }
  }
  return out;
}

/** Whether a point of the skin lies under a plate. */
export function underScutes(body: Body3D, plates: readonly Scute[]): (s: number, theta: number) => boolean {
  const sizes = plates.map(p => ({ ...p, ...body.metric(p.s, p.theta) }));
  return (s, theta) => {
    const fold = theta > Math.PI ? TAU - theta : theta;
    return sizes.some(p => Math.hypot((s - p.s) * p.ds / p.length, (fold - p.theta) * p.dtheta / p.width) < 0.6);
  };
}

export function scuteMeshes(body: Body3D, plates: readonly Scute[], detail: 'preview' | 'full'): { row: keyof typeof ROWS; mesh: MeshData; far: boolean }[] {
  const [nx, ny] = detail === 'full' ? [17, 13] : [9, 7];
  return (Object.keys(ROWS) as (keyof typeof ROWS)[]).flatMap(row => {
    const on = plates.filter(p => p.row === row);
    if (!on.length) return [];
    const mesh = merge(on.map(p => plate(body, p, nx, ny))), one = { row, mesh, far: false };
    return row === 'dorsal' ? [one] : [one, { row, mesh: mirrorZ(mesh), far: true }];
  });
}

/** Half-width of the plate's outline at x ∈ [−1, 1] front → rear, ÷ half its
 * width: blunt ahead and drawn out to a point behind. */
function halfWidth(x: number): number {
  return Math.max(0.05, x < 0 ? Math.sqrt(1 - x * x) ** 1.4 : 1 - x);
}

function plate(body: Body3D, { s: s0, theta: theta0, length, width, keel }: Scute, nx: number, ny: number): MeshData {
  const { ds, dtheta } = body.metric(s0, theta0), thick = 0.07 * width, sink = 0.05 + 0.03 * width;
  const top: Vec3[] = [], under: Vec3[] = [], uv: [number, number][] = [];
  for (let i = 0; i < nx; i++) {
    const x = -Math.cos(Math.PI * i / (nx - 1)), s = clamp(s0 + x * length / 2 / ds, 0, 1);
    const rise = smoothstep(-1, 0.35, x) * (1 - 0.55 * smoothstep(0.6, 1, x));
    for (let j = 0; j < ny; j++) {
      const y = 2 * j / (ny - 1) - 1, theta = theta0 + y * halfWidth(x) * width / 2 / dtheta;
      const { point: p, normal: n } = body.relief.on(s, theta);
      const edge = i === 0 || i === nx - 1 || j === 0 || j === ny - 1, round = Math.max(0, 1 - y * y) * Math.max(0, 1 - x * x);
      const up = edge ? -sink : thick * round ** 0.4 + keel * rise * (1 - Math.abs(y)) ** 1.6 - sink * (1 - round ** 0.25);
      const down = edge ? -sink : -sink - (0.6 * thick + sink) * round;
      top.push([p[0] + n[0] * up, p[1] + n[1] * up, p[2] + n[2] * up]);
      under.push([p[0] + n[0] * down, p[1] + n[1] * down, p[2] + n[2] * down]);
      // The row on the back straddles the seam: its far half reads the near one's mirror.
      uv.push([s, Math.abs(theta) / TAU]);
    }
  }
  const axial = (q: Vec3) => body.axial(q[0]);
  const face = (p: Vec3[], flip: boolean) => gridMesh(nx, ny, (i, j) => ({ position: p[i * ny + j], uv: uv[i * ny + j] }), { axial, flip });
  return merge([face(top, false), face(under, true)]);
}
