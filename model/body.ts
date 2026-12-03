/** The skin (docs/3d-plan.md §5, §17): the Body3D surface as one closed mesh,
 * with edges along the lines where the form changes sharply (gill cover, orbit,
 * mouth), moved by the one relief function and the lips, then divided into the head and
 * trunk (`body`) and the lower jaw (`jaw`). */
import { CENTER_X, CENTER_Y, type Body3D } from './frame3d.ts';
import { MATERIAL, type BuildContext, type MeshData, type Vec3 } from './types.ts';
import { perpendicular, setAxial, v3 } from './mesh.ts';
import { Jaws, divide, mouthLining, poseMesh, warp, type MouthEdges } from './head/mouth.ts';

const TAU = Math.PI * 2;

/** What the head parts need of the skin (`ctx.shared.extra['skin']`). */
export interface Skin { jaws: Jaws; edges: MouthEdges }
export const SKIN = 'skin';

export function buildBody(ctx: BuildContext): void {
  const { body, detail } = ctx;
  const full = ctx.options.detail === 'full';
  const jaws = new Jaws(body);
  const surface = loft(body, detail.stations, detail.around);
  edgesOf(surface, body, jaws);
  const skin = displace(surface, body, jaws);
  const { head, jaw, edges } = divide(skin, surface.points, jaws);
  const lining = mouthLining(body, edges, jaws, full ? 12 : 6);
  const axial = (X: number) => body.axial(X);
  ctx.addPart({ name: 'body', group: 'body', mesh: head, material: MATERIAL.body });
  ctx.addPart({ name: 'mouth', group: 'mouth', mesh: lining.roof, material: MATERIAL.mouth });
  ctx.addPart({ name: 'jaw', group: 'head', mesh: poseMesh(jaw, jaws, axial), material: MATERIAL.body });
  ctx.addPart({ name: 'jaw.inner', group: 'mouth', mesh: poseMesh(lining.floor, jaws, axial), material: MATERIAL.mouth });
  ctx.shared.extra[SKIN] = { jaws, edges } satisfies Skin;
}

/** A triangle mesh under construction: positions, (s, v), indices, and which
 * line each vertex on one lies along (JOINT: several). */
interface Surface { points: number[]; uv: number[]; tris: number[]; lines: Map<number, object> }
const JOINT = {};

/** The smooth body: rings at s = i/S of N + 1 vertices (v = j/N, the last
 * doubling the first), closed at the snout by a pole and at the peduncle by the
 * last ring having no width. The two flanks mirror each other exactly. */
export function loft(body: Body3D, stations: number, around: number): Surface {
  const S = stations, N = around, points: number[] = [], uv: number[] = [], tris: number[] = [];
  for (let i = 1; i <= S; i++) {
    const half = Array.from({ length: N / 2 + 1 }, (_, j) => body.point(i / S, j / N * TAU));
    for (let j = 0; j <= N; j++) {
      const [X, Y, Z] = half[Math.min(j, N - j)], mid = j % (N / 2) === 0 || i === S;
      points.push(X, Y, mid ? 0 : j < N / 2 ? Z : -Z);
      uv.push(i / S, j / N);
    }
  }
  const R = (i: number, j: number) => (i - 1) * (N + 1) + j;
  for (let i = 1; i < S; i++) for (let j = 0; j < N; j++) {
    const a = R(i, j), b = R(i + 1, j), c = R(i, j + 1), d = R(i + 1, j + 1);
    if (j % (N / 2) < N / 4) tris.push(a, c, b, b, c, d); else tris.push(a, d, b, a, c, d);
  }
  const tip = body.point(0, 0);
  for (let j = 0; j < N; j++) {
    points.push(...tip); uv.push(0, (j + 0.5) / N);
    tris.push(R(1, j), S * (N + 1) + j, R(1, j + 1));
  }
  return { points, uv, tris, lines: new Map() };
}

/** Cut the triangles along f(X, Y) = 0 wherever `where` holds on the line. A
 * vertex close to the line for its edges' length moves onto it (along the line
 * it is on already, if any): cutting beside it would leave a sliver, whose plane
 * says nothing of the form. */
function cut(m: Surface, f: (X: number, Y: number) => number, where: (X: number, Y: number) => boolean): void {
  const { points, uv, tris, lines } = m, line = {};
  const value = new Float64Array(points.length / 3);
  for (let v = 0; v < value.length; v++) { const d = f(points[v * 3], points[v * 3 + 1]); value[v] = Math.abs(d) < 1e-3 ? 0 : d; }
  // For each vertex, the edge across which the line is closest to it.
  const to = new Int32Array(value.length).fill(-1), at = new Float64Array(value.length).fill(0.1);
  for (let t = 0; t < tris.length; t++) {
    const a = tris[t], b = tris[t - t % 3 + (t + 1) % 3];
    if (!(value[a] * value[b] < 0)) continue;
    for (const [p, q] of [[a, b], [b, a]]) {
      const k = value[p] / (value[p] - value[q]), onMidline = points[p * 3 + 2] === 0;
      const free = !lines.has(p) || (lines.get(p) === lines.get(q) && lines.get(p) !== JOINT);
      if (k < at[p] && free && uv[p * 2] > 0 && (!onMidline || points[q * 3 + 2] === 0)) { at[p] = k; to[p] = q; }
    }
  }
  /** X, Y, Z, s, v at fraction k along an edge. The snout's tip has every v. */
  const between = (a: number, b: number, k: number): number[] => {
    const lerp = (x: number, y: number) => x + (y - x) * k;
    const v = (p: number, q: number) => uv[(uv[p * 2] === 0 ? q : p) * 2 + 1];
    return [0, 1, 2].map(c => lerp(points[a * 3 + c], points[b * 3 + c])).concat(lerp(uv[a * 2], uv[b * 2]), lerp(v(a, b), v(b, a)));
  };
  const moved = new Map<number, number[]>();
  for (let v = 0; v < to.length; v++) {
    const q = to[v];
    if (q < 0) continue;
    const p = between(v, q, at[v]);
    if (where(p[0], p[1])) moved.set(v, p);
  }
  for (const [v, [X, Y, Z, s, t]] of moved) {
    value[v] = 0;
    points.splice(v * 3, 3, X, Y, Z); uv.splice(v * 2, 2, s, t);
    lines.set(v, lines.has(v) ? JOINT : line);
  }
  const made = new Map<number, number>(), n = value.length;
  const split = (a: number, b: number): number => {
    if (!(value[a] * value[b] < 0)) return -1;
    if (a > b) [a, b] = [b, a];
    const key = a * n + b, hit = made.get(key);
    if (hit !== undefined) return hit;
    const t = value[a] / (value[a] - value[b]);
    const p = between(a, b, t), id = where(p[0], p[1]) ? points.length / 3 : -1;
    if (id >= 0) { points.push(...p.slice(0, 3)); uv.push(p[3], p[4]); lines.set(id, lines.has(a) && lines.get(a) === lines.get(b) ? JOINT : line); }
    made.set(key, id);
    return id;
  };
  const apart = (a: number, b: number) => Math.hypot(points[a * 3] - points[b * 3], points[a * 3 + 1] - points[b * 3 + 1], points[a * 3 + 2] - points[b * 3 + 2]);
  for (let t = 0, end = tris.length; t < end; t += 3) {
    let v = [tris[t], tris[t + 1], tris[t + 2]];
    let e = [split(v[0], v[1]), split(v[1], v[2]), split(v[2], v[0])];
    const count = e.filter(x => x >= 0).length;
    if (!count) continue;
    // Turn the triangle so that edge 0 is cut, and edge 2 if two are.
    while (e[0] < 0 || (count === 2 && e[2] < 0)) { v = [v[1], v[2], v[0]]; e = [e[1], e[2], e[0]]; }
    const [a, b, c] = v;
    [tris[t], tris[t + 1], tris[t + 2]] = [a, e[0], count === 1 ? c : e[2]];
    if (count === 1) tris.push(e[0], b, c);
    // The shorter diagonal, so that mirrored triangles split alike.
    else if (apart(e[0], c) <= apart(b, e[2])) tris.push(e[0], b, c, e[0], c, e[2]);
    else tris.push(e[0], b, e[2], b, c, e[2]);
  }
}

/** Mesh edges along the anatomy's sharp lines. */
function edgesOf(m: Surface, body: Body3D, jaws: Jaws): void {
  const { anatomy: a, relief } = body, { eye } = a, { orbit } = relief;
  const side = (f: (x: number, y: number) => number) => (X: number, Y: number) => f(X + CENTER_X, CENTER_Y - Y);
  const near = (k: number) => side((x, y) => k * eye.r - Math.hypot(x - eye.x, y - eye.y));
  const inside = near(2.2);
  const margin = 0.2 * jaws.length;
  cut(m, (X, Y) => jaws.belowCut(X, Y), (X, Y) => jaws.aheadOfThroat(X, Y) > -margin && jaws.reach(X, Y) < 2);
  cut(m, (X, Y) => jaws.aheadOfThroat(X, Y), (X, Y) => jaws.belowCut(X, Y) > -margin);
  for (const k of [0.8, 1, 1.12, 1.2, 1.35, 1.6]) cut(m, side((x, y) => orbit.ring(x, y, k)), (X, Y) => inside(X, Y) > 0);
  for (const d of [-0.5, 0, 0.5, 1]) cut(m, side((x, y) => a.behindGill(x, y) - d * relief.step), () => true);
  for (const d of [-0.6, 0.6]) cut(m, (X, Y) => jaws.belowCut(X, Y) - d * jaws.lipWidth, (X, Y) => jaws.reach(X, Y) > 0.1 && jaws.reach(X, Y) < 1);
}

/** Move the smooth surface by the relief, then grow the lips; normals and
 * tangents come from the moved frame. */
function displace(m: Surface, body: Body3D, jaws: Jaws): MeshData {
  const n = m.points.length / 3;
  const positions = new Float32Array(m.points), normals = new Float32Array(n * 3), tangents = new Float32Array(n * 4), axial = new Float32Array(n);
  const tips: number[] = [];
  for (let k = 0; k < n; k++) {
    const p: Vec3 = [m.points[k * 3], m.points[k * 3 + 1], m.points[k * 3 + 2]], s = m.uv[k * 2], theta = m.uv[k * 2 + 1] * TAU;
    if (s === 0) { tips.push(k); continue; }
    const f = body.frame(s, theta), { point, normal, tangent } = body.relief.apply(p, f.tangent, f.bitangent);
    positions.set(point, k * 3); normals.set(normal, k * 3); tangents.set([...tangent, -1], k * 4);
  }
  const skin = warp({ positions, normals, tangents, axial, uvs: new Float32Array(m.uv), indices: new Uint32Array(m.tris) }, p => jaws.swell(p));
  setAxial(skin, X => body.axial(X));
  // The snout's tip, where the loft has no frame, faces as the triangles round it do.
  const tip = new Set(tips), at = (k: number): Vec3 => [skin.positions[k * 3], skin.positions[k * 3 + 1], skin.positions[k * 3 + 2]];
  let normal: Vec3 = [0, 0, 0];
  for (let t = 0; t < m.tris.length; t += 3) {
    const tri = m.tris.slice(t, t + 3);
    if (tri.some(k => tip.has(k))) normal = v3.add(normal, v3.cross(v3.sub(at(tri[1]), at(tri[0])), v3.sub(at(tri[2]), at(tri[0]))));
  }
  normal = v3.norm([normal[0], normal[1], 0]);
  for (const k of tips) {
    const theta = m.uv[k * 2 + 1] * TAU, out: Vec3 = [0, Math.cos(theta), Math.sin(theta)];
    skin.normals.set(normal, k * 3);
    skin.tangents!.set([...v3.norm(v3.sub(out, v3.scale(normal, v3.dot(out, normal))), perpendicular(normal)), -1], k * 4);
  }
  return skin;
}
