/** The engraved line work as a side-space raster for the 'ink' map: scale
 * texture, head and face lines and markings, read onto the body through the
 * side mapping. Shade hatching is left out (the viewer hatches by light), and
 * so are strokes of the paired fins, which lie over the flank in 2D but are
 * their own geometry in 3D. */
import type { FishSpec } from '../../fishdraw.ts';
import { polygonTest } from '../../colour/anatomy.ts';
import { SideRaster, boxOf, distanceToPolyline } from './side.ts';
import { bodyBox } from './markings.ts';
import type { StrokeGroups } from './strokes.ts';

export function inkRaster(spec: FishSpec, strokes: StrokeGroups, cell: number): SideRaster {
  const raster = new SideRaster(bodyBox(spec), cell, 4);
  const paired = spec.fins.filter(f => (f.kind === 'pectoral' || f.kind === 'pelvic') && f.outline.length > 2).map(f => {
    const b = boxOf([f.outline]);
    return { test: polygonTest(f.outline), outline: [...f.outline, f.outline[0]], x0: b.x0 - 2, y0: b.y0 - 2, x1: b.x1 + 2, y1: b.y1 + 2 };
  });
  // Inside, or on the outline (margins and webs lie exactly on it).
  const onPairedFin = (poly: [number, number][]) => paired.some(f => {
    let hits = 0;
    for (const p of poly) {
      if (p[0] < f.x0 || p[0] > f.x1 || p[1] < f.y0 || p[1] > f.y1) continue;
      if (f.test(p[0], p[1]) || distanceToPolyline(p, f.outline) < 1.2) hits++;
    }
    return hits >= poly.length * 0.4;
  });
  for (const poly of strokes.texture) if (!onPairedFin(poly)) raster.stroke(poly, 0.32, 0.65, 0.6);
  for (const poly of strokes.ink) if (!onPairedFin(poly)) raster.stroke(poly, 0.42, 1, 0.6);
  for (const poly of strokes.markings) raster.stroke(poly, 0.38, 0.9, 0.6);
  for (const poly of strokes.lateral) raster.stroke(poly, 0.32, 0.8, 0.6);
  return raster;
}
