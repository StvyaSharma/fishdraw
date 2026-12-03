/** Fin meshes: the thick membrane shell (front face, back face and rim — a
 * closed surface) and tapered tubes for rays and spines. */
import type { MeshData, Vec3 } from '../types.ts';
import { computeTangents, perpendicular, v3 } from '../mesh.ts';

export type UV = [number, number];

/** A mid-surface grid: rows along the rays (root → edge), columns along the base. */
export interface ShellGrid {
  rows: number;
  cols: number;
  /** Mid-surface points, row-major [r * cols + c]. */
  points: Vec3[];
  /** Half-thickness per point (> 0). */
  half: number[];
  uv: UV[];
  /** Normal of the front side (for orientation). */
  front: Vec3;
}

/** Closed shell around a mid-surface grid. Vertices are not shared between
 * the faces and the rim (crisp edges); positions coincide exactly, so the
 * shell welds watertight. */
export function shell(g: ShellGrid, axial: (p: Vec3) => number): MeshData {
  const { rows: R, cols: C, points: P } = g;
  const idx = (r: number, c: number) => r * C + c;
  // Mid-surface normals by central differences.
  const N: Vec3[] = new Array(R * C);
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    const du = v3.sub(P[idx(r, Math.min(C - 1, c + 1))], P[idx(r, Math.max(0, c - 1))]);
    const dv = v3.sub(P[idx(Math.min(R - 1, r + 1), c)], P[idx(Math.max(0, r - 1), c)]);
    let n = v3.cross(du, dv);
    if (v3.len(n) < 1e-10) {
      // Collapsed column/row: borrow a neighbour's span.
      const du2 = v3.sub(P[idx(Math.min(R - 1, r + 1), Math.min(C - 1, c + 1))], P[idx(Math.min(R - 1, r + 1), Math.max(0, c - 1))]);
      n = v3.cross(du2, dv);
    }
    n = v3.norm(n, g.front);
    if (v3.dot(n, g.front) < 0) n = v3.scale(n, -1);
    // Strongly folded grids can tilt; never let a normal go edge-on to the plane.
    if (v3.dot(n, g.front) < 0.2) n = v3.norm(v3.add(n, v3.scale(g.front, 0.4)), g.front);
    N[idx(r, c)] = n;
  }

  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], ax: number[] = [], tris: number[] = [];
  const push = (p: Vec3, n: Vec3, uv: UV) => {
    positions.push(p[0], p[1], p[2]); normals.push(n[0], n[1], n[2]); uvs.push(uv[0], uv[1]); ax.push(axial(p));
    return positions.length / 3 - 1;
  };
  // One consistent orientation for the whole shell: σ > 0 when (+c × +r)
  // points to the front side.
  let sigma = 0;
  for (let r = 0; r < R - 1; r++) for (let c = 0; c < C - 1; c++) {
    sigma += v3.dot(v3.cross(v3.sub(P[idx(r, c + 1)], P[idx(r, c)]), v3.sub(P[idx(r + 1, c)], P[idx(r, c)])), g.front);
  }
  const flip = sigma < 0;
  const tri = (a: number, b: number, c: number, reverse: boolean) => {
    if (reverse !== flip) tris.push(a, c, b); else tris.push(a, b, c);
  };

  const front: Vec3[] = P.map((p, i) => v3.add(p, v3.scale(N[i], g.half[i])));
  const back: Vec3[] = P.map((p, i) => v3.sub(p, v3.scale(N[i], g.half[i])));
  for (const side of [1, -1] as const) {
    const base = positions.length / 3;
    const pts = side > 0 ? front : back;
    for (let i = 0; i < R * C; i++) push(pts[i], side > 0 ? N[i] : v3.scale(N[i], -1), g.uv[i]);
    for (let r = 0; r < R - 1; r++) for (let c = 0; c < C - 1; c++) {
      const a = base + idx(r, c), b = base + idx(r + 1, c), cc = base + idx(r, c + 1), d = base + idx(r + 1, c + 1);
      tri(a, cc, b, side < 0); tri(b, cc, d, side < 0);
    }
  }

  // Rim: walk the grid boundary once round.
  const loop: [number, number][] = [];
  for (let c = 0; c < C; c++) loop.push([0, c]);
  for (let r = 1; r < R; r++) loop.push([r, C - 1]);
  for (let c = C - 2; c >= 0; c--) loop.push([R - 1, c]);
  for (let r = R - 2; r >= 1; r--) loop.push([r, 0]);
  const centre = P.reduce((s, p) => v3.add(s, p), [0, 0, 0] as Vec3).map(x => x / P.length) as Vec3;
  const outward = loop.map(([r, c]) => {
    const i = idx(r, c);
    const ri = r === 0 ? Math.min(1, R - 1) : r === R - 1 ? Math.max(0, R - 2) : r;
    const ci = c === 0 ? Math.min(1, C - 1) : c === C - 1 ? Math.max(0, C - 2) : c;
    const inner = P[idx(ri, ci)];
    let o = v3.sub(P[i], inner);
    o = v3.sub(o, v3.scale(N[i], v3.dot(o, N[i])));
    if (v3.len(o) < 1e-9) o = v3.sub(P[i], centre);
    return v3.norm(v3.sub(o, v3.scale(N[i], v3.dot(o, N[i]))), perpendicular(N[i]));
  });
  const m = loop.length;
  const rf: number[] = [], rb: number[] = [];
  for (let k = 0; k < m; k++) {
    const i = idx(loop[k][0], loop[k][1]);
    rf.push(push(front[i], outward[k], g.uv[i]));
    rb.push(push(back[i], outward[k], g.uv[i]));
  }
  for (let k = 0; k < m; k++) {
    const k1 = (k + 1) % m;
    // The loop runs counter-clockwise in (c, r): outward = loop tangent × front.
    tri(rf[k], rb[k1], rf[k1], false);
    tri(rf[k], rb[k], rb[k1], false);
  }
  const mesh: MeshData = {
    positions: new Float32Array(positions), normals: new Float32Array(normals), uvs: new Float32Array(uvs),
    indices: new Uint32Array(tris), axial: new Float32Array(ax),
  };
  return computeTangents(mesh);
}

/** A tapered tube along a 3D path with per-point radius and UV (rotation-
 * minimising frames). The start is capped with a fan; the end with a fan, or
 * closes to a point when the end radius is ~0. */
export function taperedTube(path: readonly Vec3[], radius: readonly number[], uv: readonly UV[], segments: number, axial: (p: Vec3) => number, up?: Vec3): MeshData | null {
  // Drop coincident points.
  const pts: Vec3[] = [], rad: number[] = [], tex: UV[] = [];
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    if (!p.every(Number.isFinite)) continue;
    if (pts.length && v3.len(v3.sub(p, pts[pts.length - 1])) < 1e-5) continue;
    pts.push(p); rad.push(Math.max(0, radius[i])); tex.push(uv[i]);
  }
  if (pts.length < 2) return null;
  const n = pts.length, seg = Math.max(3, segments);
  const T: Vec3[] = pts.map((_, i) => v3.norm(v3.sub(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]), [1, 0, 0]));
  const F: Vec3[] = [];
  let f0 = up ? v3.sub(up, v3.scale(T[0], v3.dot(up, T[0]))) : perpendicular(T[0]);
  F.push(v3.norm(f0, perpendicular(T[0])));
  for (let i = 1; i < n; i++) {
    const prev = F[i - 1];
    const f = v3.sub(prev, v3.scale(T[i], v3.dot(prev, T[i])));
    F.push(v3.norm(f, perpendicular(T[i])));
  }
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], ax: number[] = [], tris: number[] = [];
  const add = (p: Vec3, nn: Vec3, t: UV) => { positions.push(...p); normals.push(...nn); uvs.push(...t); ax.push(axial(p)); return positions.length / 3 - 1; };
  const tipClosed = rad[n - 1] < 1e-6;
  const ringCount = tipClosed ? n - 1 : n;
  const lens = [0];
  for (let i = 1; i < n; i++) lens.push(lens[i - 1] + v3.len(v3.sub(pts[i], pts[i - 1])));
  const ring: number[][] = [];
  for (let i = 0; i < ringCount; i++) {
    const B = v3.cross(T[i], F[i]);
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
    const slope = lens[i1] > lens[i0] ? (rad[i1] - rad[i0]) / (lens[i1] - lens[i0]) : 0;
    const row: number[] = [];
    for (let j = 0; j < seg; j++) {
      const a = j / seg * Math.PI * 2;
      const dir = v3.add(v3.scale(F[i], Math.cos(a)), v3.scale(B, Math.sin(a)));
      row.push(add(v3.add(pts[i], v3.scale(dir, rad[i])), v3.norm(v3.sub(dir, v3.scale(T[i], slope)), dir), tex[i]));
    }
    ring.push(row);
  }
  for (let i = 0; i < ringCount - 1; i++) for (let j = 0; j < seg; j++) {
    const j1 = (j + 1) % seg;
    const a = ring[i][j], b = ring[i + 1][j], c = ring[i][j1], d = ring[i + 1][j1];
    // around = F → B with B = T × F: (a, d, b) and (a, c, d) face outward.
    tris.push(a, d, b, a, c, d);
  }
  // Start cap.
  const s0 = add(pts[0], v3.scale(T[0], -1), tex[0]);
  const capRing = ring[0].map(k => add([positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]], v3.scale(T[0], -1), tex[0]));
  for (let j = 0; j < seg; j++) tris.push(s0, capRing[(j + 1) % seg], capRing[j]);
  if (tipClosed) {
    const tip = add(pts[n - 1], T[n - 1], tex[n - 1]);
    const last = ring[ringCount - 1];
    for (let j = 0; j < seg; j++) tris.push(last[j], last[(j + 1) % seg], tip);
  } else {
    const e0 = add(pts[n - 1], T[n - 1], tex[n - 1]);
    const capEnd = ring[n - 1].map(k => add([positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]], T[n - 1], tex[n - 1]));
    for (let j = 0; j < seg; j++) tris.push(e0, capEnd[j], capEnd[(j + 1) % seg]);
  }
  const mesh: MeshData = {
    positions: new Float32Array(positions), normals: new Float32Array(normals), uvs: new Float32Array(uvs),
    indices: new Uint32Array(tris), axial: new Float32Array(ax),
  };
  return computeTangents(mesh);
}
