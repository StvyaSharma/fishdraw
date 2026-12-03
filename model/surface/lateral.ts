/** The lateral line (lateral_line_type 1 complete, 2 high-arched incomplete):
 * the 2D centreline (`spec.lateralLine`) lifted onto the flank as θ(s). The
 * rows of scales are counted from it and its own scales carry the pores. */
import type { Body3D } from '../frame3d.ts';
import { clamp, mix } from './common.ts';

export interface LateralLine { s0: number; s1: number; on(s: number): boolean; theta(s: number): number }

export function lateralLine(body: Body3D): LateralLine | null {
  const pts: { s: number; theta: number }[] = [];
  for (const [x, y] of body.spec.lateralLine ?? []) {
    const f = body.fromSide(x, y, 1);
    if (!pts.length || f.s > pts[pts.length - 1].s + 1e-6) pts.push(f);
  }
  if (pts.length < 2) return null;
  const s0 = pts[0].s, s1 = pts[pts.length - 1].s;
  return {
    s0, s1,
    on: s => s >= s0 && s <= s1,
    theta(s) {
      let i = 0;
      while (i < pts.length - 2 && pts[i + 1].s < s) i++;
      const a = pts[i], b = pts[i + 1];
      return mix(a.theta, b.theta, clamp((s - a.s) / (b.s - a.s), 0, 1));
    },
  };
}
