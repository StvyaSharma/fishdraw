/** The sensory canals' pores, on the anatomy's own lines: the lateral line, the
 * ring under the eye, the preopercle and the lower jaw. */
import type { Point } from '../../fishdraw.ts';
import type { Body3D } from '../frame3d.ts';
import type { LateralLine } from './lateral.ts';
import type { Placed } from './scales.ts';
import { TAU } from './common.ts';

export interface Pore { s: number; theta: number; r: number }

export function pores(body: Body3D, lateral: LateralLine | null, scales: readonly Placed[], size: number): Pore[] {
  const a = body.anatomy, { eye, gill, mouth } = a;
  const r0 = 0.006 * a.headDepth, out: Pore[] = [], r = r0 * size, gap = 0.066 * a.headDepth;
  const line = (points: number, at: (t: number) => Point) => {
    for (let k = 1, left = gap; k <= points; k++) {
      const [ax, ay] = at((k - 1) / points), [bx, by] = at(k / points), length = Math.hypot(bx - ax, by - ay);
      for (; left <= length; left += gap) {
        for (const flank of [1, -1] as const) {
          const f = body.fromSide(ax + (bx - ax) * left / length, ay + (by - ay) * left / length, flank);
          if (f.inside) out.push({ s: f.s, theta: f.theta, r });
        }
      }
      left -= length;
    }
  };
  line(24, t => { const q = (1.2 * t - 0.25) * Math.PI; return [eye.x + 1.75 * eye.r * Math.cos(q), eye.y + 1.75 * eye.r * Math.sin(q)]; });
  const low = gill.points[gill.points.length - 1][1];
  line(24, t => { const y = eye.y + (low - eye.y) * t; return [a.preopercleAt(y), y]; });
  // Along the middle of the lower jaw.
  const { corner, throat, tip } = mouth;
  line(1, t => [0, 1].map(c => throat[c] + (corner[c] - throat[c]) * 0.35 + t * (tip[c] - throat[c]) * 0.6) as unknown as Point);
  if (scales.length) {
    for (const p of scales) if (p.pored) out.push({ s: p.s, theta: p.theta, r: 0.5 * r0 });
  } else if (lateral) {
    for (let s = lateral.s0; s < lateral.s1; s += 2 * gap / body.length) {
      for (const theta of [lateral.theta(s), TAU - lateral.theta(s)]) out.push({ s, theta, r: r0 });
    }
  }
  return out;
}
