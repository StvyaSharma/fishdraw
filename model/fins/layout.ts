/** FinSpec → FinLayout: the fin as an ordered list of membrane columns, each a
 * 2D path from a root on the base to the membrane edge (docs/3d-plan.md §7).
 *
 * Everything here is construction space and comes straight from the spec:
 * ray columns follow `spec.rays`, the membrane edge follows `spec.margin`
 * (soft fins, tails, adipose, ribbon) or `spec.webs` (spiny fins), and the
 * columns between rays blend their two neighbouring rays, bent so their ends
 * land on the edge. No randomness. */
import type { FinSpec, Point } from '../../fishdraw.ts';

export type RayKind = 'none' | 'soft' | 'spine';

/** How a column's root is fixed to the body. */
export type RootAttach = 'dorsal' | 'ventral' | 'caudal' | 'flank' | 'pelvic';

export interface Column {
  /** 2D path root → end (construction space), at least two distinct points. */
  path: Point[];
  /** Cumulative arc length along `path`. */
  cum: number[];
  /** Arc length where the membrane ends (≤ total; spines run past it). */
  memEnd: number;
  /** A ray runs along this column. */
  ray: RayKind;
  /** Rays that split into two in their outer third. */
  branch: boolean;
  /** Fractional ray index: rays sit on integers (used for pleating). */
  rayCoord: number;
  /** 0..1 along the base (geometry: cupping, fillet taper). */
  u: number;
  attach: RootAttach;
  /** Atlas u (paint's convention, model/paint/fins.ts): the arc fraction of
   * the spec rays' roots, interpolated between rays by arc along the base and
   * clamped to [0, 1] outside the first/last ray. Set by `finLayout`. */
  uv?: number;
  /** Atlas v = arc length / vLength (v = 1 at the spec ray's tip; spiny
   * membranes end below it). Set by `finLayout`. */
  vLength?: number;
}

export interface FinLayout {
  fin: FinSpec;
  columns: Column[];
  /** Fleshy, rayless (adipose): thick rounded membrane. */
  fleshy: boolean;
  /** Typical spacing between neighbouring ray ends (pleat amplitude scale). */
  raySpacing: number;
  /** Several separate small fins (finlet trains): column ranges [start, end). */
  pieces: [number, number][];
}

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp2 = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const finite = (p: Point | undefined): p is Point => !!p && Number.isFinite(p[0]) && Number.isFinite(p[1]);

function clean(path: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const p of path) if (finite(p) && (!out.length || dist(p, out[out.length - 1]) > 1e-6)) out.push([p[0], p[1]]);
  return out;
}

export function cumulative(path: readonly Point[]): number[] {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + dist(path[i], path[i - 1]));
  return cum;
}

/** Point at arc length d along a path with its cumulative table; linear
 * extrapolation past either end along the end segments. */
export function pointAt(path: readonly Point[], cum: readonly number[], d: number): Point {
  const n = path.length;
  if (n === 1) return [path[0][0], path[0][1]];
  const total = cum[n - 1];
  if (d <= 0 || total <= 0) {
    const a = path[0], b = path[1];
    const l = dist(a, b) || 1;
    return [a[0] + (b[0] - a[0]) / l * d, a[1] + (b[1] - a[1]) / l * d];
  }
  if (d >= total) {
    const a = path[n - 2], b = path[n - 1];
    const l = dist(a, b) || 1;
    const e = d - total;
    return [b[0] + (b[0] - a[0]) / l * e, b[1] + (b[1] - a[1]) / l * e];
  }
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
  const span = cum[hi] - cum[lo];
  return lerp2(path[lo], path[hi], span > 0 ? (d - cum[lo]) / span : 0);
}

/** Point at arc fraction f (0..1) of a polyline. */
function along(path: readonly Point[], f: number, cum = cumulative(path)): Point {
  return pointAt(path, cum, Math.max(0, Math.min(1, f)) * cum[cum.length - 1]);
}

/** Resample a path to n points uniform in arc length. */
function resampleN(path: readonly Point[], n: number): Point[] {
  const cum = cumulative(path);
  const out: Point[] = [];
  for (let i = 0; i < n; i++) out.push(pointAt(path, cum, cum[cum.length - 1] * i / (n - 1)));
  return out;
}

/** A column from a path, guaranteeing two distinct points. */
function column(path: readonly Point[], fields: Omit<Column, 'path' | 'cum' | 'memEnd'> & { memFraction?: number }): Column {
  let p = clean(path);
  if (p.length === 0) p = [[0, 0]];
  if (p.length === 1) p = [p[0], [p[0][0], p[0][1] - 1e-3]];
  const cum = cumulative(p);
  const { memFraction = 1, ...rest } = fields;
  return { path: p, cum, memEnd: cum[cum.length - 1] * memFraction, ...rest };
}

function baseParams(roots: readonly Point[]): number[] {
  const cum = cumulative(roots);
  const total = cum[cum.length - 1];
  return cum.map((c, i) => total > 1e-9 ? c / total : roots.length > 1 ? i / (roots.length - 1) : 0);
}

/** Margin indices nearest to each ray tip, forced monotone with fixed ends. */
function tipIndices(margin: readonly Point[], tips: readonly Point[]): number[] {
  const n = tips.length, m = margin.length;
  const out: number[] = [];
  let lo = 0;
  for (let i = 0; i < n; i++) {
    if (i === 0) { out.push(0); continue; }
    if (i === n - 1) { out.push(m - 1); continue; }
    let best = lo, bd = Infinity;
    // Keep room for the remaining rays.
    const hi = Math.max(lo, m - 1 - (n - 1 - i));
    for (let k = lo; k <= hi; k++) { const d = dist(margin[k], tips[i]); if (d < bd) { bd = d; best = k; } }
    out.push(best);
    lo = best;
  }
  return out;
}

export interface LayoutOptions {
  /** Columns inserted between neighbouring rays (soft fins, tails). */
  between: number;
  /** Samples per ray path. */
  samples: number;
}

/** Soft rays + margin (fin_a fins and trait tails). `rays[i]` start at `roots[i]`. */
function rayed(fin: FinSpec, roots: Point[], rays: Point[][], margin: Point[], rayFlags: RayKind[], attach: RootAttach, opt: LayoutOptions): Column[] {
  const n = rays.length;
  const tips = rays.map(r => r[r.length - 1]);
  const idx = margin.length >= 2 ? tipIndices(margin, tips) : tips.map((_, i) => i);
  const ends = margin.length >= 2 ? idx.map(k => margin[k]) : tips;
  const us = baseParams(roots), J = opt.samples;
  // The membrane is ruled from the base to the edge, bowed as the rays bow: each
  // ray's departure from its chord half way along, per unit of its length, shared
  // with its neighbours (the pen moves every ray by itself; a web cannot).
  let bow = rays.map((r): [Point, number] => {
    const m = along(r, 0.5), c = lerp2(r[0], r[r.length - 1], 0.5);
    return [[m[0] - c[0], m[1] - c[1]], dist(r[0], r[r.length - 1])];
  });
  for (let it = 0; it < 12; it++) bow = bow.map(([p, l], i) => {
    const [a, la] = bow[Math.max(0, i - 1)], [b, lb] = bow[Math.min(n - 1, i + 1)];
    return [lerp2(p, lerp2(a, b, 0.5), 0.5), l / 2 + (la + lb) / 4];
  });
  const between = n > 40 ? Math.min(1, opt.between) : opt.between;
  const softRays = rayFlags.filter(r => r !== 'none').length;
  const lines: (Line & { i: number; f: number })[] = [];
  const line = (root: Point, end: Point, i: number, f: number) => {
    const i1 = Math.min(n - 1, i + 1), b = lerp2(bow[i][0], bow[i1][0], f), l = Math.max(1e-6, bow[i][1] + (bow[i1][1] - bow[i][1]) * f);
    lines.push({ root, end, i, f, bow: [b[0] / l, b[1] / l] });
  };
  for (let i = 0; i < n; i++) {
    line(roots[i], ends[i], i, 0);
    if (i === n - 1) break;
    // Membrane between ray i and i + 1: the margin stretch between their tips.
    const stretch = margin.length >= 2 ? margin.slice(idx[i], idx[i + 1] + 1) : [ends[i], ends[i + 1]];
    const sc = cumulative(stretch);
    // A long stretch of edge between two rays (a ray much shorter than its
    // neighbour) gets more columns so the membrane follows the whole edge.
    const sub = Math.max(between, Math.min(10, stretch.length - 2, Math.round(sc[sc.length - 1] / Math.max(1e-6, spacingOf(ends)) * (between + 1)) - 1));
    for (let k = 1; k <= sub; k++) {
      const f = k / (sub + 1);
      line(lerp2(roots[i], roots[i + 1], f), sc[sc.length - 1] > 1e-9 ? along(stretch, f, sc) : lerp2(ends[i], ends[i + 1], f), i, f);
    }
  }
  if (attach !== 'caudal') uncross(lines);
  return lines.map(l => {
    const { i, f } = l, i1 = Math.min(n - 1, i + 1), ray = f === 0 ? rayFlags[i] : 'none';
    const path = Array.from({ length: J }, (_, j): Point => {
      const t = j / (J - 1), p = lerp2(l.root, l.end, t), o = bowAt(l, t);
      return [p[0] + o[0], p[1] + o[1]];
    });
    const branch = ray === 'soft' && (fin.texture === 'trait' ? fin.kind === 'tail' && i > 1 && i < n - 2 : i > 0 && i < n - 1 && softRays > 3);
    return column(path, { ray, branch, rayCoord: i + f, u: us[i] + (us[i1] - us[i]) * f, attach });
  });
}

/** One membrane line, base to edge; `bow` is its departure from straight half way, per unit length. */
interface Line { root: Point; end: Point; bow: Point }

/** The bow at fraction t of a line. */
function bowAt(l: Line, t: number): Point {
  const q = 4 * t * (1 - t) * dist(l.root, l.end);
  return [l.bow[0] * q, l.bow[1] * q];
}

/** Where the drawn edge doubles back beside itself, or under the base, one part
 * of the fin or the body hides the other: a line keeps at least a sliver above
 * the base, and from the longest line outward, one that would cross the line
 * before it stands against it instead. */
function uncross(lines: Line[]): void {
  const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const last = lines.length - 1, long = lines.reduce((m, l, k) => dist(l.root, l.end) > dist(lines[m].root, lines[m].end) ? k : m, 0);
  // Which side of the base the fin is on.
  let side = 0;
  for (let k = 1; k <= last; k++) side += cross(lines[k - 1].root, lines[k].root, lines[k].end);
  side = Math.sign(side);
  const least = 0.04 * dist(lines[long].root, lines[long].end);
  lines.forEach((l, k) => {
    const a = lines[Math.max(0, k - 1)].root, b = lines[Math.min(last, k + 1)].root, width = dist(a, b) || 1;
    const up: Point = [side * (a[1] - b[1]) / width, side * (b[0] - a[0]) / width];
    const low = least - (l.end[0] - l.root[0]) * up[0] - (l.end[1] - l.root[1]) * up[1];
    if (low > 0) l.end = [l.end[0] + up[0] * low, l.end[1] + up[1] * low];
  });
  for (const way of [1, -1]) for (let k = long + way; k >= 0 && k <= last; k += way) {
    const { root, end } = lines[k - way], l = lines[k], turn = -side * way;
    const d: Point = [end[0] - root[0], end[1] - root[1]], len = Math.hypot(...d) || 1;
    const t = Math.max(0.05, Math.min(1, ((l.end[0] - root[0]) * d[0] + (l.end[1] - root[1]) * d[1]) / (len * len)));
    const o = bowAt(lines[k - way], t), off = (cross(root, end, l.end) - d[0] * o[1] + d[1] * o[0]) * turn / len;
    const apart = Math.min(0.02 * len, 0.6 * dist(root, l.root));
    if (off >= 0 && cross(l.root, l.end, end) * turn <= 0) continue;
    l.end = [root[0] + d[0] * t + o[0] - apart / len * turn * d[1], root[1] + d[1] * t + o[1] + apart / len * turn * d[0]];
  }
}

function spacingOf(points: readonly Point[]): number {
  let s = 0;
  for (let i = 1; i < points.length; i++) s += dist(points[i], points[i - 1]);
  return points.length > 1 ? s / (points.length - 1) : 1;
}

function attachOf(fin: FinSpec): RootAttach {
  if (fin.kind === 'pectoral') return 'flank';
  if (fin.kind === 'pelvic') return 'pelvic';
  return fin.attach === 'flank' ? 'flank' : fin.attach;
}

function softLayout(fin: FinSpec, opt: LayoutOptions): FinLayout {
  const roots = fin.rays.map(r => r[0]);
  const rays = fin.rays.map(r => clean(r).length >= 2 ? clean(r) : [r[0], [r[0][0], r[0][1] - 1e-3] as Point]);
  const flags: RayKind[] = rays.map(() => 'soft');
  const cols = rayed(fin, roots, rays, clean(fin.margin), flags, attachOf(fin), opt);
  return { fin, columns: cols, fleshy: false, raySpacing: spacing(rays.map(r => r[r.length - 1])), pieces: [[0, cols.length]] };
}

/** fin_b: straight spines base → tip; membrane edge = the scalloped webs,
 * which start 10 % below one tip and end 10 % below the next. */
function spinyLayout(fin: FinSpec, opt: LayoutOptions): FinLayout {
  const attach = attachOf(fin);
  const rays = fin.rays.map(r => clean(r));
  const roots = fin.rays.map(r => r[0]);
  const us = baseParams(roots);
  const webs = fin.webs ?? [];
  const cols: Column[] = [];
  const n = rays.length;
  const ray = (i: number) => rays[i].length >= 2 ? rays[i] : [roots[i], [roots[i][0], roots[i][1] - 1e-3] as Point];
  for (let i = 0; i < n; i++) {
    const r = ray(i), len = dist(r[0], r[r.length - 1]) || 1;
    // The webs on either side meet the spine at one point (the mean, where the pen parted them).
    const meets = [webs[i - 1]?.at(-1), webs[i]?.[0]].filter(finite);
    const at = meets.map(p => ((p[0] - r[0][0]) * (r[r.length - 1][0] - r[0][0]) + (p[1] - r[0][1]) * (r[r.length - 1][1] - r[0][1])) / len ** 2);
    const memFraction = at.length ? Math.max(0.2, Math.min(1, at.reduce((a, b) => a + b) / at.length)) : 0.9;
    cols.push(column(resampleN(r, opt.samples), { ray: 'spine', branch: false, rayCoord: i, u: us[i], attach, memFraction }));
    if (i === n - 1) break;
    const web = clean(webs[i] ?? []), m = opt.between * 2 + 1;
    for (let k = 0; k < m; k++) {
      const f = (k + 0.5) / m;
      const end = web.length > 1 ? along(web, f) : lerp2(r[r.length - 1], rays[i + 1].at(-1) ?? r[r.length - 1], f);
      cols.push(column(resampleN([lerp2(roots[i], roots[i + 1], f), end], opt.samples), { ray: 'none', branch: false, rayCoord: i + f, u: us[i] + (us[i + 1] - us[i]) * f, attach }));
    }
  }
  return { fin, columns: cols, fleshy: false, raySpacing: spacing(fin.margin), pieces: [[0, cols.length]] };
}

/** Finlet trains: each spike is its own small triangular fin, from the base
 * point before it to the one after, with its ray up the middle. */
function finletLayout(fin: FinSpec, opt: LayoutOptions): FinLayout {
  const attach = attachOf(fin);
  const base = clean(fin.base);
  const cols: Column[] = [];
  const pieces: [number, number][] = [];
  const samples = Math.max(4, Math.ceil(opt.samples / 2));
  for (const ray of fin.rays) {
    if (ray.length < 2 || !finite(ray[0]) || !finite(ray[1])) continue;
    const [root, tip] = ray;
    let k = 0, bd = Infinity;
    base.forEach((p, i) => { const d = dist(p, root); if (d < bd) { bd = d; k = i; } });
    const a = base[Math.max(0, k - 1)], b = base[Math.min(base.length - 1, k + 1)];
    if (dist(a, b) < 1e-6) continue;
    const start = cols.length;
    const per = Math.max(2, opt.between + 1);
    // Columns across the base a → root → b, ends on the outline a → tip → b.
    const edge = [a, tip, b];
    const ec = cumulative(edge);
    const roots = [a, root, b];
    const rc = cumulative(roots);
    for (let j = 0; j <= per * 2; j++) {
      const f = j / (per * 2);
      const r = pointAt(roots, rc, f * rc[2]);
      // Map f so the middle column (f = ½) ends exactly at the tip.
      const e = f <= 0.5 ? pointAt(edge, ec, f * 2 * ec[1]) : pointAt(edge, ec, ec[1] + (f - 0.5) * 2 * (ec[2] - ec[1]));
      const d = dist(r, e);
      // Keep the corner columns a sliver long so the grid never fully collapses.
      const end: Point = d < 0.15 ? [e[0] + (tip[0] - r[0]) * 0.03, e[1] + (tip[1] - r[1]) * 0.03] : e;
      cols.push(column(resampleN([r, end], samples), { ray: j === per ? 'soft' : 'none', branch: false, rayCoord: f * 2 - 1, u: 0, attach }));
    }
    pieces.push([start, cols.length]);
  }
  // u: position along the whole train's base.
  const bc = cumulative(base), total = bc[bc.length - 1] || 1;
  for (const c of cols) {
    const r = c.path[0];
    let k = 0, bd = Infinity;
    base.forEach((p, i) => { const d = dist(p, r); if (d < bd) { bd = d; k = i; } });
    c.u = bc[k] / total;
  }
  return { fin, columns: cols, fleshy: false, raySpacing: 2, pieces };
}

/** Adipose: a fleshy rayless lobe. Columns run from the base to the drawn
 * margin as far as its rearmost point; the base reaches half way under the
 * drawn overhang, so the lobe sits on the back rather than hanging off it. */
function adiposeLayout(fin: FinSpec, opt: LayoutOptions): FinLayout {
  const rear = fin.margin.reduce((best, p, i) => p[0] > fin.margin[best][0] ? i : best, 0);
  const end = fin.base[fin.base.length - 1], over = Math.max(0, fin.margin[rear][0] - end[0]);
  const base = clean([...fin.base, [end[0] + 0.5 * over, end[1]]]), margin = clean(fin.margin.slice(0, rear + 1));
  const n = Math.max(6, opt.between * 6 + 6);
  const bc = cumulative(base), mc = cumulative(margin);
  const cols: Column[] = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const r = pointAt(base, bc, f * bc[bc.length - 1]);
    let e = pointAt(margin, mc, f * mc[mc.length - 1]);
    // Keep the end columns a hair long so the grid never fully collapses.
    if (dist(r, e) < 0.2) e = [r[0], r[1] - 0.2];
    cols.push(column(resampleN([r, e], opt.samples), { ray: 'none', branch: false, rayCoord: 0, u: f, attach: attachOf(fin) }));
  }
  return { fin, columns: cols, fleshy: true, raySpacing: 1, pieces: [[0, cols.length]] };
}

/** Trait tails (truncate, pointed, heterocercal): base = [top, ...roots,
 * bottom], rays[i] starts at base[i + 1], margin[k] is the edge point of base[k]. */
function traitTailLayout(fin: FinSpec, opt: LayoutOptions): FinLayout {
  const base = fin.base, margin = clean(fin.margin);
  const k = base.length;
  const rays: Point[][] = [];
  const flags: RayKind[] = [];
  for (let i = 0; i < k; i++) {
    const edge = margin[Math.min(margin.length - 1, Math.round(i * (margin.length - 1) / Math.max(1, k - 1)))];
    const ray = i > 0 && i < k - 1 ? clean(fin.rays[i - 1] ?? []) : [];
    if (ray.length >= 2) { rays.push(ray); flags.push('soft'); }
    else { rays.push([base[i], edge]); flags.push(i > 0 && i < k - 1 ? 'none' : 'soft'); }
  }
  const cols = rayed(fin, base, rays, margin, flags, 'caudal', opt);
  return { fin, columns: cols, fleshy: false, raySpacing: spacing(margin), pieces: [[0, cols.length]] };
}

/** Eel ribbon: upper roots → upper margin, a fan from the tail end round the
 * join, lower roots → lower margin. Base = [upper roots, end, lower roots]. */
function ribbonLayout(fin: FinSpec, opt: LayoutOptions): FinLayout {
  const base = fin.base, margin = fin.margin;
  // base = upper roots + tail end + lower roots; margin = upper + join + lower.
  const U = fin.upper ?? 0, L = base.length - 1 - U, J = margin.length - U - L;
  const tailEnd = base[U];
  const rayRoots = new Set(fin.rays.map(r => `${r[0][0].toFixed(4)},${r[0][1].toFixed(4)}`));
  const cols: Column[] = [];
  const pairs: { root: Point; end: Point; ray: boolean; attach: RootAttach }[] = [];
  for (let i = 0; i < U; i++) pairs.push({ root: base[i], end: margin[i], ray: rayRoots.has(`${base[i][0].toFixed(4)},${base[i][1].toFixed(4)}`), attach: 'dorsal' });
  // The join fans out from the peduncle end: roots spread over the end's
  // height (top → bottom) rather than one point, like a caudal base.
  const endTop = base[U - 1] ?? tailEnd, endBottom = base[U + 1] ?? tailEnd;
  for (let j = 0; j < J; j++) {
    const f = (j + 1) / (J + 1);
    pairs.push({ root: lerp2(lerp2(endTop, tailEnd, Math.min(1, f * 2)), endBottom, Math.max(0, f * 2 - 1)), end: margin[U + j], ray: false, attach: 'caudal' });
  }
  for (let i = 0; i < L; i++) pairs.push({ root: base[U + 1 + i], end: margin[U + J + i], ray: rayRoots.has(`${base[U + 1 + i][0].toFixed(4)},${base[U + 1 + i][1].toFixed(4)}`), attach: 'ventral' });
  const n = pairs.length;
  const paths = pairs.map(p => {
    let e = p.end;
    if (!finite(e)) e = p.root;
    // The margin can touch the base where its height is zero: keep a sliver.
    if (dist(p.root, e) < 0.3) e = [e[0], e[1] + (p.attach === 'ventral' ? 0.3 : -0.3)];
    if (p.attach === 'caudal' && dist(p.root, e) < 0.3) e = [e[0] + 0.3, e[1]];
    return resampleN([p.root, e], Math.max(4, Math.ceil(opt.samples * 0.6)));
  });
  pairs.forEach((p, i) => {
    cols.push(column(paths[i], {
      ray: p.ray ? 'soft' : 'none', branch: false, rayCoord: i * 0.5, u: n > 1 ? i / (n - 1) : 0, attach: p.attach,
    }));
  });
  return { fin, columns: cols, fleshy: false, raySpacing: spacing(margin) * 2, pieces: [[0, cols.length]] };
}

function spacing(points: readonly Point[]): number {
  const p = points.filter(finite);
  if (p.length < 2) return 1;
  let s = 0;
  for (let i = 1; i < p.length; i++) s += dist(p[i], p[i - 1]);
  return s / (p.length - 1);
}

export function finLayout(fin: FinSpec, opt: LayoutOptions): FinLayout | null {
  if (!fin.base.length) return null;
  let layout: FinLayout;
  if (fin.kind === 'ribbon') layout = ribbonLayout(fin, opt);
  else if (fin.texture === 'adipose') layout = adiposeLayout(fin, opt);
  else if (fin.texture === 'finlet') layout = finletLayout(fin, opt);
  else if (fin.texture === 'spiny') layout = spinyLayout(fin, opt);
  else if (fin.texture === 'trait') layout = traitTailLayout(fin, opt);
  else layout = softLayout(fin, opt);
  if (fin.kind === 'tail') for (const c of layout.columns) c.attach = 'caudal';
  layout.columns = layout.columns.filter(c => c.path.every(finite));
  if (layout.columns.length < 2) return null;
  atlasCoordinates(layout);
  return layout;
}

/** Atlas coordinates matching paint's reading of the fin (model/paint/fins.ts:
 * rays at the arc fraction of their roots, v along each ray). */
function atlasCoordinates(layout: FinLayout) {
  const cols = layout.columns, fin = layout.fin;
  const rayRoots = fin.rays.filter(r => r.length && finite(r[0])).map(r => r[0]);
  const rayLen = fin.rays.filter(r => r.length && finite(r[0])).map(r => cumulative(clean(r)).at(-1) ?? 0);
  // Column positions along the chain of their roots.
  const roots = cols.map(c => c.path[0]);
  const s = cumulative(roots);
  if (rayRoots.length < 2) {
    // Rayless (adipose) or a single ray: paint uses pseudo-rays spread evenly
    // along the base, as the layout's own u.
    for (const c of cols) { c.uv = c.u; c.vLength = c.memEnd; }
    return;
  }
  const ru = cumulative(rayRoots), total = ru[ru.length - 1] || 1;
  // Anchor every spec ray at the column that starts on its root.
  const anchors: { s: number; u: number; len: number }[] = [];
  let from = 0;
  rayRoots.forEach((r, k) => {
    for (let c = from; c < cols.length; c++) {
      if (dist(roots[c], r) < 1e-6) {
        anchors.push({ s: s[c], u: ru[k] / total, len: rayLen[k] });
        from = c + 1;
        return;
      }
    }
  });
  const spiny = fin.texture === 'spiny';
  if (anchors.length < 2) {
    for (const c of cols) { c.uv = c.u; c.vLength = c.memEnd; }
    return;
  }
  let a = 0;
  cols.forEach((c, i) => {
    const x = s[i];
    while (a < anchors.length - 2 && anchors[a + 1].s <= x) a++;
    const A = anchors[a], B = anchors[a + 1];
    const f = B.s > A.s ? Math.max(0, Math.min(1, (x - A.s) / (B.s - A.s))) : 0;
    c.uv = Math.max(0, Math.min(1, A.u + (B.u - A.u) * f));
    // Spines: v = 1 at the spine tip, so the scalloped web ends below it.
    c.vLength = spiny ? Math.max(c.memEnd, A.len + (B.len - A.len) * f, 1e-6) : Math.max(c.memEnd, 1e-6);
  });
}

