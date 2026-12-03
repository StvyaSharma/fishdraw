/** Where the scales lie: a fixed number of rows along the flank, counted up and
 * down from the lateral line, and of columns from the gill cover's edge to the
 * tail (and forward to the snout), alternate columns half a row out. Both are
 * spread so that the distance between neighbours is everywhere in proportion to
 * `scaleSize`. A scale is as large as that distance, so spacing and size are one
 * thing: scales that shrink crowd, and overlap (or fit) as they do elsewhere. */
import type { Body3D } from '../frame3d.ts';
import type { BodyGrid } from './grid.ts';
import { scaleSize, type Cover } from './cover.ts';
import type { LateralLine } from './lateral.ts';
import type { Scale } from './types.ts';
import { TAU, clamp, mix } from './common.ts';

/** Samples along the body and from back to belly. */
const NS = 256, NT = 64;

export interface Placed {
  s: number; theta: number;
  cover: number;
  /** One column and one row on from here, as (s, θ). */
  column: [number, number];
  row: [number, number];
  /** On the lateral line. */
  pored: boolean;
}

interface Line { theta: Float64Array; q: Float64Array }

/** Scales of both flanks, hindmost first: each lies over those drawn before it.
 * `width` is the row width where the body is thickest. */
export function placeScales(body: Body3D, grid: BodyGrid, cover: Cover, scale: Scale, width: number, lateral: LateralLine | null): Placed[] {
  const flank = Math.max(4, Math.round(grid.maxGirth / 2 / width));
  const halves = 2 * flank, above = 2 * Math.round(flank * (lateral ? lateral.theta(0.5) : Math.PI / 2) / Math.PI);
  const pitch = (s: number) => scale.pitch * Math.max(0.3 * grid.maxGirth, grid.girth[grid.colAt(s)]) / 2 / flank;
  const gillAt = (theta: number) => grid.gillS[clamp(Math.round(theta / TAU * grid.H), 0, grid.H / 2 - 1)];

  // Lines half a row apart, over s.
  const lines: Line[] = Array.from({ length: halves + 1 }, () => ({ theta: new Float64Array(NS), q: new Float64Array(NS) }));
  for (let i = 0; i < NS; i++) {
    const s = i / (NS - 1), mid = lateral ? lateral.theta(s) : Math.PI / 2;
    for (const [from, count, to, dir] of [[above, above, 0, -1], [above, halves - above, Math.PI, 1]] as const) {
      const acc = new Float64Array(NT + 1);
      for (let k = 0; k < NT; k++) acc[k + 1] = acc[k] + 1 / scaleSize(cover.at(s, mid + (to - mid) * (k + 0.5) / NT));
      for (let h = 0, k = 0; h <= count; h++) {
        const target = acc[NT] * h / count;
        while (k < NT - 1 && acc[k + 1] < target) k++;
        lines[from + dir * h].theta[i] = mid + (to - mid) * (k + (target - acc[k]) / (acc[k + 1] - acc[k])) / NT;
      }
    }
  }
  // Columns along each line, 0 at the gill cover's edge.
  for (const { theta, q } of lines) {
    for (let i = 1; i < NS; i++) {
      const s = (i - 0.5) / (NS - 1), t = (theta[i] + theta[i - 1]) / 2;
      q[i] = q[i - 1] + grid.metric(s, t / TAU)[0] / (NS - 1) / pitch(s) / scaleSize(cover.at(s, t));
    }
    let g = 1;
    while (g < NS - 2 && g / (NS - 1) < gillAt(theta[g])) g++;
    const zero = mix(q[g - 1], q[g], clamp((gillAt(theta[g]) * (NS - 1) - g + 1), 0, 1));
    for (let i = 0; i < NS; i++) q[i] -= zero;
  }
  const mean = (i: number) => Math.round(lines.reduce((sum, l) => sum + l.q[i], 0) / lines.length);
  const first = mean(0), last = mean(NS - 1), columns = last - first;
  // Every line holds the same columns; they bend smoothly round what they crowd toward.
  const at = lines.map(({ q }) => {
    const out = new Float64Array(columns + 1), behind = last / q[NS - 1], ahead = first / Math.min(-1e-6, q[0]);
    for (let c = 0, i = 1; c <= columns; c++) {
      const column = c + first, target = column / (column < 0 ? ahead : behind);
      while (i < NS - 1 && q[i] < target) i++;
      out[c] = (i - 1 + clamp((target - q[i - 1]) / Math.max(1e-9, q[i] - q[i - 1]), 0, 1)) / (NS - 1);
    }
    return out;
  });
  const point = (h: number, c: number): [number, number] => {
    const s = at[h][c], f = s * (NS - 1), i = Math.min(NS - 2, f | 0);
    return [s, mix(lines[h].theta[i], lines[h].theta[i + 1], f - i)];
  };
  const step = (a: [number, number], b: [number, number], k: number): [number, number] => [(b[0] - a[0]) * k, (b[1] - a[1]) * k];

  const out: Placed[] = [];
  for (let c = columns - 1; c > 0; c--) for (let h = c & 1; h <= halves; h += 2) {
    const [s, theta] = point(h, c), on = cover.at(s, theta);
    if (on < 0.01) continue;
    const column = step(point(h, c - 1), point(h, c + 1), 0.5);
    const h0 = Math.max(0, h - 1), h1 = Math.min(halves, h + 1), row = step(point(h0, c), point(h1, c), 2 / (h1 - h0));
    const pored = h === above && lateral !== null && lateral.on(s);
    out.push({ s, theta, cover: on, column, row, pored }, { s, theta: TAU - theta, cover: on, column: [column[0], -column[1]], row: [-row[0], row[1]], pored });
  }
  return out;
}
