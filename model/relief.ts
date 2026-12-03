/** The one relief of the whole body (docs/3d-plan.md §17): everything the mesh
 * can resolve on the smooth loft — the orbit closing round the eye, the gill
 * cover overlapping the trunk, the preopercle, the muscle masses either side of
 * the lateral midline, the swelling under each fin's root, and nostrils.
 *
 * It moves the skin sideways only (Z): the side view, and with it every
 * landmark and 2D raster, stays exactly where it was. */
import type { FinSpec, Point } from '../fishdraw.ts';
import { CENTER_X, CENTER_Y, type Body3D } from './frame3d.ts';
import type { Vec3 } from './types.ts';
import { v3 } from './mesh.ts';
import { clamp, gauss, mix, smoothstep } from './surface/common.ts';
import { Orbit } from './head/eyes.ts';

/** Stations of the per-x table. */
const N = 512;

export interface Nostril { x: number; y: number; r: number }

export class Relief {
  readonly body: Body3D;
  readonly orbit: Orbit;
  readonly nostrils: Nostril[];
  /** How far the gill cover's edge stands proud of the trunk. */
  readonly step: number;
  private readonly swellings: { x: number; y: number; along: Point; length: number; across: number; height: number }[];
  /** Centre and widest point (construction y), half-height, half-width and median-fin swelling by x. */
  private readonly c = new Float64Array(N);
  private readonly y = new Float64Array(N);
  private readonly h = new Float64Array(N);
  private readonly w = new Float64Array(N);
  private readonly dorsal = new Float64Array(N);
  private readonly ventral = new Float64Array(N);
  private readonly x0: number;

  constructor(body: Body3D) {
    this.body = body;
    const a = body.anatomy;
    this.orbit = new Orbit(body);
    this.x0 = body.xStart + CENTER_X;
    const median = body.spec.fins.filter(f => f.attach === 'dorsal' || f.attach === 'ventral').filter(f => f.kind !== 'pelvic');
    for (let i = 0; i < N; i++) {
      const x = this.x0 + body.length * i / (N - 1), s = body.sAtX(x);
      this.c[i] = CENTER_Y - body.center(s)[1];
      this.h[i] = Math.max(1e-6, body.halfHeight(s));
      this.w[i] = Math.max(1e-6, body.halfWidth(s));
      this.y[i] = CENTER_Y - body.point(s, body.shoulderTheta(s))[1];
      for (const fin of median) {
        const [f0, f1] = span(fin);
        const on = smoothstep(f0 - 0.15 * this.h[i], f0 + 0.4 * this.h[i], x) * (1 - smoothstep(f1 - 0.4 * this.h[i], f1 + 0.15 * this.h[i], x));
        const t = fin.attach === 'dorsal' ? this.dorsal : this.ventral;
        t[i] = Math.max(t[i], on);
      }
    }
    const sw = body.halfWidth(body.sGill);
    this.step = Math.min(0.12 * sw, (0.01 + 0.02 * body.form['head.operculum']) * a.headDepth);
    this.swellings = body.spec.fins.filter(f => f.kind === 'pectoral').map(fin => {
      const p = fin.base[0], q = fin.base[fin.base.length - 1], length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return {
        x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2, along: [(q[0] - p[0]) / length, (q[1] - p[1]) / length],
        length: 0.6 * length + 0.05 * a.headDepth, across: 0.16 * a.headDepth, height: 0.1 * sw,
      };
    });
    this.nostrils = nostrils(body);
  }

  private at(table: Float64Array, x: number): number {
    const f = clamp((x - this.x0) / this.body.length, 0, 1) * (N - 1), i = Math.min(N - 2, Math.floor(f));
    return table[i] + (table[i + 1] - table[i]) * (f - i);
  }

  /** The skin's half-width at side view (x, y) where the smooth loft's is z. */
  z(x: number, y: number, z: number): number {
    const a = this.body.anatomy, w = this.at(this.w, x);
    const g = a.behindGill(x, y);
    // Everything but the orbit dies away toward the outline, where the flank turns under.
    const flank = smoothstep(0, 0.5, z / w);
    let d = 0;

    if (g < 0.5 * a.headDepth) {
      // The gill cover rises to its free edge and overhangs the trunk; its edge
      // is fast to the nape and free below.
      const free = smoothstep(0.02, 0.45, a.gill.along(y));
      d += free * this.step * flap(g, 0.45 * a.headLength, 0.12 * a.headDepth, this.step);
      // The preopercle's edge: a shallow furrow on the cheek.
      d -= 0.4 * free * this.step * gauss((x - a.preopercleAt(y)) / (0.06 * a.headDepth)) * smoothstep(0, 0.1 * a.headDepth, -g);
    }
    if (g > 0) {
      // Dorsal and ventral muscle masses, divided at the lateral midline.
      const h = this.at(this.h, x), v = (y - this.at(this.y, x)) / h;
      const trunk = smoothstep(0, 0.6 * a.headDepth, g) * w;
      d += trunk * (0.03 * gauss((Math.abs(v) - 0.38) / 0.28) - 0.04 * gauss(v / 0.1));
      // The fins' own muscles, along each base.
      const off = (y - this.at(this.c, x)) / h, above = 1 + off, below = 1 - off;
      d += trunk * 0.05 * (this.at(this.dorsal, x) * gauss((above - 0.22) / 0.16) + this.at(this.ventral, x) * gauss((below - 0.22) / 0.16));
    }
    for (const f of this.swellings) {
      const dx = x - f.x, dy = y - f.y;
      const t = dx * f.along[0] + dy * f.along[1], u = dx * f.along[1] - dy * f.along[0];
      d += f.height * smoothstep(0, this.step, g) * gauss(t / f.length) * gauss(u / f.across);
    }
    for (const n of this.nostrils) {
      const q = ((x - n.x) ** 2 + (y - n.y) ** 2) / (n.r * n.r);
      if (q < 1) d -= 0.5 * n.r * (1 - q) ** 2;
    }
    return this.orbit.close(x, y, z + d * flank, smoothstep(0, 0.2, z / w));
  }

  /** The skin point and its frame where the smooth loft has point `p` and unit tangents `t` (+s), `b` (+θ). */
  apply(p: Vec3, t: Vec3, b: Vec3): { point: Vec3; normal: Vec3; tangent: Vec3 } {
    const at = (q: Vec3) => Math.sign(q[2]) * this.z(q[0] + CENTER_X, CENTER_Y - q[1], Math.abs(q[2]));
    const e = 0.02, z = at(p);
    const along = (v: Vec3): Vec3 => [v[0], v[1], (at([p[0] + e * v[0], p[1] + e * v[1], p[2] + e * v[2]]) - z) / e];
    const T = along(t), B = along(b);
    const normal = v3.norm(v3.cross(B, T), v3.cross(b, t));
    return { point: [p[0], p[1], z], normal, tangent: v3.norm(v3.sub(T, v3.scale(normal, v3.dot(normal, T))), t) };
  }

  /** The skin at (s, θ) of the +Z flank. */
  on(s: number, theta: number): { point: Vec3; normal: Vec3; tangent: Vec3 } {
    const f = this.body.frame(s, theta);
    return this.apply(this.body.point(s, theta), f.tangent, f.bitangent);
  }

  /** The skin under side view (x, y) on the +Z flank. */
  attach(x: number, y: number): { point: Vec3; normal: Vec3; tangent: Vec3 } {
    const at = this.body.attach(x, y, 1);
    return this.apply(at.point, at.tangent, at.bitangent);
  }
}

/** A plate's free edge at g = 0: rising over `rise` ahead of it, then dropping
 * within `lip` into a shallow furrow that fills over `furrow`. */
function flap(g: number, rise: number, furrow: number, lip: number): number {
  if (g <= 0) return clamp(1 + g / rise, 0, 1) ** 2;
  return mix(1, -0.5, smoothstep(0, lip, g)) * (1 - smoothstep(0.3, 1, g / furrow));
}

function span(fin: FinSpec): [number, number] {
  const xs = fin.base.map(p => p[0]);
  return [Math.min(...xs), Math.max(...xs)];
}

/** Two nostrils a side, between the eye and the snout. */
function nostrils(body: Body3D): Nostril[] {
  const { eye, mouth } = body.anatomy;
  const s = 0.3 * body.sAtX(eye.x - eye.r);
  const snout: Point = [body.center(s)[0] + CENTER_X, CENTER_Y - body.center(s)[1] - 0.3 * body.halfHeight(s)];
  const gap = Math.hypot(snout[0] - eye.x, snout[1] - eye.y) - 1.3 * eye.r;
  if (gap < 0.6 * eye.r) return [];
  const along = (d: number): Point => [eye.x + (snout[0] - eye.x) * d, eye.y + (snout[1] - eye.y) * d];
  const start = 1.45 * eye.r / (gap + 1.3 * eye.r);
  const r = clamp(0.15 * eye.r, 0.5, 2.5);
  return [0.25, 0.6].map(f => along(start + (1 - start) * f)).filter(([x, y]) => {
    const c = (x - mouth.corner[0]) * (mouth.tip[1] - mouth.corner[1]) - (y - mouth.corner[1]) * (mouth.tip[0] - mouth.corner[0]);
    const up = (mouth.throat[0] - mouth.corner[0]) * (mouth.tip[1] - mouth.corner[1]) - (mouth.throat[1] - mouth.corner[1]) * (mouth.tip[0] - mouth.corner[0]);
    return c * up < 0 && body.fromSide(x, y).inside;
  }).map(([x, y]) => ({ x, y, r }));
}
