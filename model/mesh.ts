/** Mesh construction helpers. All produce `MeshData` (types.ts) with CCW
 * outward winding and xyzw tangents (bitangent = w·cross(n, t) along +v). */
import type { MeshData, Vec3 } from './types.ts';

export const v3 = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a: Vec3) => Math.hypot(a[0], a[1], a[2]),
  norm: (a: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-12 && Number.isFinite(l) ? [a[0] / l, a[1] / l, a[2] / l] : [...fallback];
  },
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};

/** Any vector perpendicular to `n` (unit). */
export function perpendicular(n: Vec3): Vec3 {
  const a: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return v3.norm(v3.cross(n, a));
}

/** A vertex for `grid`: position plus optional analytic normal / tangent. */
export interface GridVertex { position: Vec3; normal?: Vec3; tangent?: [number, number, number, number]; uv?: [number, number]; axial?: number }

export interface GridOptions {
  /** Join the last column back to the first (no seam duplicate is created; the
   * caller decides whether to pass a duplicate seam column for UVs). */
  wrapColumns?: boolean;
  /** Flip triangle winding. */
  flip?: boolean;
  /** axial for vertices that don't set it. */
  axial?: (p: Vec3) => number;
}

/** A structured rows × cols grid → MeshData. Rows run along u (i), columns
 * along v (j). Default triangles are (a, c, b) per quad, which face outward
 * when +i × +j points *into* the surface — the body loft's convention (s along
 * +X, θ going dorsal → +Z → ventral). Use `flip` for the opposite orientation.
 * Missing normals are computed from faces; missing tangents from UVs. */
export function grid(rows: number, cols: number, vertex: (i: number, j: number) => GridVertex, options: GridOptions = {}): MeshData {
  const n = rows * cols;
  const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), uvs = new Float32Array(n * 2);
  const tangents = new Float32Array(n * 4), axial = new Float32Array(n);
  let haveNormals = true, haveTangents = true;
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const k = i * cols + j;
    const vx = vertex(i, j);
    positions.set(vx.position, k * 3);
    if (vx.normal) normals.set(vx.normal, k * 3); else haveNormals = false;
    if (vx.tangent) tangents.set(vx.tangent, k * 4); else haveTangents = false;
    uvs.set(vx.uv ?? [rows > 1 ? i / (rows - 1) : 0, cols > 1 ? j / (cols - 1) : 0], k * 2);
    axial[k] = vx.axial ?? options.axial?.(vx.position) ?? 0;
  }
  const quads = (rows - 1) * (options.wrapColumns ? cols : cols - 1);
  const indices = new Uint32Array(quads * 6);
  let t = 0;
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < (options.wrapColumns ? cols : cols - 1); j++) {
      const j1 = (j + 1) % cols;
      const a = i * cols + j, b = (i + 1) * cols + j, c = i * cols + j1, d = (i + 1) * cols + j1;
      if (options.flip) indices.set([a, b, c, b, d, c], t);
      else indices.set([a, c, b, b, c, d], t);
      t += 6;
    }
  }
  const mesh: MeshData = { positions, normals, uvs, indices, axial };
  if (!haveNormals) computeNormals(mesh);
  if (haveTangents) mesh.tangents = tangents; else computeTangents(mesh);
  return mesh;
}

export interface TubeOptions {
  /** Segments around the tube. */
  segments?: number;
  /** Close the start / end with a cap (a fan to a point when radius ≈ 0 there). */
  capStart?: boolean;
  capEnd?: boolean;
  axial?: (p: Vec3) => number;
  /** Initial "up" for the rotation-minimising frame. */
  up?: Vec3;
}

/** A tube along a 3D polyline. `radius(t)` with t 0..1 by arc length. UV: u
 * along the tube (0..1), v around. Frames are rotation-minimising (double
 * reflection), so tubes do not twist. */
export function tube(path: readonly Vec3[], radius: number | ((t: number) => number), options: TubeOptions = {}): MeshData {
  const pts = dedupe(path);
  const R = typeof radius === 'number' ? () => radius : radius;
  const seg = Math.max(3, options.segments ?? 8);
  if (pts.length < 2) pts.push(v3.add(pts[0] ?? [0, 0, 0], [1e-3, 0, 0]));
  const lens = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + v3.len(v3.sub(pts[i], pts[i - 1])));
  const total = lens[lens.length - 1] || 1;
  const tangentAt = (i: number) => v3.norm(v3.sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]), [1, 0, 0]);
  // Rotation-minimising frames.
  const T: Vec3[] = pts.map((_, i) => tangentAt(i));
  const N: Vec3[] = [];
  let up = options.up ? v3.norm(options.up) : perpendicular(T[0]);
  up = v3.norm(v3.sub(up, v3.scale(T[0], v3.dot(up, T[0]))), perpendicular(T[0]));
  N.push(up);
  for (let i = 0; i < pts.length - 1; i++) {
    const v1 = v3.sub(pts[i + 1], pts[i]);
    const c1 = v3.dot(v1, v1) || 1e-12;
    const rL = v3.sub(N[i], v3.scale(v1, 2 / c1 * v3.dot(v1, N[i])));
    const tL = v3.sub(T[i], v3.scale(v1, 2 / c1 * v3.dot(v1, T[i])));
    const v2 = v3.sub(T[i + 1], tL);
    const c2 = v3.dot(v2, v2);
    const n = c2 < 1e-12 ? rL : v3.sub(rL, v3.scale(v2, 2 / c2 * v3.dot(v2, rL)));
    N.push(v3.norm(v3.sub(n, v3.scale(T[i + 1], v3.dot(n, T[i + 1]))), perpendicular(T[i + 1])));
  }
  const rows = pts.length, cols = seg + 1;
  const radii = lens.map(l => Math.max(0, R(l / total)));
  // Slope of the radius gives the normal its tilt along the tube.
  const body = grid(rows, cols, (i, j) => {
    const a = (j / seg) * Math.PI * 2;
    const B = v3.cross(T[i], N[i]);
    const dir = v3.add(v3.scale(N[i], Math.cos(a)), v3.scale(B, Math.sin(a)));
    const i0 = Math.max(0, i - 1), i1 = Math.min(rows - 1, i + 1);
    const dl = lens[i1] - lens[i0];
    const slope = dl > 0 ? (radii[i1] - radii[i0]) / dl : 0;
    const normal = v3.norm(v3.sub(dir, v3.scale(T[i], slope)), dir);
    const tangent = T[i];
    const p = v3.add(pts[i], v3.scale(dir, radii[i]));
    return { position: p, normal, tangent: [tangent[0], tangent[1], tangent[2], 1], uv: [lens[i] / total, j / seg], axial: options.axial?.(pts[i]) };
  });
  // Winding: +i along the tube, +j counter-clockwise around T, so +i × +j points
  // inward and grid's default (a, c, b) faces outward.
  fixTangentHandedness(body);
  const parts = [body];
  const cap = (i: number, sign: 1 | -1) => {
    const center = pts[i];
    const n = v3.scale(T[i], sign);
    const ring: Vec3[] = [];
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const B = v3.cross(T[i], N[i]);
      ring.push(v3.add(center, v3.scale(v3.add(v3.scale(N[i], Math.cos(a)), v3.scale(B, Math.sin(a))), radii[i])));
    }
    parts.push(fan(center, ring, n, options.axial));
  };
  if (options.capStart && radii[0] > 1e-9) cap(0, -1);
  if (options.capEnd && radii[rows - 1] > 1e-9) cap(rows - 1, 1);
  return merge(parts);
}

/** A flat fan from `center` to a closed ring (last = first allowed), facing `normal`. */
export function fan(center: Vec3, ring: readonly Vec3[], normal: Vec3, axial?: (p: Vec3) => number): MeshData {
  const m = ring.length;
  const n = m + 1;
  const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), uvs = new Float32Array(n * 2), ax = new Float32Array(n);
  positions.set(center, 0); normals.set(normal, 0); uvs.set([0.5, 0.5], 0); ax[0] = axial?.(center) ?? 0;
  const t = perpendicular(normal), b = v3.cross(normal, t);
  for (let j = 0; j < m; j++) {
    positions.set(ring[j], (j + 1) * 3); normals.set(normal, (j + 1) * 3);
    const d = v3.sub(ring[j], center);
    const r = Math.max(1e-9, ...ring.map(p => v3.len(v3.sub(p, center))));
    uvs.set([0.5 + v3.dot(d, t) / r * 0.5, 0.5 + v3.dot(d, b) / r * 0.5], (j + 1) * 2);
    ax[j + 1] = axial?.(ring[j]) ?? 0;
  }
  const tris: number[] = [];
  for (let j = 0; j < m - 1; j++) {
    const a = j + 1, c = j + 2;
    const e = v3.cross(v3.sub(ring[j], center), v3.sub(ring[j + 1], center));
    if (v3.dot(e, normal) >= 0) tris.push(0, a, c); else tris.push(0, c, a);
  }
  const mesh: MeshData = { positions, normals, uvs, indices: new Uint32Array(tris), axial: ax };
  computeTangents(mesh);
  return mesh;
}

function dedupe(path: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of path) {
    if (!p.every(Number.isFinite)) continue;
    if (!out.length || v3.len(v3.sub(p, out[out.length - 1])) > 1e-6) out.push([p[0], p[1], p[2]]);
  }
  return out;
}

/** Concatenate meshes (tangents are kept only if every input has them). */
export function merge(meshes: readonly MeshData[]): MeshData {
  let nv = 0, ni = 0;
  for (const m of meshes) { nv += m.positions.length / 3; ni += m.indices.length; }
  const out: MeshData = {
    positions: new Float32Array(nv * 3), normals: new Float32Array(nv * 3), uvs: new Float32Array(nv * 2),
    indices: new Uint32Array(ni), axial: new Float32Array(nv),
  };
  const withTangents = meshes.length > 0 && meshes.every(m => m.tangents);
  if (withTangents) out.tangents = new Float32Array(nv * 4);
  let vo = 0, io = 0;
  for (const m of meshes) {
    const count = m.positions.length / 3;
    out.positions.set(m.positions, vo * 3);
    out.normals.set(m.normals, vo * 3);
    out.uvs.set(m.uvs, vo * 2);
    out.axial.set(m.axial, vo);
    if (withTangents) out.tangents!.set(m.tangents!, vo * 4);
    for (let i = 0; i < m.indices.length; i++) out.indices[io + i] = m.indices[i] + vo;
    vo += count; io += m.indices.length;
  }
  return out;
}

/** Mirror across the Z = 0 plane (the +Z drawn flank → −Z far flank). Fixes
 * winding, normals and tangent handedness. */
export function mirrorZ(m: MeshData): MeshData {
  const out: MeshData = {
    positions: m.positions.slice(), normals: m.normals.slice(), uvs: m.uvs.slice(),
    indices: m.indices.slice(), axial: m.axial.slice(),
  };
  for (let i = 2; i < out.positions.length; i += 3) { out.positions[i] = -out.positions[i]; out.normals[i] = -out.normals[i]; }
  for (let i = 0; i < out.indices.length; i += 3) {
    const t = out.indices[i + 1]; out.indices[i + 1] = out.indices[i + 2]; out.indices[i + 2] = t;
  }
  if (m.tangents) {
    out.tangents = m.tangents.slice();
    for (let i = 0; i < out.tangents.length; i += 4) { out.tangents[i + 2] = -out.tangents[i + 2]; out.tangents[i + 3] = -out.tangents[i + 3]; }
  }
  return out;
}

/** Column-major 4×4 matrix (as three.js `Matrix4.elements`). */
export type Mat4 = number[];

export function transform(m: MeshData, matrix: Mat4, axial?: (p: Vec3) => number): MeshData {
  const e = matrix;
  const out: MeshData = {
    positions: new Float32Array(m.positions.length), normals: new Float32Array(m.normals.length), uvs: m.uvs.slice(),
    indices: m.indices.slice(), axial: m.axial.slice(),
  };
  // Normal matrix: inverse transpose of the upper 3×3.
  const a = [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]];
  const det = a[0] * (a[4] * a[8] - a[5] * a[7]) - a[3] * (a[1] * a[8] - a[2] * a[7]) + a[6] * (a[1] * a[5] - a[2] * a[4]);
  const inv = det === 0 ? a : [
    (a[4] * a[8] - a[5] * a[7]) / det, (a[2] * a[7] - a[1] * a[8]) / det, (a[1] * a[5] - a[2] * a[4]) / det,
    (a[5] * a[6] - a[3] * a[8]) / det, (a[0] * a[8] - a[2] * a[6]) / det, (a[2] * a[3] - a[0] * a[5]) / det,
    (a[3] * a[7] - a[4] * a[6]) / det, (a[1] * a[6] - a[0] * a[7]) / det, (a[0] * a[4] - a[1] * a[3]) / det,
  ];
  for (let i = 0; i < m.positions.length; i += 3) {
    const x = m.positions[i], y = m.positions[i + 1], z = m.positions[i + 2];
    const p: Vec3 = [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
    out.positions.set(p, i);
    if (axial) out.axial[i / 3] = axial(p);
    const nx = m.normals[i], ny = m.normals[i + 1], nz = m.normals[i + 2];
    // (inv)ᵀ · n, inv stored column-major.
    const n = v3.norm([inv[0] * nx + inv[1] * ny + inv[2] * nz, inv[3] * nx + inv[4] * ny + inv[5] * nz, inv[6] * nx + inv[7] * ny + inv[8] * nz]);
    out.normals.set(n, i);
  }
  if (det < 0) for (let i = 0; i < out.indices.length; i += 3) {
    const t = out.indices[i + 1]; out.indices[i + 1] = out.indices[i + 2]; out.indices[i + 2] = t;
  }
  if (m.tangents) {
    out.tangents = new Float32Array(m.tangents.length);
    for (let i = 0; i < m.tangents.length; i += 4) {
      const x = m.tangents[i], y = m.tangents[i + 1], z = m.tangents[i + 2];
      const t = v3.norm([e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z]);
      out.tangents.set([t[0], t[1], t[2], m.tangents[i + 3] * (det < 0 ? -1 : 1)], i);
    }
  }
  return out;
}

/** Translation · rotation(axis, angle) · scale helpers for `transform`. */
export const mat4 = {
  identity: (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  translation: (t: Vec3): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1],
  scale: (s: Vec3): Mat4 => [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1],
  rotation: (axis: Vec3, angle: number): Mat4 => {
    const [x, y, z] = v3.norm(axis), c = Math.cos(angle), s = Math.sin(angle), k = 1 - c;
    return [c + x * x * k, y * x * k + z * s, z * x * k - y * s, 0, x * y * k - z * s, c + y * y * k, z * y * k + x * s, 0,
      x * z * k + y * s, y * z * k - x * s, c + z * z * k, 0, 0, 0, 0, 1];
  },
  /** Columns are the basis vectors: maps local (x, y, z) → origin + x·X + y·Y + z·Z. */
  basis: (X: Vec3, Y: Vec3, Z: Vec3, origin: Vec3 = [0, 0, 0]): Mat4 => [...X, 0, ...Y, 0, ...Z, 0, ...origin, 1],
  multiply: (a: Mat4, b: Mat4): Mat4 => {
    const o = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return o;
  },
};

/** Area-weighted vertex normals from faces (overwrites `normals`). */
export function computeNormals(m: MeshData): MeshData {
  const n = new Float32Array(m.positions.length);
  const p = m.positions;
  for (let i = 0; i < m.indices.length; i += 3) {
    const a = m.indices[i] * 3, b = m.indices[i + 1] * 3, c = m.indices[i + 2] * 3;
    const e1: Vec3 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const e2: Vec3 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const f = v3.cross(e1, e2);
    for (const k of [a, b, c]) { n[k] += f[0]; n[k + 1] += f[1]; n[k + 2] += f[2]; }
  }
  for (let i = 0; i < n.length; i += 3) n.set(v3.norm([n[i], n[i + 1], n[i + 2]]), i);
  m.normals = n;
  return m;
}

/** Per-vertex tangents from UV gradients (Lengyel), orthogonalised against the
 * normal, with handedness so bitangent = w·cross(n, t) follows +v. */
export function computeTangents(m: MeshData): MeshData {
  const count = m.positions.length / 3;
  const tan = new Float64Array(count * 3), bit = new Float64Array(count * 3);
  const p = m.positions, uv = m.uvs;
  for (let i = 0; i < m.indices.length; i += 3) {
    const ia = m.indices[i], ib = m.indices[i + 1], ic = m.indices[i + 2];
    const e1: Vec3 = [p[ib * 3] - p[ia * 3], p[ib * 3 + 1] - p[ia * 3 + 1], p[ib * 3 + 2] - p[ia * 3 + 2]];
    const e2: Vec3 = [p[ic * 3] - p[ia * 3], p[ic * 3 + 1] - p[ia * 3 + 1], p[ic * 3 + 2] - p[ia * 3 + 2]];
    const du1 = uv[ib * 2] - uv[ia * 2], dv1 = uv[ib * 2 + 1] - uv[ia * 2 + 1];
    const du2 = uv[ic * 2] - uv[ia * 2], dv2 = uv[ic * 2 + 1] - uv[ia * 2 + 1];
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-14) continue;
    const r = 1 / det;
    const t: Vec3 = [(e1[0] * dv2 - e2[0] * dv1) * r, (e1[1] * dv2 - e2[1] * dv1) * r, (e1[2] * dv2 - e2[2] * dv1) * r];
    const b: Vec3 = [(e2[0] * du1 - e1[0] * du2) * r, (e2[1] * du1 - e1[1] * du2) * r, (e2[2] * du1 - e1[2] * du2) * r];
    for (const k of [ia, ib, ic]) for (let c = 0; c < 3; c++) { tan[k * 3 + c] += t[c]; bit[k * 3 + c] += b[c]; }
  }
  const out = new Float32Array(count * 4);
  for (let k = 0; k < count; k++) {
    const n: Vec3 = [m.normals[k * 3], m.normals[k * 3 + 1], m.normals[k * 3 + 2]];
    let t: Vec3 = [tan[k * 3], tan[k * 3 + 1], tan[k * 3 + 2]];
    t = v3.sub(t, v3.scale(n, v3.dot(n, t)));
    t = v3.len(t) > 1e-12 ? v3.norm(t) : perpendicular(n);
    const b: Vec3 = [bit[k * 3], bit[k * 3 + 1], bit[k * 3 + 2]];
    const w = v3.dot(v3.cross(n, t), b) < 0 ? -1 : 1;
    out.set([t[0], t[1], t[2], w], k * 4);
  }
  m.tangents = out;
  return m;
}

/** Recompute each tangent's w from the UV layout, keeping its direction. */
export function fixTangentHandedness(m: MeshData): MeshData {
  if (!m.tangents) return computeTangents(m);
  const kept = m.tangents.slice();
  computeTangents(m);
  const fresh = m.tangents!;
  for (let k = 0; k < kept.length; k += 4) {
    // Keep the analytic direction; take handedness from the UV derivation, flipped if directions disagree.
    const agree = kept[k] * fresh[k] + kept[k + 1] * fresh[k + 1] + kept[k + 2] * fresh[k + 2] >= 0 ? 1 : -1;
    fresh[k] = kept[k]; fresh[k + 1] = kept[k + 1]; fresh[k + 2] = kept[k + 2];
    fresh[k + 3] = fresh[k + 3] * agree;
  }
  return m;
}

/** Overwrite axial from positions. */
export function setAxial(m: MeshData, axial: (X: number) => number): MeshData {
  for (let v = 0; v < m.axial.length; v++) m.axial[v] = axial(m.positions[v * 3]);
  return m;
}

