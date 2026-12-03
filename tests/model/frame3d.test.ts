import { describe, expect, test } from 'bun:test';
import { generate, type FishParams } from '../../fishdraw.ts';
import { fishPresets, parameters_for_preset } from '../../presets.ts';
import { Body3D } from '../../model/frame3d.ts';
import { formGeneSpecs, formGenes } from '../../model/genes.ts';
import { Random } from '../../colour/random.ts';
import type { FormGenes } from '../../model/types.ts';

const presets = ['procedural', 'explorer', ...fishPresets.map(p => p.id)];

/** All-min, all-max and seeded random corners of the form gene space. */
function geneExtremes(): FormGenes[] {
  const specs = [...formGeneSpecs()];
  const pick = (f: (spec: (typeof specs)[number][1], key: string) => number) => Object.fromEntries(specs.map(([k, s]) => [k, f(s, k)]));
  const lo = (s: (typeof specs)[number][1]) => s.kind === 'range' ? s.min : 0;
  const hi = (s: (typeof specs)[number][1]) => s.kind === 'range' ? s.max : s.kind === 'choice' ? s.options.length - 1 : 1;
  const r = new Random(7);
  return [pick(lo), pick(hi), pick(s => r.chance(0.5) ? lo(s) : hi(s)), pick(s => r.chance(0.5) ? lo(s) : hi(s))];
}

function expectRobust(body: Body3D, label: string) {
  let lastX = -Infinity;
  for (let i = 0; i <= 40; i++) {
    const s = i / 40;
    const h = body.halfHeight(s), w = body.halfWidth(s), c = body.center(s);
    if (!(Number.isFinite(h) && Number.isFinite(w) && c.every(Number.isFinite) && h >= 0 && w >= 0 && w <= 3 * h + 1e-6)) {
      throw new Error(`${label}: bad profile at s=${s}: h=${h} w=${w}`);
    }
    if (!(c[0] >= lastX)) throw new Error(`${label}: X not monotone at s=${s}`);
    lastX = c[0];
    for (let j = 0; j < 24; j++) {
      const theta = j / 24 * Math.PI * 2;
      const p = body.point(s, theta);
      const f = body.frame(s, theta);
      const m = body.metric(s, theta);
      const ok = p.every(Number.isFinite) && [f.normal, f.tangent, f.bitangent].every(v => v.every(Number.isFinite) && Math.abs(Math.hypot(...v) - 1) < 1e-6)
        && Number.isFinite(m.ds) && Number.isFinite(m.dtheta) && m.ds >= 0 && m.dtheta >= 0;
      if (!ok) throw new Error(`${label}: non-finite surface at s=${s} θ=${theta}`);
      // Outward: the normal points away from the section centre on the flanks.
      if (s > 0.05 && s < 0.95 && Math.abs(Math.sin(theta)) > 0.5 && f.normal[2] * Math.sin(theta) <= 0) {
        throw new Error(`${label}: inward normal at s=${s} θ=${theta}`);
      }
    }
  }
}

describe('Body3D is finite and robust', () => {
  const extremes = geneExtremes();
  for (const preset of presets) {
    test(`${preset} × all shapes × gene extremes`, () => {
      for (const shape of [0, 1, 2, 3, 4, 5]) {
        const params: FishParams = { ...parameters_for_preset('Robust', preset), body_curve_type: shape };
        const spec = generate('Robust', params).spec;
        for (const [i, form] of [formGenes('Robust', params), ...extremes].entries()) expectRobust(new Body3D(spec, form), `${preset}/shape ${shape}/genes ${i}`);
      }
    }, 60_000);
  }
  test('extreme proportions: long heads, deep and shallow bodies, eel bends, nose heights', () => {
    const cases: Partial<FishParams>[] = [
      { body_length: 520, body_height: 28, head_length: 100, body_curve_type: 4, finlet_type: 5 },
      { body_length: 200, body_height: 170, head_length: 10, body_curve_type: 3 },
      { body_length: 450, body_height: 55, head_length: 95, nose_height: 35, body_curve_type: 5 },
      { body_length: 300, body_height: 150, head_length: 35, nose_height: -50, eye_size: 28 },
    ];
    for (const [i, c] of cases.entries()) for (const seed of ['A', 'B', 'C']) {
      const spec = generate(seed, c).spec;
      for (const form of geneExtremes()) expectRobust(new Body3D(spec, form), `case ${i}/${seed}`);
    }
  }, 60_000);
});

describe('side mapping', () => {
  for (const preset of ['procedural', 'tuna', 'butterflyfish', 'moray', 'gar', 'catfish']) {
    test(`fromSide(toSide(s, θ)) ≈ (s, θ) on both flanks: ${preset}`, () => {
      const spec = generate('Map', parameters_for_preset('Map', preset)).spec;
      for (const form of [formGenes('Map', parameters_for_preset('Map', preset)), ...geneExtremes()]) {
        const body = new Body3D(spec, form);
        for (let s = 0.02; s < 0.99; s += 0.03) for (let t = 0.1; t < Math.PI - 0.05; t += 0.12) {
          for (const theta of [t, Math.PI * 2 - t]) {
            const side = body.toSide(s, theta);
            expect(side.flank).toBe(theta < Math.PI ? 1 : -1);
            const back = body.fromSide(side.x, side.y, side.flank);
            expect(back.inside).toBe(true);
            expect(Math.abs(back.s - s)).toBeLessThan(1e-6);
            expect(Math.abs(back.theta - theta)).toBeLessThan(1e-6);
          }
        }
      }
    });
  }

  test('the 3D silhouette follows the 2D trunk outline behind the gill line', () => {
    for (const preset of presets) {
      const params = parameters_for_preset('Outline', preset);
      const spec = generate('Outline', params).spec;
      const body = new Body3D(spec, formGenes('Outline', params));
      const top = spec.body.top, bottom = spec.body.bottom;
      const H = body.maxHalfHeight;
      for (let i = 9; i < 30; i++) {
        const s = body.sAtX(top[i][0]);
        const dorsal = body.toSide(s, 0), ventral = body.toSide(s, Math.PI);
        // Hollows may be filled; nothing drawn may be lost.
        for (const out of [top[i][1] - dorsal.y, ventral.y - bottom[i][1]]) {
          expect(out).toBeGreaterThan(-0.06 * H);
          expect(out).toBeLessThan(0.15 * H);
        }
      }
    }
  });

  test('attach and midline land on the surface with matching side positions', () => {
    const spec = generate('Attach').spec;
    const body = new Body3D(spec, {});
    const eye = spec.head.eye;
    for (const flank of [1, -1] as const) {
      const a = body.attach(eye.x, eye.y, flank);
      expect(Math.sign(a.point[2])).toBe(flank);
      const side = body.toSide(a.s, a.theta);
      expect(side.x).toBeCloseTo(eye.x, 6);
      expect(side.y).toBeCloseTo(eye.y, 6);
    }
    const x = spec.body.top[15][0];
    const dorsal = body.midline(x, 'dorsal'), ventral = body.midline(x, 'ventral');
    expect(dorsal.point[2]).toBeCloseTo(0, 9);
    expect(ventral.point[2]).toBeCloseTo(0, 9);
    expect(dorsal.normal[1]).toBeGreaterThan(0.5);
    expect(ventral.normal[1]).toBeLessThan(-0.5);
    expect(body.sAtX(-1e6)).toBe(0);
    expect(body.sAtX(1e6)).toBe(1);
  });

  test('form genes change the section as described', () => {
    const spec = generate('Section').spec;
    const narrow = new Body3D(spec, { 'section.compression': 0.2 });
    const wide = new Body3D(spec, { 'section.compression': 1.4 });
    expect(wide.halfWidth(0.5)).toBeGreaterThan(narrow.halfWidth(0.5) * 3);
    expect(narrow.halfHeight(0.5)).toBeCloseTo(wide.halfHeight(0.5), 9);
    // Shoulder 0.3 puts the widest point higher (smaller θ) than 0.65.
    expect(new Body3D(spec, { 'section.shoulder': 0.3 }).shoulderTheta(0.5)).toBeLessThan(new Body3D(spec, { 'section.shoulder': 0.65 }).shoulderTheta(0.5));
    // A flat belly is wider low down than a rounded one.
    const round = new Body3D(spec, { 'section.bellyFlat': 0 }), flat = new Body3D(spec, { 'section.bellyFlat': 1 });
    expect(Math.abs(flat.point(0.5, Math.PI * 0.85)[2])).toBeGreaterThan(Math.abs(round.point(0.5, Math.PI * 0.85)[2]));
  });
});
