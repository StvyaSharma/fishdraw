import { describe, expect, test } from 'bun:test';
import { generate, type FishSpec, type Point } from '../../fishdraw.ts';
import { parameters_for_preset } from '../../presets.ts';
import cases from './2d-output.json';

describe('2D output is unchanged by spec capture', () => {
  for (const c of cases) {
    const label = `${c.seed} / ${c.preset} / ${JSON.stringify(c.variant)}`;
    test(label, () => {
      const params = { ...parameters_for_preset(c.seed, c.preset), ...c.variant };
      if (c.sha256 === 'error') { expect(() => generate(c.seed, params)).toThrow(); return; }
      const g = generate(c.seed, params);
      expect(new Bun.CryptoHasher('sha256').update(JSON.stringify([g.polylines, g.tags, g.anatomy])).digest('hex')).toBe(c.sha256);
    });
  }
});

const finite = (p: Point) => p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
function expectFiniteSpec(spec: FishSpec) {
  expect(spec.body.top.length).toBe(32);
  expect(spec.body.bottom.length).toBe(32);
  const lines = [spec.body.top, spec.body.bottom, spec.head.top, spec.head.bottom, spec.head.gill, spec.head.upperLip, spec.head.lowerLip,
    ...spec.head.barbels.map(b => b.centerline), ...spec.fins.flatMap(f => [f.base, f.margin, f.outline, ...f.rays, ...(f.webs ?? [])])];
  for (const line of lines) for (const p of line) expect(finite(p)).toBe(true);
  expect([spec.head.eye.x, spec.head.eye.y, spec.head.eye.r, spec.toFrame.scale, spec.toFrame.dx, spec.toFrame.dy].every(Number.isFinite)).toBe(true);
}
const kinds = (spec: FishSpec) => spec.fins.map(f => f.kind);

test('the spec is deterministic and independent of earlier calls', () => {
  const first = generate('Spec fish').spec;
  generate('Other fish', { finlet_type: 5 });
  expect(generate('Spec fish').spec).toEqual(first);
  expectFiniteSpec(first);
});

test('head spec: curves start at the snout, final eye, teeth and toFrame', () => {
  const g = generate('Head fish', { has_teeth: 1, eye_size: 28 });
  const h = g.spec.head;
  expect(h.top[0]).toEqual(h.bottom[0]);
  expect(h.top.length).toBe(20);
  expect(h.gill[0]).toEqual(h.top[h.top.length - 1]);
  expect(h.gill[h.gill.length - 1]).toEqual(h.bottom[h.bottom.length - 1]);
  expect(h.teeth.upper).not.toBeNull();
  // The eye is recorded after fish_head's size adjustment, matching the anatomy.
  const { scale, dx, dy } = g.spec.toFrame;
  expect(h.eye.x * scale + dx).toBeCloseTo(g.anatomy.eye.x, 6);
  expect(h.eye.y * scale + dy).toBeCloseTo(g.anatomy.eye.y, 6);
  expect(h.eye.r * scale).toBeCloseTo(g.anatomy.eye.r, 6);
  expect(generate('Head fish', { has_teeth: 0 }).spec.head.teeth.upper).toBeNull();
});

test('barbel centrelines follow the barbel options', () => {
  const kindsOf = (o: object) => generate('Barbel fish', { has_moustache: 0, has_beard: 0, ...o }).spec.head.barbels.map(b => b.kind);
  expect(kindsOf({})).toEqual([]);
  expect(kindsOf({ has_moustache: 1, moustache_length: 20 })).toEqual(['moustache']);
  expect(kindsOf({ has_beard: 1, barbel_type: 0, beard_length: 20 })).toEqual(['chin', 'chin', 'chin']);
  expect(kindsOf({ has_beard: 1, barbel_type: 1, beard_length: 20 })).toEqual(['snout', 'snout', 'snout', 'snout']);
  const moustache = generate('Barbel fish', { has_moustache: 1, moustache_length: 20 }).spec.head;
  expect(moustache.barbels[0].centerline[0]).toEqual(moustache.jawHinge);
  expect(moustache.barbels[0].centerline.length).toBe(21);
});

test('fins respect the visibility flags and arrangements', () => {
  const base = { has_dorsal: 1, has_pectoral: 1, has_pelvic: 1, has_anal: 1, tail_type: 0 };
  expect(kinds(generate('Fin fish', { ...base, finlet_type: 0 }).spec)).toEqual(['dorsal', 'pectoral', 'pelvic', 'anal', 'tail']);
  expect(kinds(generate('Fin fish', { ...base, finlet_type: 0, has_pectoral: 0, has_pelvic: 0 }).spec)).toEqual(['dorsal', 'anal', 'tail']);
  expect(kinds(generate('Fin fish', { ...base, finlet_type: 0, has_dorsal: 0, has_anal: 0 }).spec)).toEqual(['pectoral', 'pelvic', 'tail']);
  expect(kinds(generate('Fin fish', { ...base, finlet_type: 5 }).spec)).toEqual(['pectoral', 'pelvic', 'ribbon']);
  expect(kinds(generate('Fin fish', { ...base, finlet_type: 2 }).spec)).toContain('adipose');
  expect(kinds(generate('Fin fish', { ...base, finlet_type: 3, dorsal_end: 20 }).spec)).toContain('dorsal2');
  const tuna = generate('Fin fish', parameters_for_preset('Fin fish', 'tuna')).spec;
  expect(kinds(tuna)).toEqual(['dorsal', 'pectoral', 'pelvic', 'anal', 'tail', 'dorsal2', 'finlet', 'finlet']);
  expect(tuna.fins.filter(f => f.kind === 'finlet').map(f => f.attach)).toEqual(['dorsal', 'ventral']);
  const paired = generate('Fin fish', base).spec.fins.filter(f => f.side === 'both').map(f => f.kind);
  expect(paired).toEqual(['pectoral', 'pelvic']);
});

test('fin rays are full and untrimmed: they start on the base and spiny tips are the margin', () => {
  for (const texture of [0, 1]) {
    const spec = generate('Ray fish', { dorsal_texture_type: texture, wing_texture_type: texture, pelvic_texture_type: texture, anal_texture_type: texture, tail_type: 0, finlet_type: 0 }).spec;
    expectFiniteSpec(spec);
    for (const fin of spec.fins.filter(f => f.kind !== 'tail')) {
      expect(fin.texture).toBe(texture ? 'spiny' : 'soft');
      expect(fin.rays.length).toBe(fin.base.length);
      fin.rays.forEach((ray, i) => expect(ray[0]).toEqual(fin.base[i]));
      if (texture) {
        expect(fin.webs!.length).toBe(fin.base.length - 1);
        fin.rays.forEach((ray, i) => expect(ray[ray.length - 1]).toEqual(fin.margin[i]));
      } else {
        expect(fin.margin[0]).toEqual(fin.rays[0][fin.rays[0].length - 1]);
        expect(fin.margin.at(-1)).toEqual(fin.rays.at(-1)!.at(-1));
        // Full rays reach the tip: at least as long as the drawn (randomly trimmed) strokes.
        expect(Math.max(...fin.rays.map(r => r.length))).toBeGreaterThan(2);
      }
    }
  }
});

test('trait tails and the ribbon expose roots, rays and margins', () => {
  for (const tail_type of [6, 7, 8]) {
    const fin = generate('Tail fish', { tail_type, finlet_type: 0 }).spec.fins.find(f => f.kind === 'tail')!;
    expect(fin.texture).toBe('trait');
    expect(fin.rays.length).toBeGreaterThanOrEqual(19);
    expect(fin.base.length).toBe(fin.rays.length + 2);
    fin.rays.forEach((ray, i) => { expect(ray[0]).toEqual(fin.base[i + 1]); expect(ray.length).toBe(22); });
    expect(fin.margin.length).toBe(fin.rays.length + 2);
  }
  const ribbon = generate('Tail fish', { finlet_type: 5, has_dorsal: 1, has_anal: 1 }).spec.fins.find(f => f.kind === 'ribbon')!;
  expect(ribbon.rays.length).toBeGreaterThan(70);
  expect(ribbon.attach).toBe('caudal');
});

test('ocellus and lateral line are recorded when drawn', () => {
  const plain = generate('Mark fish', { has_ocellus: 0, pattern_type: 0, lateral_line_type: 0 }).spec;
  expect(plain.ocellus).toBeUndefined();
  expect(plain.lateralLine).toBeUndefined();
  const marked = generate('Mark fish', { has_ocellus: 1, lateral_line_type: 2 }).spec;
  expect(marked.ocellus!.radius).toBeGreaterThan(0);
  expect(marked.lateralLine!.length).toBe(65);
});
