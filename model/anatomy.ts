/** The fish's landmarks (docs/3d-plan.md §17), construction space (x head →
 * tail, y down). Each is defined here once: geometry, surface and paint read
 * them from `body.anatomy` and never from the raw pen geometry. */
import type { FinSpec, FishSpec, Point } from '../fishdraw.ts';
import { CENTER_X, CENTER_Y, type Body3D } from './frame3d.ts';
import type { FormGenes } from './types.ts';
import { clamp } from './surface/common.ts';

const unit = (x: number, y: number): Point => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

/** The free edge of the gill cover as x(y): the 2D gill stroke with its pen
 * wobble smoothed, running straight up and down past its ends. */
export class GillLine {
  readonly points: Point[] = [];
  readonly midX: number;
  constructor(spec: FishSpec) {
    const raw = spec.head.gill, N = 33;
    const y0 = raw[0][1], y1 = raw[raw.length - 1][1];
    for (let k = 0, i = 0; k < N; k++) {
      const y = y0 + (y1 - y0) * k / (N - 1);
      while (i < raw.length - 2 && raw[i + 1][1] < y) i++;
      const [ax, ay] = raw[i], [bx, by] = raw[i + 1];
      this.points.push([ax + (bx - ax) * (by > ay ? clamp((y - ay) / (by - ay), 0, 1) : 0), y]);
    }
    const p = this.points;
    for (let it = 0; it < 6; it++) for (let k = 1; k < N - 1; k++) p[k][0] += 0.25 * (p[k - 1][0] - 2 * p[k][0] + p[k + 1][0]);
    this.midX = p.reduce((sum, q) => sum + q[0], 0) / N;
  }
  /** 0 at the nape end of the line, 1 at the throat end. */
  along(y: number): number {
    const p = this.points, y0 = p[0][1], y1 = p[p.length - 1][1];
    return clamp((y - y0) / Math.max(1e-6, y1 - y0), 0, 1);
  }
  x(y: number): number {
    const p = this.points, f = this.along(y) * (p.length - 1), i = Math.min(p.length - 2, Math.floor(f));
    return p[i][0] + (p[i + 1][0] - p[i][0]) * (f - i);
  }
}

/** The fins as they sit on the fish. In 2D the gill cover is drawn over the
 * pectoral's root, a straight line with the rays cut off short of it. Here its
 * base is a short, rounded one that the rays fan out of to their drawn tips, and
 * the whole fin moves rigidly tailward until that base is behind the gill cover. */
export function rootedFins(spec: FishSpec, gill: GillLine): FinSpec[] {
  const headDepth = spec.head.corners[2][1] - spec.head.corners[1][1];
  const headLength = gill.midX - spec.head.corners[0][0];
  return spec.fins.map(fin => {
    if (fin.kind !== 'pectoral') return fin;
    const p = fin.base[0], q = fin.base[fin.base.length - 1];
    const drawn = Math.hypot(q[0] - p[0], q[1] - p[1]), short = Math.min(1, 0.16 * headDepth / drawn);
    const root = ([x, y]: Point): Point => {
      const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2, u = (y - my) / (drawn / 2);
      return [mx + (x - mx) * short + 0.3 * short * drawn * (1 - u * u), my + (y - my) * short];
    };
    /** A ray from its new root to its drawn tip. */
    const fan = (line: Point[]): Point[] => {
      const [x, y] = line[0], [rx, ry] = root(line[0]);
      return line.map(([a, b], k) => { const t = 1 - k / (line.length - 1); return [a + (rx - x) * t, b + (ry - y) * t]; });
    };
    const base = fin.base.map(root), dx = Math.max(0, ...base.map(([x, y]) => gill.x(y) + 0.03 * headLength - x));
    const move = (line: Point[]) => line.map(([x, y]) => [x + dx, y] as Point);
    return { ...fin, base: move(base), rays: fin.rays.map(r => move(fan(r))), margin: move(fin.margin), outline: move(fin.outline), webs: fin.webs?.map(move) };
  });
}

export interface Eye {
  x: number; y: number; r: number; type: 0 | 1;
  /** Radius of the iris ÷ the eye's. */
  iris: number;
  /** The pupil's outline: radius ÷ the iris's by angle (0 tailward, π/2 up). */
  pupil: (phi: number) => number;
}

/** One pupil outline for every kind: an oval `stretch`ed wide or tall, drawn out
 * forward to a `point` (the gap ahead of the lens in many predators), its top
 * pressed in by a `lid` (flat, then crescent, as in bottom fishes). `size` is
 * its mean radius. */
export function pupilOutline(form: FormGenes): (phi: number) => number {
  const wide = Math.exp(form['pupil.stretch'] / 2), point = form['pupil.point'], lid = form['pupil.lid'];
  const shape = (phi: number) => {
    const c = Math.cos(phi), s = Math.sin(phi);
    return (1 + 0.6 * point * ((1 - c) / 2) ** 8) * (1 - 0.85 * lid * ((1 + s) / 2) ** 4) / Math.hypot(c / wide, s * wide);
  };
  const radii = Array.from({ length: 64 }, (_, k) => shape(k / 64 * Math.PI * 2));
  const mean = Math.sqrt(radii.reduce((sum, r) => sum + r * r, 0) / 64);
  // A ring of iris always shows all round: a long pupil is smaller, not cut off.
  const k = Math.min(form['pupil.size'] / mean, 0.9 / Math.max(...radii));
  return phi => k * shape(phi);
}

/** The jaws are the two halves of the head, divided by the straight cut
 * tip → corner; the lower jaw ends at the line corner → throat. */
export interface Mouth {
  tip: Point; corner: Point; throat: Point;
  /** How far the lower jaw turns about the corner (radians), and its length ratio. */
  angle: number; scale: number;
}

export class Anatomy {
  readonly gill: GillLine;
  readonly eye: Eye;
  /** Distance from the eye's centre to the nearest edge of the head. */
  readonly orbitRoom: number;
  readonly mouth: Mouth;
  /** Depth of the head at the gill line, and snout → gill length. */
  readonly headDepth: number;
  readonly headLength: number;
  private readonly preopercleX: number;

  constructor(body: Body3D, gill: GillLine) {
    this.gill = gill;
    const head = body.spec.head;
    this.headDepth = 2 * body.halfHeight(body.sGill);
    this.headLength = gill.midX - (body.center(0)[0] + CENTER_X);

    // The edge of the head: its outline above and below, and the gill line.
    const edge: Point[] = [...gill.points];
    for (let k = 0; k <= 200; k++) {
      const s = body.sGill * k / 200, [X, Y] = body.center(s), h = body.halfHeight(s);
      edge.push([X + CENTER_X, CENTER_Y - Y - h], [X + CENTER_X, CENTER_Y - Y + h]);
    }
    const distance = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    const nearest = (p: Point) => edge.reduce((a, b) => distance(b, p) < distance(a, p) ? b : a);
    const inside = ([x, y]: Point) => body.fromSide(x, y).inside && x < gill.x(y);

    // Eye: the 2D eye, approaching the largest a head of its depth and length
    // holds, moved inward until its orbit clears the edge of the head.
    let at: Point = [head.eye.x, head.eye.y], room = 0;
    const most = Math.min(0.42 * body.halfHeight(body.sAtX(at[0])), 0.18 * this.headLength);
    let r = (head.eye.r ** -4 + most ** -4) ** -0.25;
    for (let it = 0; it < 40; it++) {
      const n = nearest(at), sign = inside(at) ? 1 : -1;
      room = sign * distance(at, n);
      if (room >= 1.35 * r) break;
      const d = unit(sign * (at[0] - n[0]), sign * (at[1] - n[1])), push = 0.5 * (1.4 * r - room);
      at = [at[0] + d[0] * push, at[1] + d[1] * push];
    }
    r = Math.min(r, room / 1.3);
    this.eye = { x: at[0], y: at[1], r, type: head.eye.type, iris: body.form['pupil.iris'], pupil: pupilOutline(body.form) };
    this.orbitRoom = room;

    // Mouth: the corner lies square inward from the 2D jaw hinge, on the cheek.
    const tip = head.mouthTip, throat = head.jawHinge, length = distance(tip, throat);
    const [ux, uy] = unit(throat[0] - tip[0], throat[1] - tip[1]);
    const inward = (d: number): Point => [throat[0] + uy * d, throat[1] - ux * d];
    let reach = 0.05 * length;
    while (reach < length && this.fromOrbit(...inward(reach)) > 0.3 * r && inside(inward(reach))) reach += 0.02 * length;
    const corner = inward(Math.min(0.45 * length, 0.6 * reach));
    const jx = head.jawTip[0] - throat[0], jy = head.jawTip[1] - throat[1];
    // A fish at rest holds its mouth about half as open as the drawing.
    const angle = 0.5 * Math.abs(Math.atan2(uy * jx - ux * jy, -ux * jx - uy * jy));
    this.mouth = { tip, corner, throat, angle, scale: Math.hypot(jx, jy) / length };

    this.preopercleX = at[0] + r + 0.5 * Math.max(0, gill.x(at[1]) - at[0] - r);
  }

  /** Distance tailward of the gill cover's free edge (negative on the head). */
  behindGill(x: number, y: number): number { return x - this.gill.x(y); }
  /** Distance outside the eye (negative inside). */
  fromOrbit(x: number, y: number): number { return Math.hypot(x - this.eye.x, y - this.eye.y) - this.eye.r; }
  /** The preopercle's x at y: down behind the eye, then forward along the cheek. */
  preopercleAt(y: number): number {
    const { eye, gill } = this, low = gill.points[gill.points.length - 1][1];
    const t = clamp((y - eye.y) / Math.max(1e-6, low - eye.y), 0, 1);
    return this.preopercleX - (this.preopercleX - eye.x) * 1.4 * t * t * t;
  }
}
