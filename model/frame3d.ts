/** Body3D: the smooth parametric body surface (docs/3d-plan.md §1, §5).
 *
 * Coordinates: arguments named `x, y` are construction space (x head → tail,
 * y down, fish centred near (225, 150)); everything returned is world space
 * (X = x − 225, Y = −(y − 150), +Z = the drawn flank).
 *
 * Surface parameters: `s ∈ [0, 1]` snout tip → caudal peduncle end, uniform in
 * the arc length of the side outline; `θ ∈ [0, 2π)` around the girth, 0 dorsal,
 * π/2 the +Z flank, π ventral, 3π/2 the −Z flank. θ is uniform in girth arc
 * length on each half, so `v = θ/2π` has an isotropic metric around the body;
 * the widest point (the shoulder) sits at `shoulderTheta(s)`, near π/2.
 *
 * Sections are vertical (constant X), so `fromSide`/`toSide` are exact inverses
 * and every 2D raster maps straight onto the flanks.
 *
 * Performance: sections are cached per exact `s` value (small LRU). Iterate with
 * `s` in the outer loop and `θ` in the inner loop. */
import type { FishSpec, Point } from '../fishdraw.ts';
import type { FormGenes, Vec3 } from './types.ts';
import { normalizeForm } from './genes.ts';
import { Relief } from './relief.ts';
import { clamp, mix, smoothstep } from './surface/common.ts';
import { Anatomy, GillLine, rootedFins } from './anatomy.ts';

export const CENTER_X = 225;
export const CENTER_Y = 150;
const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;
/** Stations in the internal profile table (independent of build detail). */
const K = 512;
/** Arc-length table nodes per section quarter. */
const M = 32;

export const toWorld = (x: number, y: number): [number, number] => [x - CENTER_X, -(y - CENTER_Y)];
export const toConstruction = (X: number, Y: number): Point => [X + CENTER_X, CENTER_Y - Y];

const norm = (v: Vec3, fallback: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 && Number.isFinite(l) ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** One evaluated cross-section. */
interface Section {
  X: number; C: number; h: number; w: number;
  hu: number; hl: number; ys: number;
  eYt: number; eYb: number; eZt: number; eZb: number;
  /** Cumulative girth arc over the 2M+1 half-section nodes (dorsal → shoulder → ventral). */
  arc: Float64Array;
  L: number;
}

export interface SurfaceFrame {
  /** Unit tangent along +s (orthogonal to the normal). */
  tangent: Vec3;
  /** Unit vector along +θ: cross(tangent, normal). */
  bitangent: Vec3;
  /** Unit outward normal. */
  normal: Vec3;
}

export interface Attachment extends SurfaceFrame {
  s: number;
  theta: number;
  point: Vec3;
}

export interface SidePoint {
  /** Construction-space side-view position. */
  x: number;
  y: number;
  /** +1 drawn flank (+Z), −1 far flank. */
  flank: 1 | -1;
  /** |n·Z|: 1 faces the side-view viewer, 0 grazing. */
  facing: number;
}

export class Body3D {
  readonly spec: FishSpec;
  readonly form: FormGenes;
  /** World X of the snout tip (s = 0) and of the peduncle end (s = 1). */
  readonly xStart: number;
  readonly xEnd: number;
  /** Largest half-height. */
  readonly maxHalfHeight: number;
  /** s at the middle of the gill line. */
  readonly sGill: number;
  readonly anatomy: Anatomy;
  /** s of the jaw hinge: the profile is not faired ahead of it. */
  private mouthEnd = 0;

  private readonly tX = new Float64Array(K);
  private readonly tC = new Float64Array(K);
  private readonly tH = new Float64Array(K);
  private readonly tW = new Float64Array(K);
  private readonly tSh = new Float64Array(K);
  private readonly tEYt = new Float64Array(K);
  private readonly tEYb = new Float64Array(K);
  private readonly tEZt = new Float64Array(K);
  private readonly tEZb = new Float64Array(K);
  private readonly cache = new Map<number, Section>();

  constructor(spec: FishSpec, form: Partial<FormGenes> = {}) {
    const gill = new GillLine(spec);
    this.spec = spec = { ...spec, fins: rootedFins(spec, gill) };
    this.form = normalizeForm(form);
    const { top, bottom } = mergeProfile(spec);
    const X0 = top[0][0];
    const X1 = Math.max(X0 + 1e-3, Math.min(top[top.length - 1][0], bottom[bottom.length - 1][0]));
    const yTop = sampler(top), yBot = sampler(bottom);

    // Stations uniform in the arc length of the outline (both edges at once),
    // so the blunt snout tip gets as many stations as it needs.
    const xs = new Set<number>();
    const D = 4096;
    for (let i = 0; i <= D; i++) xs.add(X0 + (X1 - X0) * i / D);
    for (const p of [...top, ...bottom]) if (p[0] >= X0 && p[0] <= X1) xs.add(p[0]);
    const dense = [...xs].sort((a, b) => a - b);
    const arc = new Float64Array(dense.length);
    for (let i = 1; i < dense.length; i++) {
      const dx = dense[i] - dense[i - 1];
      const dt = yTop(dense[i]) - yTop(dense[i - 1]);
      const db = yBot(dense[i]) - yBot(dense[i - 1]);
      arc[i] = arc[i - 1] + Math.hypot(dx, Math.max(Math.abs(dt), Math.abs(db)));
    }
    const total = arc[arc.length - 1] || 1;
    let j = 0;
    for (let k = 0; k < K; k++) {
      const target = total * k / (K - 1);
      while (j < dense.length - 2 && arc[j + 1] < target) j++;
      const span = arc[j + 1] - arc[j];
      const f = span > 0 ? clamp((target - arc[j]) / span, 0, 1) : 0;
      this.tX[k] = mix(dense[j], dense[j + 1], f);
    }
    this.tX[0] = X0; this.tX[K - 1] = X1;
    const minStep = (X1 - X0) * 1e-6;
    for (let k = 1; k < K; k++) this.tX[k] = Math.max(this.tX[k], this.tX[k - 1] + minStep);

    for (let k = 0; k < K; k++) {
      const a = yTop(this.tX[k]), b = yBot(this.tX[k]);
      this.tC[k] = (a + b) / 2;
      this.tH[k] = Math.max(0, (a - b) / 2);
    }
    smoothInPlace(this.tC, 2);
    smoothInPlace(this.tH, 2);
    // The mouth (tip to jaw hinge) keeps the drawn profile exactly.
    const hingeX = Math.max(toWorld(...spec.head.jawHinge)[0], toWorld(...spec.head.mouthTip)[0]);
    const mouthEnd = Number.isFinite(hingeX) ? this.sAtWorldX(hingeX) : 0;
    this.mouthEnd = mouthEnd;
    fillHollows(this.tC, this.tH, this.tX, mouthEnd);
    fairProfile(this.tC, this.tH, this.tX, mouthEnd);
    let H = 0;
    for (let k = 0; k < K; k++) H = Math.max(H, this.tH[k]);
    H = Math.max(H, 1e-3);
    // The snout opens from its tip: the pen's wobble must not fold it back over itself.
    this.tH[0] = 0;
    for (let k = 1; k < 0.02 * K; k++) {
      const up = Math.max(this.tC[k] + this.tH[k], this.tC[k - 1] + this.tH[k - 1]), down = Math.min(this.tC[k] - this.tH[k], this.tC[k - 1] - this.tH[k - 1]);
      this.tC[k] = (up + down) / 2; this.tH[k] = (up - down) / 2;
    }
    for (let k = 1; k < K; k++) this.tH[k] = Math.max(this.tH[k], H * 1e-3);
    this.maxHalfHeight = H;
    this.xStart = this.tX[0];
    this.xEnd = this.tX[K - 1];

    const sg = clamp(this.sAtX(gill.midX), 0.04, 0.8);
    this.sGill = sg;

    const g = (key: string) => this.form[key];
    const comp = g('section.compression'), peak = g('section.widthPeak'), shoulder = g('section.shoulder');
    const ridge = g('section.dorsalRidge'), vkeel = g('section.ventralKeel'), belly = g('section.bellyFlat'), pkeel = g('section.peduncleKeel');
    const headW = g('head.width'), snoutW = g('head.snoutWidth'), flat = g('head.snoutFlatten');
    for (let k = 0; k < K; k++) {
      const s = k / (K - 1);
      const h = this.tH[k];
      const env = s < peak ? Math.sin(HALF_PI * s / peak) ** 0.7 : Math.cos(HALF_PI * clamp((s - peak) / (1 - peak), 0, 1)) ** 0.9;
      const snoutFade = 1 - smoothstep(0, Math.max(0.06, sg), s);
      const tailFade = smoothstep(0.72, 1, s);
      const headFactor = 1 + (headW - 1) * (1 - smoothstep(sg - 0.05, sg + 0.08, s));
      let w = comp * mix(h, H * env, 0.6) * headFactor * (1 + 0.6 * flat * snoutFade);
      w = mix(snoutW * h * (1 + 0.6 * flat), w, smoothstep(0, Math.max(0.03, sg * 0.5), s));
      w *= 1 + 0.3 * pkeel * tailFade;
      this.tW[k] = w;
      this.tSh[k] = mix(shoulder, 0.5, tailFade * pkeel);
      this.tEZt[k] = clamp((1 + 0.85 * ridge * (0.4 + 0.6 * (1 - snoutFade))) * (1 - 0.5 * flat * snoutFade), 0.35, 1.9);
      this.tEZb[k] = clamp((1 + 0.85 * vkeel) * (1 - 0.55 * belly) * (1 - 0.5 * flat * snoutFade), 0.35, 1.9);
      this.tEYt[k] = clamp(1 + 0.85 * pkeel * tailFade, 0.35, 1.9);
      this.tEYb[k] = clamp(1 - 0.45 * belly * (1 - tailFade) + 0.85 * pkeel * tailFade, 0.35, 1.9);
    }
    const clampW = () => { for (let k = 0; k < K; k++) this.tW[k] = clamp(this.tW[k], 0.05 * this.tH[k], 3 * this.tH[k]); };
    clampW();
    smoothInPlace(this.tW, 2);
    // Fair the width like the depth: the head-width blend and the trunk's
    // depth noise must not leave a waist at the gill line seen from above.
    fairSeries(this.tW, this.tX, 0.045, undefined, this.mouthEnd);
    clampW();
    // The trunk tapers to the blade the caudal fin's rays sit in.
    for (let k = 0; k < K; k++) this.tW[k] *= 1 - clamp((k / (K - 1) - 0.82) / 0.18, 0, 1) ** 2;
    this.tW[0] = 0;
    this.anatomy = new Anatomy(this, gill);
  }

  private skin?: Relief;
  /** The relief that turns this smooth surface into the skin. */
  get relief(): Relief { return this.skin ??= new Relief(this); }

  // ---- profile ----------------------------------------------------------

  /** World length from snout tip to peduncle end. */
  get length() { return this.xEnd - this.xStart; }

  private interp(t: Float64Array, s: number): number {
    const f = clamp(s, 0, 1) * (K - 1);
    const i = Math.min(K - 2, Math.floor(f));
    const u = f - i;
    const p0 = t[Math.max(0, i - 1)], p1 = t[i], p2 = t[i + 1], p3 = t[Math.min(K - 1, i + 2)];
    // Catmull-Rom: C¹ through the stations.
    return p1 + 0.5 * u * (p2 - p0 + u * (2 * p0 - 5 * p1 + 4 * p2 - p3 + u * (3 * (p1 - p2) + p3 - p0)));
  }

  halfHeight(s: number): number { return Math.max(0, this.interp(this.tH, s)); }
  halfWidth(s: number): number { return clamp(this.interp(this.tW, s), 0, 3 * this.halfHeight(s)); }
  /** World-space centre of the section at s (Z = 0). */
  center(s: number): Vec3 { return [this.interp(this.tX, s), this.interp(this.tC, s), 0]; }

  /** s at construction x (clamped to [0, 1]). */
  sAtX(x: number): number { return this.sAtWorldX(x - CENTER_X); }

  sAtWorldX(X: number): number {
    if (!(X > this.tX[0])) return 0;
    if (!(X < this.tX[K - 1])) return 1;
    let lo = 0, hi = K - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.tX[mid] <= X) lo = mid; else hi = mid;
    }
    let a = lo / (K - 1), b = hi / (K - 1);
    for (let it = 0; it < 40; it++) {
      const m = (a + b) / 2;
      if (this.interp(this.tX, m) <= X) a = m; else b = m;
    }
    return (a + b) / 2;
  }

  /** Swim-deformation coordinate for world X: 0 at the snout tip, 1 at the peduncle end (unclamped). */
  axial(X: number): number { return (X - this.xStart) / Math.max(1e-9, this.xEnd - this.xStart); }

  // ---- sections -----------------------------------------------------------

  private section(s: number): Section {
    s = clamp(s, 0, 1);
    const hit = this.cache.get(s);
    if (hit) return hit;
    const h = Math.max(1e-6, this.halfHeight(s));
    const w = Math.max(1e-6, this.halfWidth(s));
    const sh = clamp(this.interp(this.tSh, s), 0.05, 0.95);
    const eYt = clamp(this.interp(this.tEYt, s), 0.35, 1.9), eYb = clamp(this.interp(this.tEYb, s), 0.35, 1.9);
    const eZt = clamp(this.interp(this.tEZt, s), 0.35, 1.9), eZb = clamp(this.interp(this.tEZb, s), 0.35, 1.9);
    const C = this.interp(this.tC, s), X = this.interp(this.tX, s);
    const hu = 2 * h * sh, hl = 2 * h * (1 - sh), ys = C + h - hu;
    const arc = new Float64Array(2 * M + 1);
    let py = hu, pz = 0;
    for (let i = 1; i <= 2 * M; i++) {
      let y: number, z: number;
      if (i <= M) {
        const phi = HALF_PI * i / M;
        y = hu * Math.cos(phi) ** eYt; z = w * Math.sin(phi) ** eZt;
      } else {
        const phi = HALF_PI * (1 - (i - M) / M);
        y = -hl * Math.max(0, Math.cos(phi)) ** eYb; z = w * Math.max(0, Math.sin(phi)) ** eZb;
      }
      arc[i] = arc[i - 1] + Math.hypot(y - py, z - pz);
      py = y; pz = z;
    }
    let L = arc[2 * M];
    if (!(L > 1e-12)) { for (let i = 0; i <= 2 * M; i++) arc[i] = i; L = 2 * M; }
    const sec: Section = { X, C, h, w, hu, hl, ys, eYt, eYb, eZt, eZb, arc, L };
    this.cache.set(s, sec);
    if (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value!);
    return sec;
  }

  /** Point and 2D section normal (Y, Z components) at θ. */
  private evalSection(sec: Section, theta: number): { p: Vec3; nY: number; nZ: number } {
    let t = theta % TAU;
    if (t < 0) t += TAU;
    const side = t <= Math.PI ? 1 : -1;
    const th = side > 0 ? t : TAU - t;
    const target = th / Math.PI * sec.L;
    const arc = sec.arc;
    let lo = 0, hi = 2 * M;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (arc[mid] <= target) lo = mid; else hi = mid;
    }
    const span = arc[hi] - arc[lo];
    const f = span > 0 ? clamp((target - arc[lo]) / span, 0, 1) : 0;
    const node = lo + f;
    let Y: number, Z: number, nY: number, nZ: number;
    if (node <= M) {
      const phi = HALF_PI * node / M;
      const c = Math.max(0, Math.cos(phi)), s = Math.max(0, Math.sin(phi));
      Y = sec.ys + sec.hu * c ** sec.eYt;
      Z = sec.w * s ** sec.eZt;
      nY = (2 / sec.eYt) * c ** (2 - sec.eYt) / Math.max(sec.hu, 1e-9);
      nZ = (2 / sec.eZt) * s ** (2 - sec.eZt) / sec.w;
    } else {
      const phi = HALF_PI * (1 - (node - M) / M);
      const c = Math.max(0, Math.cos(phi)), s = Math.max(0, Math.sin(phi));
      Y = sec.ys - sec.hl * c ** sec.eYb;
      Z = sec.w * s ** sec.eZb;
      nY = -(2 / sec.eYb) * c ** (2 - sec.eYb) / Math.max(sec.hl, 1e-9);
      nZ = (2 / sec.eZb) * s ** (2 - sec.eZb) / sec.w;
    }
    const l = Math.hypot(nY, nZ) || 1;
    return { p: [sec.X, Y, side * Z], nY: nY / l, nZ: side * nZ / l };
  }

  /** World position of the surface at (s, θ). */
  point(s: number, theta: number): Vec3 {
    return this.evalSection(this.section(s), theta).p;
  }

  /** ∂P/∂s by central differences on the C¹ tables. */
  private dPds(s: number, theta: number): Vec3 {
    const d = 1e-4;
    const a = Math.max(0, s - d), b = Math.min(1, s + d);
    const pa = this.point(a, theta), pb = this.point(b, theta);
    const k = 1 / (b - a);
    return [(pb[0] - pa[0]) * k, (pb[1] - pa[1]) * k, (pb[2] - pa[2]) * k];
  }

  /** Tangent frame at (s, θ): the normal is the analytic section normal tilted
   * by the profile slope, cross(∂P/∂θ, ∂P/∂s). */
  frame(s: number, theta: number): SurfaceFrame {
    s = clamp(s, 0, 1);
    const e = this.evalSection(this.section(s), theta);
    const Ps = this.dPds(s, theta);
    const Tt: Vec3 = [0, -e.nZ, e.nY];
    const n2: Vec3 = [0, e.nY, e.nZ];
    const normal = norm(cross(Tt, Ps), n2);
    const along: Vec3 = [Ps[0] - normal[0] * dot(normal, Ps), Ps[1] - normal[1] * dot(normal, Ps), Ps[2] - normal[2] * dot(normal, Ps)];
    const tangent = norm(along, norm(cross(normal, Tt), [1, 0, 0]));
    const bitangent = norm(cross(tangent, normal), Tt);
    return { tangent, bitangent, normal };
  }

  normal(s: number, theta: number): Vec3 { return this.frame(s, theta).normal; }

  /** World length per unit s and per radian of θ at (s, θ). Per unit v
   * (= θ/2π) multiply `dtheta` by 2π; it is constant around a section. */
  metric(s: number, theta: number): { ds: number; dtheta: number } {
    const Ps = this.dPds(clamp(s, 0, 1), theta);
    return { ds: Math.hypot(Ps[0], Ps[1], Ps[2]), dtheta: this.section(s).L / Math.PI };
  }

  /** Perimeter of the section at s. */
  girth(s: number): number { return 2 * this.section(s).L; }

  /** θ of the widest point (shoulder) on the +Z flank at s. */
  shoulderTheta(s: number): number {
    const sec = this.section(s);
    return Math.PI * sec.arc[M] / sec.L;
  }

  // ---- side mapping -------------------------------------------------------

  /** Construction (x, y) on a flank → surface parameters. `inside` is false
   * when the point lies outside the body silhouette (it is clamped onto it). */
  fromSide(x: number, y: number, flank: 1 | -1 = 1): { s: number; theta: number; inside: boolean } {
    const s = this.sAtX(x);
    const sec = this.section(s);
    const Y = CENTER_Y - y;
    let node: number;
    if (Y >= sec.ys) {
      const q = clamp((Y - sec.ys) / Math.max(sec.hu, 1e-12), 0, 1);
      const phi = Math.acos(clamp(q ** (1 / sec.eYt), 0, 1));
      node = phi / HALF_PI * M;
    } else {
      const q = clamp((sec.ys - Y) / Math.max(sec.hl, 1e-12), 0, 1);
      const phi = Math.acos(clamp(q ** (1 / sec.eYb), 0, 1));
      node = M + (1 - phi / HALF_PI) * M;
    }
    node = clamp(node, 0, 2 * M);
    const i = Math.min(2 * M - 1, Math.floor(node));
    const a = sec.arc[i] + (node - i) * (sec.arc[i + 1] - sec.arc[i]);
    const th = Math.PI * clamp(a / sec.L, 0, 1);
    const theta = flank >= 0 || th === 0 ? th : TAU - th;
    const X = x - CENTER_X;
    const inside = X >= this.xStart && X <= this.xEnd && Y <= sec.C + sec.h && Y >= sec.C - sec.h;
    return { s, theta, inside };
  }

  /** Surface parameters → construction-space side position, flank and facing. */
  toSide(s: number, theta: number): SidePoint {
    const p = this.point(s, theta);
    const n = this.normal(s, theta);
    let t = theta % TAU;
    if (t < 0) t += TAU;
    return { x: p[0] + CENTER_X, y: CENTER_Y - p[1], flank: t <= Math.PI ? 1 : -1, facing: Math.abs(n[2]) };
  }

  /** The surface point (and frame) under construction (x, y) on a flank. */
  attach(x: number, y: number, flank: 1 | -1 = 1): Attachment {
    const { s, theta } = this.fromSide(x, y, flank);
    return { s, theta, point: this.point(s, theta), ...this.frame(s, theta) };
  }

  /** The dorsal (θ = 0) or ventral (θ = π) midline at construction x. */
  midline(x: number, which: 'dorsal' | 'ventral'): Attachment {
    const s = this.sAtX(x);
    const theta = which === 'dorsal' ? 0 : Math.PI;
    return { s, theta, point: this.point(s, theta), ...this.frame(s, theta) };
  }
}

/** Head outline (snout → gill line) + trunk behind the gill line, world space,
 * each strictly increasing in X and sharing the snout point. */
function mergeProfile(spec: FishSpec): { top: [number, number][]; bottom: [number, number][] } {
  const finite = (p: Point | undefined): p is Point => !!p && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  const nearest = (line: Point[], q: Point) => {
    let best = 0, d = Infinity;
    line.forEach((p, i) => { const e = Math.hypot(p[0] - q[0], p[1] - q[1]); if (e < d) { d = e; best = i; } });
    return best;
  };
  const bodyTop = spec.body.top.filter(finite), bodyBot = spec.body.bottom.filter(finite);
  const headTop = spec.head.top.filter(finite), headBot = spec.head.bottom.filter(finite);
  let top: Point[], bottom: Point[];
  if (headTop.length >= 2 && headBot.length >= 2 && finite(spec.head.corners[1]) && finite(spec.head.corners[2])) {
    const kt = nearest(bodyTop, spec.head.corners[1]);
    const kb = nearest(bodyBot, spec.head.corners[2]);
    top = [...headTop, ...bodyTop.slice(kt + 1)];
    bottom = [...headBot, ...bodyBot.slice(kb + 1)];
  } else {
    top = bodyTop; bottom = bodyBot;
  }
  const snout: Point = headTop.length && headBot.length
    ? [(top[0][0] + bottom[0][0]) / 2, (top[0][1] + bottom[0][1]) / 2]
    : [Math.min(top[0][0], bottom[0][0]), (top[0][1] + bottom[0][1]) / 2];
  const span = Math.max(1, Math.max(...top.map(p => p[0])) - snout[0]);
  const monotone = (line: Point[]) => {
    const out: [number, number][] = [toWorld(...snout)];
    for (const p of line.slice(1)) {
      const w = toWorld(...p);
      if (w[0] > out[out.length - 1][0] + span * 1e-6) out.push(w);
    }
    if (out.length < 2) out.push([out[0][0] + span, out[0][1]]);
    return out;
  };
  return { top: monotone(top), bottom: monotone(bottom) };
}

/** Linear interpolation of Y over an X-increasing polyline (clamped ends). */
function sampler(line: [number, number][]) {
  return (X: number) => {
    if (X <= line[0][0]) return line[0][1];
    const n = line.length;
    if (X >= line[n - 1][0]) return line[n - 1][1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (line[mid][0] <= X) lo = mid; else hi = mid;
    }
    const f = (X - line[lo][0]) / (line[hi][0] - line[lo][0]);
    return line[lo][1] + (line[hi][1] - line[lo][1]) * f;
  };
}

/** Fills the hollows of either outline that are tighter than a fish is deep (the
 * notch where the drawn head meets the trunk, dips behind a hump): each outline
 * is closed by a parabola of radius `R`, which cannot reach into them, by a seventh of the half-depth at most. Bumps, and the
 * tail, stay as drawn. */
function fillHollows(c: Float64Array, h: Float64Array, x: Float64Array, protect: number) {
  const n = h.length, R = 2.5 * Math.max(...h), most = 0.06 * R, length = x[n - 1] - x[0], step = length / n;
  // Far enough out that a steep front is no hollow.
  const pad = 2.5 * R, centres = Array.from({ length: Math.ceil((length + 2 * pad) / step) }, (_, i) => x[0] - pad + i * step);
  const close = (line: Float64Array) => {
    const rest = centres.map(a => { let m = -Infinity; for (let i = 0; i < n; i++) m = Math.max(m, line[i] - (x[i] - a) ** 2 / (2 * R)); return m; });
    return line.map((_, i) => { let m = Infinity; centres.forEach((a, k) => { m = Math.min(m, rest[k] + (x[i] - a) ** 2 / (2 * R)); }); return m; });
  };
  const top = close(h.map((v, i) => v + c[i])), bottom = close(h.map((v, i) => v - c[i]));
  for (let i = 0; i < n; i++) {
    const at = i / (n - 1), on = smoothstep(protect, protect + 0.1, at) * (1 - smoothstep(0.75, 0.92, at));
    const fill = (gap: number) => on * most * (1 - Math.exp(-gap / most));
    const t = c[i] + h[i] + fill(top[i] - c[i] - h[i]), b = h[i] - c[i] + fill(bottom[i] - h[i] + c[i]);
    c[i] = (t - b) / 2; h[i] = (t + b) / 2;
  }
}

/** Fairs the merged side profile so the silhouette reads as one organic curve
 * (Phase D). The 2D outline carries pen-scale noise and a notch where the head
 * curve meets the trunk; a side drawing hides them, a lit 3D surface turns them
 * into lumps and bands. Scale-aware: the window is a fraction of the body
 * length but never more than ~⅓ of the local half-depth, is zero ahead of the
 * jaw hinge and ramps in behind it (mouth, lips and jaw keep their placement),
 * eases off toward the peduncle end, and the centre line (eel bends) is
 * smoothed less than the depth. A curvature-limited Laplacian pass then irons
 * out any remaining kink sharper than the body depth can explain. The window
 * is far shorter than the body's own curves, so proportions are kept (no
 * rescale: a global one would move the mouth). */
function fairProfile(c: Float64Array, h: Float64Array, x: Float64Array, protect = 0) {
  const n = h.length;
  let H0 = 0;
  for (let k = 0; k < n; k++) H0 = Math.max(H0, h[k]);
  if (!(H0 > 0)) return;
  const length = Math.max(1e-6, x[n - 1] - x[0]);
  const station = length / (n - 1);
  const depth = h.slice();
  fairSeries(h, x, 0.032, depth, protect);
  fairSeries(c, x, 0.012, depth, protect);
  // Curvature limit: second differences larger than a radius of ~0.6 H allow.
  const limit = station * station / (0.6 * H0);
  for (const a of [h, c]) {
    for (let it = 0; it < 24; it++) {
      let changed = false;
      const src = a.slice();
      for (let i = 2; i < n - 2; i++) {
        if (i / (n - 1) < Math.max(0.05, protect + 0.1)) continue;
        const d2 = src[i - 1] - 2 * src[i] + src[i + 1];
        if (Math.abs(d2) > limit) { a[i] = src[i] + 0.25 * d2; changed = true; }
      }
      if (!changed) break;
    }
  }
}

/** Variable-window Gaussian over a station table (σ = `frac` of the length):
 * zero at the snout tip, full by ~20 % of the length, easing off toward the
 * peduncle end. */
function fairSeries(a: Float64Array, x: Float64Array, frac: number, depth?: Float64Array, protect = 0) {
  const n = a.length;
  const station = Math.max(1e-9, (x[n - 1] - x[0]) / (n - 1));
  const sigmaLen = frac * (x[n - 1] - x[0]);
  const src = a.slice();
  for (let i = 1; i < n - 1; i++) {
    const f = i / (n - 1);
    // Never wider than ~0.35 of the local half-depth: a thin eel keeps its
    // local shape, a deep body loses only its pen-scale wobble.
    const len = depth ? Math.min(sigmaLen, 0.35 * depth[i]) : sigmaLen;
    // Ramp in from the snout, and only behind the mouth (`protect`: the jaw
    // hinge's s).
    const sg = len / station * smoothstep(0.03, 0.2, f) * smoothstep(protect + 0.03, protect + 0.1, f) * (1 - 0.7 * smoothstep(0.9, 1, f));
    if (sg < 0.5) continue;
    const r = Math.min(Math.ceil(sg * 2.5), i, n - 1 - i);
    let acc = 0, wsum = 0;
    for (let k = -r; k <= r; k++) { const w = Math.exp(-(k * k) / (2 * sg * sg)); acc += src[i + k] * w; wsum += w; }
    a[i] = acc / wsum;
  }
}

/** Gaussian smoothing (σ in samples) keeping both end values. */
function smoothInPlace(a: Float64Array, sigma: number) {
  const r = Math.ceil(sigma * 3);
  const weights = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const src = a.slice();
  const n = a.length;
  for (let i = 1; i < n - 1; i++) {
    // Shrink the window near the ends so the end values keep their influence.
    const rr = Math.min(r, i, n - 1 - i);
    let acc = 0, wsum = 0;
    for (let k = -rr; k <= rr; k++) { const w = weights[k + r]; acc += src[i + k] * w; wsum += w; }
    a[i] = acc / wsum;
  }
}
