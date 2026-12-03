/** The mouth (docs/3d-plan.md §17): the jaws are the two halves of the head.
 * One straight cut, tip → corner in side view, divides them; the line corner →
 * throat ends the lower jaw. The body loft's triangles are cut along both lines
 * and the piece between them *is* the lower jaw, turned open about the corner.
 * Closed, the two halves fit exactly; the jaw's turn eases to nothing at the
 * throat, so the skin there stays joined at any opening. */
import type { MeshData, Vec3 } from '../types.ts';
import { v3, computeNormals, computeTangents, grid, merge, setAxial } from '../mesh.ts';
import { clamp, smoothstep } from '../surface/common.ts';
import { CENTER_X, CENTER_Y, toWorld, type Body3D } from '../frame3d.ts';

type XY = [number, number];

export class Jaws {
  readonly tip: XY; readonly corner: XY; readonly throat: XY;
  /** Length of the cut, and depth of the jaw at the corner. */
  readonly length: number; readonly depth: number;
  /** How far a lip reaches from the cut. */
  readonly lipWidth: number;
  private readonly angle: number;
  private readonly scale: number;
  private readonly front: number;
  /** Signed angle about the corner from the throat to the cut. */
  private readonly sweep: number;

  constructor(body: Body3D) {
    const m = body.anatomy.mouth;
    this.tip = toWorld(...m.tip); this.corner = toWorld(...m.corner); this.throat = toWorld(...m.throat);
    const [cx, cy] = this.corner, a: XY = [this.throat[0] - cx, this.throat[1] - cy], b: XY = [this.tip[0] - cx, this.tip[1] - cy];
    this.length = Math.hypot(...b); this.depth = Math.hypot(...a);
    this.lipWidth = Math.min(0.06 * body.anatomy.headDepth, 0.13 * this.length, 0.45 * this.depth);
    this.scale = m.scale; this.front = body.xStart;
    this.sweep = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
    // Easing to nothing at the throat, a wider turn would fold the skin there.
    this.angle = Math.min(m.angle, 0.6 * Math.abs(this.sweep));
  }

  /** Distance to the cut's line, positive on the lower jaw's side. */
  belowCut(X: number, Y: number): number { return this.side(X, Y, this.tip, 1); }
  /** Distance to the corner → throat line, positive on the lower jaw's side. */
  aheadOfThroat(X: number, Y: number): number { return this.side(X, Y, this.throat, -1); }
  /** How far along the cut: 0 at the corner, 1 at the tip. */
  reach(X: number, Y: number): number {
    const [cx, cy] = this.corner;
    return ((X - cx) * (this.tip[0] - cx) + (Y - cy) * (this.tip[1] - cy)) / this.length ** 2;
  }
  /** A point of the skin with the lips grown: one roll along the cut, which
   * parts it, pushed out from inside the mouth so that it runs round the front,
   * and rising out of the corner. */
  swell(p: Vec3): Vec3 {
    const c = this.belowCut(p[0], p[1]) / this.lipWidth, tau = this.reach(p[0], p[1]);
    if (Math.abs(c) >= 1 || tau <= 0) return p;
    const height = 0.25 * this.lipWidth * (1 - c * c) ** 2 * smoothstep(0, 0.3, tau) * (1 - smoothstep(1, 1.4, tau));
    const [cx, cy] = this.corner, fx = (this.tip[0] - cx) / this.length, fy = (this.tip[1] - cy) / this.length;
    const forward = Math.max(0, tau - 0.5) * this.length, out = height / (Math.hypot(forward, p[2]) + 2 * height + 1e-6);
    // Never past the drawn snout.
    const push = forward * out, room = Math.max(0, p[0] - this.front), ahead = push * room / Math.max(1e-9, 2 * push + room);
    return [p[0] + fx * ahead, p[1] + fy * ahead, p[2] * (1 + out)];
  }
  private side(X: number, Y: number, end: XY, sign: 1 | -1): number {
    const [cx, cy] = this.corner, dx = end[0] - cx, dy = end[1] - cy;
    return sign * Math.sign(this.sweep) * ((X - cx) * dy - (Y - cy) * dx) / Math.hypot(dx, dy);
  }

  /** How far the opened jaws stand apart at X, Y on the cut. */
  gap(X: number, Y: number): number { return this.reach(X, Y) * this.length * Math.sin(this.angle); }

  /** A point of the closed lower jaw, opened. */
  pose(p: Vec3): Vec3 {
    const [cx, cy] = this.corner, dx = p[0] - cx, dy = p[1] - cy;
    const ax = this.throat[0] - cx, ay = this.throat[1] - cy;
    const w = clamp(Math.atan2(ax * dy - ay * dx, ax * dx + ay * dy) / this.sweep, 0, 1);
    if (w < 1e-6) return p;
    const turn = -Math.sign(this.sweep) * this.angle * smoothstep(0, 1, w), k = 1 + (this.scale - 1) * w * w;
    const c = Math.cos(turn) * k, s = Math.sin(turn) * k;
    return [cx + dx * c - dy * s, cy + dx * s + dy * c, p[2]];
  }
}

/** The two sides of the cut, as pairs of points mirrored across Z = 0. */
export interface MouthEdges {
  /** Corner → tip along the cut. */
  rim: [Vec3, Vec3][];
  /** Corner → ventral midline along the corner → throat line. */
  rear: [Vec3, Vec3][];
}

/** Divides a skin mesh already cut along both lines into the head and the lower
 * jaw. `flat` holds each vertex's side-view position. */
export function divide(skin: MeshData, flat: ArrayLike<number>, jaws: Jaws): { head: MeshData; jaw: MeshData; edges: MouthEdges } {
  // Vertices that coincide are one point (the v seam, the snout's pole).
  const ids = new Map<string, number>(), n = flat.length / 3;
  const point = new Int32Array(n), first: number[] = [];
  for (let v = 0; v < n; v++) {
    const key = `${flat[v * 3]},${flat[v * 3 + 1]},${flat[v * 3 + 2]}`;
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); first.push(v); }
    point[v] = id;
  }
  const tris = skin.indices, T = tris.length / 3;
  // Which side of a line a triangle lies on: that of its furthest corner.
  const side = (t: number, f: (X: number, Y: number) => number) => [0, 1, 2]
    .map(k => f(flat[tris[t * 3 + k] * 3], flat[tris[t * 3 + k] * 3 + 1])).reduce((a, b) => Math.abs(b) > Math.abs(a) ? b : a);
  const mid = (t: number, c: number) => (flat[tris[t * 3] * 3 + c] + flat[tris[t * 3 + 1] * 3 + c] + flat[tris[t * 3 + 2] * 3 + c]) / 3;
  const around = new Map<number, number[]>();
  let seed = -1, best = Infinity;
  for (let t = 0; t < T; t++) {
    if (side(t, (X, Y) => jaws.belowCut(X, Y)) <= 0 || side(t, (X, Y) => jaws.aheadOfThroat(X, Y)) <= 0) continue;
    const X = mid(t, 0), Y = mid(t, 1);
    const d = Math.hypot(X - (jaws.tip[0] + jaws.throat[0]) / 2, Y - (jaws.tip[1] + jaws.throat[1]) / 2);
    if (d < best) { best = d; seed = t; }
    for (let k = 0; k < 3; k++) { const p = point[tris[t * 3 + k]]; const l = around.get(p); if (l) l.push(t); else around.set(p, [t]); }
  }
  /** Triangles between the lines on the other side of t's edge k. */
  const across = (t: number, k: number) => {
    const p = point[tris[t * 3 + k]], q = point[tris[t * 3 + (k + 1) % 3]];
    return around.get(p)!.filter(o => [0, 1, 2].some(j => point[tris[o * 3 + j]] === q && point[tris[o * 3 + (j + 1) % 3]] === p));
  };
  // The lower jaw is the piece round the chin (a long snout can cross the cut's
  // line again further forward).
  const inJaw = new Uint8Array(T), stack = [seed];
  inJaw[seed] = 1;
  while (stack.length) {
    const t = stack.pop()!;
    for (let k = 0; k < 3; k++) for (const o of across(t, k)) if (!inJaw[o]) { inJaw[o] = 1; stack.push(o); }
  }

  // Walk the jaw's edge from the corner on +Z: over the tip to the corner on −Z,
  // then under the throat and back (or the other way round). The flanks mirror
  // each other, so each half folds about its middle.
  const next = new Map<number, number>();
  for (let t = 0; t < T; t++) if (inJaw[t]) for (let k = 0; k < 3; k++) {
    if (!across(t, k).length) next.set(point[tris[t * 3 + k]], point[tris[t * 3 + (k + 1) % 3]]);
  }
  const at = (p: number, c: number) => flat[first[p] * 3 + c];
  const corner = (sign: 1 | -1) => [...next.keys()].filter(p => at(p, 2) * sign > 0)
    .reduce((a, b) => Math.hypot(at(b, 0) - jaws.corner[0], at(b, 1) - jaws.corner[1]) < Math.hypot(at(a, 0) - jaws.corner[0], at(a, 1) - jaws.corner[1]) ? b : a);
  const loop = [corner(1)];
  for (let p = next.get(loop[0])!; p !== loop[0] && loop.length <= next.size; p = next.get(p)!) loop.push(p);
  const m = loop.indexOf(corner(-1));
  const fold = (half: number[]): [Vec3, Vec3][] => half.slice(0, (half.length + 1) / 2).map((p, k) => {
    const v = (q: number) => [...skin.positions.subarray(first[q] * 3, first[q] * 3 + 3)] as Vec3;
    return [v(p), v(half[half.length - 1 - k])];
  });
  const one = fold(loop.slice(0, m + 1)), two = fold([loop[0], ...loop.slice(m).reverse()]);
  const overTip = jaws.reach(one[one.length - 1][0][0], one[one.length - 1][0][1]) > jaws.reach(two[two.length - 1][0][0], two[two.length - 1][0][1]);
  const edges: MouthEdges = overTip ? { rim: one, rear: two } : { rim: two, rear: one };
  const pick = (want: 0 | 1): MeshData => {
    const map = new Map<number, number>(), idx: number[] = [];
    for (let t = 0; t < T; t++) if (inJaw[t] === want) for (let k = 0; k < 3; k++) {
      const v = tris[t * 3 + k];
      let i = map.get(v);
      if (i === undefined) { i = map.size; map.set(v, i); }
      idx.push(i);
    }
    const take = (a: Float32Array, w: number) => { const o = new Float32Array(map.size * w); for (const [v, i] of map) o.set(a.subarray(v * w, v * w + w), i * w); return o; };
    return { positions: take(skin.positions, 3), normals: take(skin.normals, 3), uvs: take(skin.uvs, 2), tangents: take(skin.tangents!, 4), axial: take(skin.axial, 1), indices: new Uint32Array(idx) };
  };
  return { head: pick(0), jaw: pick(1), edges };
}

/** A mesh with its points moved by `f`, and its frames with them. */
export function warp(m: MeshData, f: (p: Vec3) => Vec3): MeshData {
  const e = 1e-3, out = { ...m, positions: m.positions.slice(), normals: m.normals.slice(), tangents: m.tangents!.slice() };
  const along = (p: Vec3, d: Vec3) => v3.norm(v3.sub(f(v3.add(p, v3.scale(d, e))), f(v3.sub(p, v3.scale(d, e)))), d);
  for (let k = 0; k < m.axial.length; k++) {
    const at = (a: Float32Array, w: number): Vec3 => [a[k * w], a[k * w + 1], a[k * w + 2]];
    const p = at(m.positions, 3), n = at(m.normals, 3), t = at(m.tangents!, 4);
    const T = along(p, t), B = along(p, v3.cross(n, t));
    out.positions.set(f(p), k * 3);
    out.normals.set(v3.norm(v3.cross(T, B), n), k * 3);
    out.tangents.set(T, k * 4);
  }
  return out;
}

/** Open a mesh of the closed jaw. */
export function poseMesh(m: MeshData, jaws: Jaws, axial: (X: number) => number): MeshData {
  return setAxial(warp(m, p => jaws.pose(p)), axial);
}

/** The inside of the mouth: the faces of the cut on the head (the palate) and on
 * the lower jaw (its floor, with the tongue), each with its side of the throat. */
export function mouthLining(body: Body3D, { rim, rear }: MouthEdges, jaws: Jaws, cols: number): { roof: MeshData; floor: MeshData } {
  const [cx, cy] = jaws.corner;
  const up: XY = [-(jaws.tip[1] - cy) / jaws.length, (jaws.tip[0] - cx) / jaws.length];
  const sign = jaws.belowCut(cx + up[0], cy + up[1]) < 0 ? 1 : -1;
  /** Head between the cut at (X, Y) and the outline, up (1) or down (-1). */
  const room = (X: number, Y: number, way: 1 | -1) => {
    const step = jaws.depth / 16;
    let d = 0;
    while (d < jaws.depth && body.fromSide(X + way * sign * up[0] * (d + step) + CENTER_X, CENTER_Y - Y - way * sign * up[1] * (d + step)).inside) d += step;
    return d;
  };
  const face = (pairs: [Vec3, Vec3][], flip: boolean, way: 0 | 1 | -1): MeshData => {
    // The hollow of the palate or the mouth's floor, and the tongue on the floor.
    const shape = pairs.map(([a], i) => {
      if (way === 0 || i === 0) return [0, 0];
      const reach = jaws.reach(a[0], a[1]);
      const hollow = 0.5 * Math.min(Math.max(room(a[0], a[1], way), 0.2 * Math.abs(a[2])), Math.abs(a[2]), jaws.depth * Math.sqrt(reach));
      return [way * sign * hollow, way < 0 ? sign * (0.35 * jaws.gap(a[0], a[1]) + hollow) * (1 - smoothstep(0.5, 0.95, reach)) : 0];
    });
    return grid(pairs.length, cols + 1, (i, j) => {
      const [a, b] = pairs[i], q = j / cols, bow = 4 * q * (1 - q), [hollow, tongue] = shape[i];
      const d = hollow * bow ** 1.5 + tongue * smoothstep(0.2, 1, bow);
      return { position: j === 0 ? a : j === cols ? b : [a[0] + (b[0] - a[0]) * q + up[0] * d, a[1] + (b[1] - a[1]) * q + up[1] * d, a[2] + (b[2] - a[2]) * q], uv: [i / (pairs.length - 1), q] };
    }, { flip });
  };
  const turned = jaws.belowCut(...jaws.throat) > 0;
  const finish = (parts: MeshData[]) => computeTangents(computeNormals(setAxial(merge(parts), X => body.axial(X))));
  return {
    roof: finish([face(rim, turned, 1), face(rear, !turned, 0)]),
    floor: finish([face(rim, !turned, -1), face(rear, turned, 0)]),
  };
}
