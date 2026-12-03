/** Fins (docs/3d-plan.md §7): every `ctx.spec.fins` entry as a thick membrane
 * shell plus raised rays (soft fins: thin segmented rays branching in their
 * outer third) or spines (spiny fins: stiff tapered spines running past the
 * scalloped web).
 *
 * - Median fins (dorsal, dorsal2, anal, tail, adipose, finlets, ribbon) lie in
 *   Z = 0 with their roots snapped onto `Body3D.midline` (tail: across the
 *   peduncle), buried a little below the surface with a fillet.
 * - Paired fins (`side: 'both'`) are built on the +Z flank, as drawn in side
 *   view and leaning out from their root by `fins.pectoralSplay` /
 *   `fins.pelvicSplay`, and mirrored with `mirrorZ` (`mirrored: true`).
 * - UVs: the fin's atlas rect in paint's convention (model/paint/fins.ts):
 *   local u = arc fraction of the spec rays' roots (interpolated between rays,
 *   clamped outside the first/last), v = arc length along the ray ÷ the spec
 *   ray's length (1 at the ray tip; spiny webs end below 1, spines reach it).
 *   Rays carry the membrane UV under them; the buried root has v = 0.
 * - Per-fin layout for paint in `ctx.shared.extra['fins.layout']` (see
 *   `FinPaintLayout`).
 *
 * Parts: `fin.<kind>` (membrane) and `fin.<kind>.rays`, plus `.far` copies for
 * paired fins; a kind that occurs twice gets `.<attach>` (finlet trains). */
import type { FinSpec } from '../fishdraw.ts';
import { MATERIAL, type BuildContext, type FinAtlasEntry, type MeshData, type Vec3 } from './types.ts';
import { merge, mirrorZ, v3 } from './mesh.ts';
import { clamp, mix, smoothstep } from './surface/common.ts';
import { finLayout } from './fins/layout.ts';
import { FinShape, type FinScale } from './fins/place.ts';
import { shell, taperedTube, type UV } from './fins/geometry.ts';

/** `ctx.shared.extra['fins.layout']`: one entry per built fin. */
export interface FinPaintLayout {
  /** Index into `spec.fins` / `ctx.finAtlas`. */
  index: number;
  kind: FinSpec['kind'];
  texture: FinSpec['texture'];
  /** Part names built for this fin. */
  parts: string[];
  /** Rays in local fin coordinates (atlas u as above). `spine` rays run past
   * the membrane edge to v = 1; `branch` rays split in two from v ≈ 0.62. */
  rays: { u: number; kind: 'soft' | 'spine'; branch: boolean; /** World length of v = 0 → 1 along this ray. */ length: number }[];
  /** The membrane's free edge in local fin coordinates, by increasing u: `v`
   * is where the membrane ends (1 for soft fins; below 1 between spines). */
  edge: { u: number; v: number }[];
  /** Mean arc length of the columns' membrane (world units ≈ construction units). */
  length: number;
  /** Length of a soft ray's segment (joint spacing), world units. */
  joint: number;
}

export const FIN_LAYOUT_KEY = 'fins.layout';

const BRANCH_AT = 0.62;
/** Thickness of a split ray's halves ÷ the whole ray's: it thins into the split, with no step. */
const DAUGHTER = 0.72;

export function buildFins(ctx: BuildContext): void {
  const { body, detail, form } = ctx;
  const H = body.maxHalfHeight;
  const thick = clamp(form['fins.thickness'] ?? 1, 0.2, 2);
  const scale: FinScale = {
    membrane: Math.max(0.03, 0.0038 * H) * thick,
    ray: Math.max(0.06, 0.008 * H) * thick,
    spine: Math.max(0.15, 0.022 * H) * thick,
  };
  const full = ctx.options.detail === 'full';
  const opt = {
    between: full ? 3 : 2, samples: Math.max(8, detail.finRaySamples) };
  const curlRandom = ctx.random('fins:curl');
  const names = nameFins(ctx.finAtlas.map(e => e.fin));
  const layouts: FinPaintLayout[] = [];

  ctx.finAtlas.forEach((entry, k) => {
    // One draw per fin, built or not, so later fins keep their sign.
    const curlSign = curlRandom.next() < 0.5 ? -1 : 1;
    const layout = finLayout(entry.fin, opt);
    if (!layout) return;
    const shape = new FinShape(layout, body, form, scale, curlSign);
    const name = names[k];
    // A paired fin stands free of the body and goes with its root.
    const axial = shape.paired ? () => body.axial(shape.root[0]) : (p: Vec3) => body.axial(p[0]);
    if (entry.fin.kind === 'pectoral') ctx.shared.pectoralRoot = shape.root;
    const membrane = buildMembrane(shape, entry, detail.finRaySamples, axial);
    const rays = buildRays(shape, entry, detail, axial);
    const parts: string[] = [];
    const add = (suffix: string, mesh: MeshData | null) => {
      if (!mesh || !mesh.indices.length) return;
      const role = entry.fin.kind === 'pectoral' ? { role: 'pectoral' as const } : {};
      ctx.addPart({ name: name + suffix, group: 'fin', mesh, material: MATERIAL.fin, ...role });
      parts.push(name + suffix);
      if (entry.fin.side === 'both') {
        ctx.addPart({ name: name + suffix + '.far', group: 'fin', mesh: mirrorZ(mesh), material: MATERIAL.fin, mirrored: true, ...role });
        parts.push(name + suffix + '.far');
      }
    };
    add('', membrane);
    add('.rays', rays.mesh);
    const cols = layout.columns;
    const edge = cols.map(col => ({ u: clamp(col.uv ?? col.u, 0, 1), v: clamp(col.memEnd / (col.vLength ?? col.memEnd), 0, 1) }))
      .sort((a, b) => a.u - b.u);
    const length = cols.reduce((sum, col) => sum + col.memEnd, 0) / Math.max(1, cols.length);
    const joint = Math.max(1.2, 0.035 * Math.max(...cols.map(c => c.memEnd)));
    layouts.push({ index: entry.index, kind: entry.fin.kind, texture: entry.fin.texture, parts, rays: rays.layout, edge, length, joint });
  });
  ctx.shared.extra[FIN_LAYOUT_KEY] = layouts;
}

function nameFins(fins: readonly FinSpec[]): string[] {
  const count = new Map<string, number>();
  for (const f of fins) count.set(f.kind, (count.get(f.kind) ?? 0) + 1);
  const used = new Set<string>();
  return fins.map(f => {
    let name = `fin.${f.kind}`;
    if ((count.get(f.kind) ?? 0) > 1) name += `.${f.attach}`;
    let unique = name, i = 2;
    while (used.has(unique)) unique = `${name}.${i++}`;
    used.add(unique);
    return unique;
  });
}

const atlasUV = (e: FinAtlasEntry, u: number, v: number): UV => {
  const r = e.rect;
  return [r.u0 + clamp(u, 0, 1) * (r.u1 - r.u0), r.v0 + clamp(v, 0, 1) * (r.v1 - r.v0)];
};

/** Row parameters t (fraction of the membrane length; −1 = the buried root). */
function rowParams(samples: number): number[] {
  const n = Math.max(4, samples);
  const out = [-1, 0, 0.025, 0.06];
  for (let i = 1; i <= n - 3; i++) out.push(0.06 + 0.94 * (i / (n - 3)) ** 1.08);
  return out;
}

function buildMembrane(shape: FinShape, entry: FinAtlasEntry, samples: number, axial: (p: Vec3) => number): MeshData | null {
  const layout = shape.layout;
  const small = layout.fin.texture === 'finlet' || layout.fleshy;
  const ts = rowParams(small ? Math.ceil(samples / 2) + 2 : samples);
  const meshes: MeshData[] = [];
  for (const [c0, c1] of layout.pieces) {
    const cols = c1 - c0;
    if (cols < 2) continue;
    const points: Vec3[] = [], half: number[] = [], uv: UV[] = [];
    for (const t of ts) for (let c = c0; c < c1; c++) {
      const d = t < 0 ? -shape.depth(c) : t * shape.memEnd(c);
      points.push(shape.point(c, d));
      half.push(Math.max(1e-3, shape.thickness(c, d)));
      const col = layout.columns[c];
      uv.push(atlasUV(entry, col.uv ?? col.u, Math.max(0, d) / (col.vLength ?? shape.memEnd(c))));
    }
    meshes.push(shell({ rows: ts.length, cols, points, half, uv, front: shape.planeNormal }, axial));
  }
  return meshes.length ? merge(meshes) : null;
}

function buildRays(shape: FinShape, entry: FinAtlasEntry, detail: BuildContext['detail'], axial: (p: Vec3) => number): { mesh: MeshData | null; layout: FinPaintLayout['rays'] } {
  const layout = shape.layout;
  const cols = layout.columns;
  const meshes: MeshData[] = [];
  const rays: FinPaintLayout['rays'] = [];
  const K = Math.max(6, detail.finRaySamples);
  const segRay = Math.max(4, Math.round(detail.tubeSegments * 0.6));
  const segSpine = Math.max(5, detail.tubeSegments);
  const m = shape.scale.membrane;
  const small = layout.fin.texture === 'finlet';
  const uOf = (c: number) => cols[c].uv ?? cols[c].u;
  // Ray UVs: the membrane's atlas u under the ray; v = arc length / vLength.
  const vOf = (c: number, t: number) => Math.max(0, t) * shape.memEnd(c) / (cols[c].vLength ?? shape.memEnd(c));
  const uvAt = (u: number, v: number) => atlasUV(entry, u, v);

  // Rays bunch at a narrow base: none is thicker than its share of the room.
  const rayCols = cols.map((_, c) => c).filter(c => cols[c].ray !== 'none');
  const room = (c: number, t: number) => {
    const k = rayCols.indexOf(c), at = shape.point(c, t * shape.memEnd(c));
    return 0.5 * Math.min(...[rayCols[k - 1], rayCols[k + 1]].filter(o => o !== undefined)
      .map(o => v3.len(v3.sub(shape.point(o, t * shape.memEnd(o)), at))));
  };
  cols.forEach((col, c) => {
    if (col.ray === 'none') return;
    const mem = shape.memEnd(c);
    if (col.ray === 'spine') {
      const total = col.cum[col.cum.length - 1];
      if (total < 0.5) return;
      const tEnd = total / mem;
      const r0 = clamp(Math.min(shape.scale.spine, 0.05 * total), m * 2.2, Infinity);
      const path: Vec3[] = [], radius: number[] = [], uv: UV[] = [];
      const t0 = -0.4 * shape.depth(c) / mem;
      for (let i = 0; i < K; i++) {
        const t = t0 + (tEnd - t0) * i / (K - 1);
        path.push(shape.point(c, t * mem));
        const f = clamp(t / tEnd, 0, 1);
        radius.push(i === K - 1 ? 0 : Math.min(r0 * (1 - f) ** 0.8, room(c, t)));
        uv.push(uvAt(uOf(c), vOf(c, t)));
      }
      const tube = taperedTube(path, radius, uv, segSpine, axial, shape.planeNormal);
      if (tube) meshes.push(tube);
      rays.push({ u: uOf(c), kind: 'spine', branch: false, length: cols[c].vLength ?? mem });
      return;
    }
    if (mem < 0.4) return;
    const r0 = Math.max(m * 1.7, small ? shape.scale.ray * 0.8 : shape.scale.ray);
    const rad = (t: number) => {
      const base = Math.max(m * 2.4 * (1 - 0.3 * clamp(t, 0, 1)), r0 * (1 - 0.62 * clamp(t, 0, 1)));
      return Math.min(base, room(c, Math.min(t, BRANCH_AT)));
    };
    const branch = col.branch && mem > 6;
    const tStop = branch ? BRANCH_AT : 1;
    const t0 = -0.4 * shape.depth(c) / mem;
    const path: Vec3[] = [], radius: number[] = [], uv: UV[] = [];
    const n = branch ? Math.max(4, Math.round(K * 0.7)) : K;
    for (let i = 0; i < n; i++) {
      const t = t0 + (tStop - t0) * i / (n - 1);
      path.push(shape.point(c, t * mem));
      radius.push(rad(t) * (branch ? mix(1, DAUGHTER, smoothstep(0.5 * BRANCH_AT, BRANCH_AT, t)) : 1));
      uv.push(uvAt(uOf(c), vOf(c, t)));
    }
    if (branch) {
      // The daughters start inside the parent.
      const tube = taperedTube(path, radius, uv, segRay, axial, shape.planeNormal);
      if (tube) meshes.push(tube);
      const nb = Math.max(3, Math.round(K * 0.45));
      const gmax = cols[c - 1]?.ray === 'none' && cols[c + 1]?.ray === 'none' ? 0.55 : 0.25;
      for (const side of [-1, 1]) {
        const p2: Vec3[] = [], r2: number[] = [], u2: UV[] = [];
        for (let i = 0; i < nb; i++) {
          const t = BRANCH_AT - 0.03 + (1 - BRANCH_AT + 0.03) * i / (nb - 1);
          const g = 0.03 + gmax * clamp((t - BRANCH_AT) / (1 - BRANCH_AT), 0, 1) ** 1.2;
          p2.push(shape.pointAtT(clamp(c + side * g, 0, cols.length - 1), t));
          r2.push(rad(t) * DAUGHTER);
          const cu = uOf(clamp(c + side, 0, cols.length - 1));
          u2.push(uvAt(uOf(c) + (cu - uOf(c)) * g, vOf(c, t)));
        }
        const d = taperedTube(p2, r2, u2, segRay, axial, shape.planeNormal);
        if (d) meshes.push(d);
      }
    } else {
      const tube = taperedTube(path, radius, uv, segRay, axial, shape.planeNormal);
      if (tube) meshes.push(tube);
    }
    rays.push({ u: uOf(c), kind: 'soft', branch, length: cols[c].vLength ?? mem });
  });
  return { mesh: meshes.length ? merge(meshes) : null, layout: rays };
}
