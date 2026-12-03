/** The relations of docs/3d-plan.md §17, over many random fish. */
import { expect, test } from 'bun:test';
import { generate } from '../../fishdraw.ts';
import { fishPresets, parameters_for_preset } from '../../presets.ts';
import { Body3D, form_for_preset } from '../../model/index.ts';

const presets = ['procedural', 'explorer', ...fishPresets.map(p => p.id)];

test('300 fish: pectoral behind the gill, orbit inside the head, mouth as drawn', () => {
  for (let i = 0; i < 300; i++) {
    const preset = presets[i % presets.length], seed = `Anatomy ${i}`, label = `${preset}/${seed}`;
    const { spec } = generate(seed, parameters_for_preset(seed, preset));
    const body = new Body3D(spec, form_for_preset(seed, preset)), a = body.anatomy;
    const drawn = spec.fins.find(f => f.kind === 'pectoral'), fin = body.spec.fins.find(f => f.kind === 'pectoral');
    if (drawn && fin) {
      for (const p of fin.base) expect(a.behindGill(...p), label).toBeGreaterThan(0);
      // Moved rigidly.
      const dx = fin.base[0][0] - drawn.base[0][0];
      expect(dx).toBeGreaterThanOrEqual(0);
      fin.margin.forEach((p, k) => { expect(p[0] - drawn.margin[k][0]).toBeCloseTo(dx, 9); expect(p[1]).toBe(drawn.margin[k][1]); });
    }
    for (let k = 0; k < 32; k++) {
      const x = a.eye.x + 1.15 * a.eye.r * Math.cos(k / 16 * Math.PI), y = a.eye.y + 1.15 * a.eye.r * Math.sin(k / 16 * Math.PI);
      expect(body.fromSide(x, y).inside, label).toBe(true);
      expect(a.behindGill(x, y), label).toBeLessThan(0);
    }
    expect(a.eye.r).toBeLessThanOrEqual(0.55 * body.halfHeight(body.sAtX(a.eye.x)));
    expect(a.eye.r).toBeGreaterThan(0.5);
    const { tip, corner, throat } = a.mouth;
    expect([tip, throat]).toEqual([spec.head.mouthTip, spec.head.jawHinge]);
    expect(body.fromSide(...corner).inside, label).toBe(true);
    expect(a.fromOrbit(...corner), label).toBeGreaterThan(0);
    expect(a.behindGill(...corner), label).toBeLessThan(0);
  }
}, 120_000);
