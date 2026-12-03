/** Barbels (docs/3d-plan.md §6): tapered tubes along the 2D centrelines, lifted
 * into 3D so the side view still matches the drawing.
 * - moustache (maxillary): from the mouth corner, both sides,
 *   sweeping out from the head and drooping toward the tip;
 * - chin: every 2D chin barbel becomes a pair on the underside of the lower jaw
 *   (posed with it), the pairs spread across the chin and splay outward;
 * - snout (`barbel_type` 1): the four sturgeon barbels in two pairs along the upper
 *   jaw's edge, just behind its tip.
 * Width: the spec's root width, tapering linearly to a rounded tip. */
import type { BarbelSpec, Point } from '../../fishdraw.ts';
import type { MeshData, Vec3 } from '../types.ts';
import { setAxial, tube } from '../mesh.ts';
import { CENTER_X, CENTER_Y, type Body3D } from '../frame3d.ts';
import { mix } from '../surface/common.ts';
import type { Skin } from '../body.ts';

export interface BarbelPath {
  kind: BarbelSpec['kind'];
  /** Root → tip, world space; `path[0]` is buried slightly below the skin. */
  path: Vec3[];
  /** The root point on the skin (body or posed jaw). */
  root: Vec3;
  /** Which surface the root sits on. */
  on: 'body' | 'jaw';
  radius: number;
}

const toW = (p: Point): [number, number] => [p[0] - CENTER_X, CENTER_Y - p[1]];

/** Lift a 2D centreline onto a 3D root: keep its side-view shape relative to its
 * root, add outward splay `out(arc)` in Z (signed) and droop in Y. */
function lift(line: readonly Point[], root: Vec3, inward: Vec3, splay: number, droop: number, side: 1 | -1): Vec3[] {
  const w = line.map(toW);
  const arcs = [0];
  for (let i = 1; i < w.length; i++) arcs.push(arcs[i - 1] + Math.hypot(w[i][0] - w[i - 1][0], w[i][1] - w[i - 1][1]));
  const total = arcs[arcs.length - 1] || 1;
  // It rises out of the skin over four radii: a kink there would fold the tube.
  const rise = 4 * Math.hypot(...inward);
  return w.map((p, i): Vec3 => {
    const t = arcs[i] / total, sunk = Math.max(0, 1 - arcs[i] / rise);
    return [
      root[0] + (p[0] - w[0][0]) + sunk * inward[0],
      root[1] + (p[1] - w[0][1]) - droop * total * t * t + sunk * inward[1],
      root[2] + side * splay * arcs[i] + sunk * inward[2],
    ];
  });
}

export function barbelPaths(body: Body3D, { jaws }: Skin): BarbelPath[] {
  const out: BarbelPath[] = [];
  const specs = body.spec.head.barbels;
  const { mouth } = body.anatomy;
  const chin = specs.filter(b => b.kind === 'chin');
  const snout = specs.filter(b => b.kind === 'snout');
  const inward = (n: Vec3, r: number): Vec3 => [-n[0] * r, -n[1] * r, -n[2] * r];
  for (const b of specs) {
    if (b.kind !== 'moustache' || b.centerline.length < 2) continue;
    const { point, normal } = body.relief.attach(...mouth.corner), r = b.width / 2;
    for (const side of [1, -1] as const) {
      const root: Vec3 = [point[0], point[1], side * point[2]], n: Vec3 = [normal[0], normal[1], side * normal[2]];
      out.push({ kind: 'moustache', root, on: 'body', radius: r, path: lift(b.centerline, root, inward(n, r), 0.42, 0.08, side) });
    }
  }
  // Chin: midway along the lower jaw's outline, the pairs spread across it.
  const s = body.sAtX(mix(mouth.tip[0], mouth.throat[0], 0.5));
  chin.forEach((b, k) => {
    if (b.centerline.length < 2) return;
    for (const side of [1, -1] as const) {
      const theta = Math.PI - side * (0.1 + 0.12 * k), { point, normal: n } = body.relief.on(s, theta), r = b.width / 2;
      const root = jaws.pose(point);
      out.push({ kind: 'chin', root, on: 'jaw', radius: r, path: lift(b.centerline, root, inward(n, r), 0.14 + 0.07 * k, 0.05, side) });
    }
  });
  // Snout: in pairs along the underside of the upper jaw's edge, back from its tip.
  snout.forEach((b, k) => {
    if (b.centerline.length < 2) return;
    const along = 0.1 + 0.1 * (k >> 1), side = k & 1 ? -1 : 1;
    const at = body.relief.attach(mix(mouth.tip[0], mouth.corner[0], along), mix(mouth.tip[1], mouth.corner[1], along) - 0.05 * (mouth.throat[1] - mouth.corner[1]));
    const root: Vec3 = [at.point[0], at.point[1], side * at.point[2]], n: Vec3 = [at.normal[0], at.normal[1], side * at.normal[2]], r = b.width / 2;
    out.push({ kind: 'snout', root, on: 'body', radius: r, path: lift(b.centerline, root, inward(n, r), 0.15, 0.03, side) });
  });
  return out;
}

export function barbelMesh(paths: readonly BarbelPath[], segments: number, axial: (X: number) => number): MeshData[] {
  // Each hangs free and goes with the section it is rooted in.
  return paths.map(b => {
    const m = tube(b.path, t => mix(b.radius, 0.1 * b.radius, t), { segments: Math.max(4, segments), capStart: true, capEnd: true });
    return setAxial(m, () => axial(b.root[0]));
  });
}
