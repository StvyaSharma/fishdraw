/** Lifting a FinLayout into 3D (docs/3d-plan.md §7): the fin plane's frame
 * (Z = 0 for median fins; leaning out from the root for paired fins), root snapping onto
 * the body surface, pleats (fins.fold), tip curl / caudal cupping (fins.curl),
 * membrane thickness with a root fillet (fins.thickness), and the push that
 * keeps paired fins outside the body. */
import type { Point } from '../../fishdraw.ts';
import { CENTER_X, CENTER_Y, toWorld, type Body3D } from '../frame3d.ts';
import type { FormGenes, Vec3 } from '../types.ts';
import { v3 } from '../mesh.ts';
import { clamp, smoothstep } from '../surface/common.ts';
import { pointAt, type Column, type FinLayout } from './layout.ts';

const DEG = Math.PI / 180;

/** Pelvic fins attach this far (radians of girth) off the ventral midline. */
export const PELVIC_OFFSET = 0.24;

export interface FinScale {
  /** Membrane half-thickness away from the root. */
  membrane: number;
  /** Soft ray root radius. */
  ray: number;
  /** Spine root radius (before the per-spine length clamp). */
  spine: number;
}

interface ColumnFrame {
  /** Snap correction applied at the root, fading out along the column. */
  snap: Vec3;
  /** Direction into the body at the root (for the buried root extension). */
  inward: Vec3;
  /** Root fillet half-width and length. */
  fillet: number;
  filletLength: number;
  /** Depth the root is buried below the surface. */
  depth: number;
  /** Column length at which the membrane ends. */
  mem: number;
}

export class FinShape {
  readonly layout: FinLayout;
  readonly body: Body3D;
  readonly paired: boolean;
  /** Front-side normal of the (unpleated) fin plane. */
  readonly planeNormal: Vec3;
  readonly scale: FinScale;
  /** The middle of the base, on the skin (paired fins: where the fin goes with the body). */
  readonly root: Vec3;
  private readonly centre: Point;
  /** How far the plane leans out (Z) per unit along x and y. */
  private readonly lean: [number, number] = [0, 0];
  private readonly frames: ColumnFrame[];
  private readonly fold: number;
  private readonly curl: number;
  private readonly curlSign: number;
  private readonly lref: number;
  private readonly clearance: number;

  constructor(layout: FinLayout, body: Body3D, form: FormGenes, scale: FinScale, curlSign: number) {
    this.layout = layout;
    this.body = body;
    this.scale = scale;
    this.fold = form['fins.fold'] ?? 0.3;
    this.curl = form['fins.curl'] ?? 0.2;
    this.curlSign = curlSign;
    const cols = layout.columns;
    this.lref = Math.max(1e-3, ...cols.map(c => c.memEnd));
    const kind = layout.fin.kind;
    this.paired = kind === 'pectoral' || kind === 'pelvic';
    const roots = cols.map(c => c.path[0]);
    const first = roots[0], last = roots[roots.length - 1];
    const centre: Point = this.centre = [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2];
    const H = body.maxHalfHeight;
    this.clearance = 0.02 * H + scale.membrane * 2;
    this.root = kind === 'pectoral' ? body.relief.attach(...centre).point
      : kind === 'pelvic' ? this.pelvicRoot(centre[0]).point
      : [...toWorld(...centre), 0];
    if (this.paired) {
      // As drawn in side view, leaning out along the way its rays run.
      let x = 0, y = 0;
      for (const c of cols) if (c.ray !== 'none') {
        const [ax, ay] = toWorld(...c.path[0]), [bx, by] = toWorld(...c.path[c.path.length - 1]), l = Math.hypot(bx - ax, by - ay) || 1;
        x += (bx - ax) / l; y += (by - ay) / l;
      }
      const k = Math.tan(form[kind === 'pectoral' ? 'fins.pectoralSplay' : 'fins.pelvicSplay'] * DEG) / (Math.hypot(x, y) || 1);
      this.lean = [x * k, y * k];
    }
    this.planeNormal = v3.norm([-this.lean[0], -this.lean[1], 1]);

    const thick = clamp(form['fins.thickness'] ?? 1, 0.2, 2);
    this.frames = cols.map(c => this.columnFrame(c, H, thick));
    // Fillets taper off toward both ends of each base, so a fin's ends blend
    // into the body instead of ending in a blunt block.
    for (const [a, b] of layout.pieces) {
      const u0 = cols[a].u, u1 = cols[b - 1].u, span = Math.max(1e-9, u1 - u0);
      for (let c = a; c < b; c++) {
        if (cols[c].attach === 'caudal') continue;
        const f = (cols[c].u - u0) / span;
        const k = 0.15 + 0.85 * smoothstep(0, 0.14, f) * smoothstep(0, 0.14, 1 - f);
        this.frames[c].fillet *= k;
      }
    }
    // Bury the root by continuing the column backward (no kink for the
    // thick shell to fold over), bent toward the body's inward normal.
    this.frames.forEach((f, c) => {
      const a = this.point(c, 0), b = this.point(c, Math.min(f.mem, Math.max(0.05, f.mem * 0.08)));
      const back = v3.norm(v3.sub(a, b), f.inward);
      // A column that leans into the body at its root has no way back but in.
      const lean = v3.sub(back, v3.scale(f.inward, Math.min(0, v3.dot(back, f.inward))));
      f.inward = v3.norm(v3.add(lean, v3.scale(f.inward, 0.6)), f.inward);
    });
  }

  /** The skin at a pelvic fin's root. */
  private pelvicRoot(x: number) { return this.body.relief.on(this.body.sAtX(x), Math.PI - PELVIC_OFFSET); }

  /** The unsnapped, undeformed plane point for a 2D construction point. */
  private plane(p: Point): Vec3 {
    const [X, Y] = toWorld(p[0], p[1]), [x, y] = toWorld(...this.centre);
    return [X, Y, this.paired ? this.root[2] + (X - x) * this.lean[0] + (Y - y) * this.lean[1] : 0];
  }

  private columnFrame(c: Column, H: number, thick: number): ColumnFrame {
    const body = this.body;
    const root = this.plane(c.path[0]);
    const [rx] = c.path[0];
    let target: Vec3 = root, inward: Vec3 = [0, -1, 0], fillet: number, depth: number;
    const s = body.sAtX(rx);
    const hw = body.halfWidth(s);
    const k = Math.sqrt(thick);
    switch (c.attach) {
      case 'dorsal': case 'ventral': {
        const m = body.midline(rx, c.attach);
        target = m.point;
        inward = v3.scale(m.normal, -1);
        fillet = Math.min(0.055 * H, 0.45 * hw) * k;
        depth = fillet * 1.5 + 0.6;
        break;
      }
      case 'caudal': {
        inward = [-1, 0, 0];
        // The rays spring from inside the trunk's blade.
        fillet = 0;
        depth = 0.12 * H;
        break;
      }
      case 'flank': {
        const at = body.relief.attach(...c.path[0]);
        target = at.point;
        inward = v3.scale(at.normal, -1);
        fillet = 0.03 * H * k;
        depth = fillet * 1.5 + 0.6;
        break;
      }
      case 'pelvic': {
        const at = this.pelvicRoot(rx);
        target = at.point;
        inward = v3.scale(at.normal, -1);
        fillet = 0.03 * H * k;
        depth = fillet * 1.5 + 0.6;
        break;
      }
    }
    // Small fins and short columns get proportionally small fillets.
    fillet = Math.min(fillet, 0.3 * c.memEnd, 0.15 * this.lref);
    if (this.layout.fleshy) fillet = Math.max(fillet, 0.6);
    depth = Math.min(depth, Math.max(0.6, 0.5 * this.lref));
    return { snap: v3.sub(target, root), inward, fillet, filletLength: fillet * 2.5 + Math.min(1, 0.1 * this.lref), depth, mem: Math.max(1e-6, c.memEnd) };
  }

  /** Depth of the buried root extension for column c. */
  depth(c: number): number { return this.frames[c].depth; }
  memEnd(c: number): number { return this.frames[c].mem; }

  /** Mid-surface point of column c at arc length d (d < 0: buried in the body;
   * d past memEnd: spine overshoot). */
  point(c: number, d: number): Vec3 {
    const col = this.layout.columns[c], f = this.frames[c];
    if (d < 0) return v3.add(this.point(c, 0), v3.scale(f.inward, -d));
    const p = this.plane(pointAt(col.path, col.cum, d));
    const t = d / f.mem;
    let P = v3.add(p, v3.scale(f.snap, 1 - smoothstep(0, 0.6, t)));
    P = v3.add(P, v3.scale(this.planeNormal, this.offset(col, d, t)));
    if (this.layout.fin.kind === 'pectoral') P = this.push(P, t);
    return P;
  }

  /** Mid-surface point between columns (fractional column, normalised t). */
  pointAtT(cf: number, t: number): Vec3 {
    const n = this.layout.columns.length;
    const c0 = clamp(Math.floor(cf), 0, n - 1), c1 = Math.min(n - 1, c0 + 1);
    const f = clamp(cf - c0, 0, 1);
    const a = this.point(c0, t * this.frames[c0].mem);
    if (f < 1e-9 || c1 === c0) return a;
    return v3.lerp(a, this.point(c1, t * this.frames[c1].mem), f);
  }

  /** Out-of-plane offset: pleats and curl. */
  private offset(col: Column, d: number, t: number): number {
    const kind = this.layout.fin.kind;
    let z = 0;
    if (!this.layout.fleshy && this.layout.fin.texture !== 'finlet') {
      const amp = this.fold * 0.3 * this.layout.raySpacing * Math.min(1.2, t);
      z += amp * Math.cos(Math.PI * col.rayCoord) * smoothstep(0.04, 0.45, t);
    }
    const r = d / this.lref;
    if (kind === 'tail') {
      const lobe = Math.abs(col.u * 2 - 1) ** 1.3;
      z += this.curlSign * this.curl * 0.2 * this.lref * r * r * (0.25 + 0.75 * lobe);
    } else if (kind === 'ribbon') {
      z += this.curlSign * this.curl * 0.08 * this.lref * r * r;
    } else if (this.paired) {
      z -= this.curl * 0.18 * this.lref * r * r;
    } else {
      z += this.curlSign * this.curl * 0.14 * this.lref * r ** 2.5;
    }
    return z;
  }

  /** Keep a pectoral's point outside the skin. */
  private push(P: Vec3, t: number): Vec3 {
    const body = this.body, x = P[0] + CENTER_X, y = CENTER_Y - P[1];
    const { s, theta, inside } = body.fromSide(x, y);
    if (!inside) return P;
    const under = body.relief.z(x, y, body.point(s, theta)[2]) + this.clearance - P[2];
    return under > 0 ? [P[0], P[1], P[2] + under * smoothstep(0, 0.05, t)] : P;
  }

  /** Membrane half-thickness of column c at arc length d. */
  thickness(c: number, d: number): number {
    const f = this.frames[c];
    const t = clamp(d / f.mem, 0, 1);
    const m = this.scale.membrane;
    let h: number;
    if (this.layout.fleshy && d >= 0) {
      h = m + 1.1 * this.scale.ray * 2.5 * Math.sqrt(Math.max(0, 1 - t * t)) * (0.4 + 0.6 * Math.sin(Math.PI * clamp(this.layout.columns[c].u, 0, 1)));
    } else {
      h = m * (1 + 1.4 * (1 - t) ** 2) * (1 - 0.35 * t * t);
    }
    const fl = d <= 0 ? 1 : (1 - smoothstep(0, f.filletLength, d)) ** 2;
    // Buried, the root narrows again, so it never comes out through a thin flank.
    h += f.fillet * fl * (d < 0 ? Math.max(0, 1 + d / f.depth) : 1);
    return h;
  }
}
