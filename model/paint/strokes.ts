/** The 2D drawing's strokes, back in construction space and sorted by role.
 *
 * `fish_parts` emits its groups in a fixed order — scale texture (bd), fins and
 * head (ink), shade hatching (texture), then pattern hatching, stipple and the
 * marking details (ink) — and `generate` keeps that order through cleanup. So
 * the ink run after the last texture run is exactly the markings group (plus
 * the lateral line and the ocellus, which are recognised by their spec). */
import type { FishSpec, Point, Polyline, StrokeTag } from '../../fishdraw.ts';
import { distanceToPolyline } from './side.ts';

export interface StrokeGroups {
  /** Scale and texture lines (the first texture run). */
  texture: Polyline[];
  /** Outline, fins, head, face (ink before the shading). */
  ink: Polyline[];
  /** Marking strokes: the details group without lateral line and ocellus strokes. */
  markings: Polyline[];
  /** Lateral-line strokes as drawn. */
  lateral: Polyline[];
}

export function strokeGroups(fish: { polylines: Polyline[]; tags: StrokeTag[] }, spec: FishSpec): StrokeGroups {
  const { scale, dx, dy } = spec.toFrame;
  const k = scale || 1;
  const back = (poly: Polyline): Polyline => poly.map(([x, y]) => [(x - dx) / k, (y - dy) / k] as Point);
  // Runs of equal tags, captions dropped.
  const runs: { tag: StrokeTag; lines: Polyline[] }[] = [];
  fish.polylines.forEach((poly, i) => {
    const tag = fish.tags[i];
    if (tag === 'caption') return;
    const last = runs[runs.length - 1];
    if (last && last.tag === tag) last.lines.push(poly);
    else runs.push({ tag, lines: [poly] });
  });
  const out: StrokeGroups = { texture: [], ink: [], markings: [], lateral: [] };
  const textureRuns = runs.map((r, i) => (r.tag === 'texture' ? i : -1)).filter(i => i >= 0);
  if (textureRuns.length) out.texture = runs[textureRuns[0]].lines.map(back);
  const lastTexture = textureRuns.length ? textureRuns[textureRuns.length - 1] : -1;
  runs.forEach((r, i) => {
    if (r.tag !== 'ink') return;
    if (i < lastTexture || textureRuns.length < 2) out.ink.push(...r.lines.map(back));
  });
  if (textureRuns.length >= 2 && lastTexture + 1 < runs.length && runs[lastTexture + 1].tag === 'ink') {
    const lateral = spec.lateralLine;
    const oc = spec.ocellus;
    for (const raw of runs[lastTexture + 1].lines) {
      const poly = back(raw);
      if (lateral && lateral.length > 1 && poly.every(p => distanceToPolyline(p, lateral) < 2.6)) { out.lateral.push(poly); continue; }
      if (oc) {
        const reach = oc.radius * 1.3 * Math.max(1, oc.aspect) + 1;
        if (poly.every(([x, y]) => Math.hypot(x - oc.center[0], y - oc.center[1]) < reach)) continue;
      }
      out.markings.push(poly);
    }
  }
  return out;
}
