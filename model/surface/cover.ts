/** How far the skin is scaled, 0 bare … 1 full size, as one smooth function of
 * the anatomy (docs/3d-plan.md §17): it falls toward the gill cover's edge and
 * on to nothing over the head, to the orbit, to every fin's root, to the belly
 * and to nothing at the tail fin. Scale size, height and the end of the scales
 * are all read from it. */
import type { Body3D } from '../frame3d.ts';
import type { Scale } from './types.ts';
import { distanceToPolyline } from '../paint/side.ts';
import { TAU, clamp, smoothstep } from './common.ts';

const NS = 192, NT = 64;

export class Cover {
  private readonly value = new Float32Array(NS * NT);

  constructor(body: Body3D, scale: Scale | undefined) {
    const { anatomy: a } = body, depth = a.headDepth, onHead = scale?.head ?? 0;
    const fins = body.spec.fins.filter(f => f.base.length > 1).map(f => {
      const p = f.base[0], q = f.base[f.base.length - 1], caudal = f.attach === 'caudal', length = 0.6 * Math.hypot(q[0] - p[0], q[1] - p[1]);
      return { base: f.base, reach: caudal ? length : Math.min(0.25 * depth, length), least: caudal ? 0 : 0.45 };
    });
    for (let i = 0; i < NS; i++) {
      const s = i / (NS - 1);
      for (let j = 0; j < NT; j++) {
        const theta = Math.PI * j / (NT - 1), { x, y } = body.toSide(s, theta);
        const behind = a.behindGill(x, y);
        let c = smoothstep(-(onHead + 0.02) * a.headLength, 0.55 * depth, behind);
        c *= smoothstep(0.15 * a.eye.r, 1.6 * a.eye.r, a.fromOrbit(x, y));
        c *= 1 - 0.35 * smoothstep(0.6, 1, (1 - Math.cos(theta)) / 2);
        // The last scales stop short of the tail fin, whatever its base is like.
        c *= 1 - smoothstep(0.9, 0.98, s);
        for (const f of fins) if (c > 0) c *= f.least + (1 - f.least) * smoothstep(0, f.reach, distanceToPolyline([x, y], f.base));
        this.value[i * NT + j] = c;
      }
    }
  }

  at(s: number, theta: number): number {
    const f = this.value, a = clamp(s, 0, 1) * (NS - 1), b = (theta > Math.PI ? TAU - theta : theta) / Math.PI * (NT - 1);
    const i = Math.min(NS - 2, a | 0), j = Math.min(NT - 2, b | 0), u = a - i, v = b - j, k = i * NT + j;
    return (f[k] * (1 - v) + f[k + 1] * v) * (1 - u) + (f[k + NT] * (1 - v) + f[k + NT + 1] * v) * u;
  }
}

/** Size and spacing of the scales where the cover is c. */
export const scaleSize = (c: number) => 0.4 + 0.6 * c;
/** How strongly they stand out of the skin: nothing at all where the cover ends. */
export const scaleStrength = (c: number) => smoothstep(0, 0.4, c);
