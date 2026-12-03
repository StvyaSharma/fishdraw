import { expect, test } from 'bun:test';
import { colour_for_preset, fishPresets, parameters_for_preset } from '../../presets.ts';
import { build, formGeneSpecs, form_for_preset, motionModes } from '../../model/index.ts';

const specs = formGeneSpecs();

test('every inspiration has a researched form overlay, every value inside its gene', () => {
  expect(fishPresets.length).toBe(8);
  for (const preset of fishPresets) {
    expect(preset.form).toBeDefined();
    for (const [key, value] of Object.entries(preset.form!)) {
      const spec = specs.get(key);
      if (!spec) throw new Error(`${preset.id}: unknown form gene ${key}`);
      expect(Number.isFinite(value)).toBe(true);
      if (spec.kind === 'range') {
        if (value < spec.min || value > spec.max) throw new Error(`${preset.id}: ${key}=${value} outside ${spec.min}–${spec.max}`);
      } else if (spec.kind === 'choice') expect(spec.options.map(o => o.id)).toContain(value);
    }
    // The overlay covers every gene the plan calls out for the inspirations (§13).
    for (const key of ['section.compression', 'section.shoulder', 'section.bellyFlat', 'section.dorsalRidge', 'section.ventralKeel',
      'section.peduncleKeel', 'head.width', 'head.snoutWidth', 'head.snoutFlatten', 'eye.elevation', 'eye.bulge',
      'fins.pectoralSplay', 'fins.pelvicSplay', 'motion.mode', 'pupil.size', 'pupil.stretch', 'pupil.point']) expect(Object.hasOwn(preset.form!, key)).toBe(true);
  }
});

test('form_for_preset applies the overlay unchanged for any seed', () => {
  for (const preset of fishPresets) for (const seed of ['A', 'Reef specimen']) {
    const form = form_for_preset(seed, preset.id);
    for (const [key, value] of Object.entries(preset.form!)) expect(form[key]).toBe(value);
  }
});

test('the researched values keep the anatomical ordering they encode', () => {
  const f = Object.fromEntries(fishPresets.map(p => [p.id, p.form!]));
  const mode = (id: string) => motionModes[f[id]['motion.mode']];
  expect(f.butterflyfish['section.compression']).toBeLessThan(f.lionfish['section.compression']);
  expect(f.lionfish['section.compression']).toBeLessThan(f.tuna['section.compression']);
  expect(f.tuna['section.peduncleKeel']).toBeGreaterThan(0.7);
  for (const id of ['catfish', 'sturgeon']) expect(f[id]['section.bellyFlat']).toBeGreaterThan(0.5);
  expect(f.catfish['head.width']).toBeGreaterThan(1.2);
  expect(f.catfish['eye.elevation']).toBeGreaterThan(f.tuna['eye.elevation']);
  expect(f.pike['head.snoutFlatten']).toBeGreaterThan(0.5);
  expect(f.lionfish['fins.pectoralSplay']).toBeGreaterThan(f.tuna['fins.pectoralSplay']);
  expect([mode('tuna'), mode('moray'), mode('butterflyfish'), mode('pike')]).toEqual(['thunniform', 'anguilliform', 'labriform', 'subcarangiform']);
});

test('every inspiration builds a finite model with its form', () => {
  for (const preset of fishPresets) {
    const seed = `3D ${preset.id}`;
    const model = build({ seed, params: parameters_for_preset(seed, preset.id), genes: colour_for_preset(seed, preset.id), form: form_for_preset(seed, preset.id) }, { detail: 'preview' });
    expect(model.parts.length).toBeGreaterThan(0);
    expect(model.form['section.compression']).toBe(preset.form!['section.compression']);
    expect(model.motion.mode).toBe(motionModes[preset.form!['motion.mode']]);
    for (const c of [0, 1, 2]) expect(Number.isFinite(model.bounds.max[c] - model.bounds.min[c])).toBe(true);
  }
});
