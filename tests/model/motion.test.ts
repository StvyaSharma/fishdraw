/** The swimming midline (docs/3d-plan.md §11). */
import { expect, test } from 'bun:test';
import { MIDLINE, midline, motionSpec } from '../../model/motion.ts';
import { motionModes } from '../../model/types.ts';

test('the body bends without stretching, smoothly, and is straight at rest', () => {
  motionModes.forEach((mode, id) => {
    const spec = motionSpec({ 'motion.mode': id, 'motion.speed': 1, 'motion.amplitude': 1 }, { xStart: -100, length: 320 });
    for (let k = 0; k < 8; k++) {
      const p = midline(spec, k / 8 / spec.frequency, 1);
      let length = 0;
      for (let i = 1; i < MIDLINE; i++) {
        length += Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2]);
        expect(Math.abs(p[i * 3 + 2] - p[i * 3 - 1]), mode).toBeLessThan(0.2);
      }
      expect(Math.abs(length / 320 - 1), mode).toBeLessThan(1e-6);
    }
    const still = midline(spec, 1.3, 0);
    for (let i = 0; i < MIDLINE; i++) {
      expect(still[i * 3]).toBeCloseTo(-100 + 320 * i / (MIDLINE - 1), 3);
      expect(Math.abs(still[i * 3 + 1]) + Math.abs(still[i * 3 + 2])).toBe(0);
    }
  });
});
