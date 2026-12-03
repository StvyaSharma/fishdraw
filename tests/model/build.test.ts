import { describe, expect, test } from 'bun:test';
import { fishPresets, parameters_for_preset, colour_for_preset } from '../../presets.ts';
import { generate } from '../../fishdraw.ts';
import { build, formGeneGroups, formGenes, form_for_preset, normalizeForm, type FishModel, type MeshData } from '../../model/index.ts';
import { merge, mirrorZ, transform, mat4, tube, grid, computeNormals } from '../../model/mesh.ts';
import { blur, createField, heightToNormal, sampleField, splatDisc } from '../../model/raster.ts';

const presets = ['procedural', 'explorer', ...fishPresets.map(p => p.id)];

function modelHash(model: FishModel) {
  const h = new Bun.CryptoHasher('sha256');
  for (const part of model.parts) {
    h.update(part.name + part.group + part.material);
    for (const a of [part.mesh.positions, part.mesh.normals, part.mesh.uvs, part.mesh.tangents ?? new Float32Array(), part.mesh.axial, part.mesh.indices]) h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  }
  for (const key of Object.keys(model.textures).sort()) h.update(key).update(model.textures[key].data);
  h.update(JSON.stringify([model.materials, model.bounds, model.motion, model.form]));
  return h.digest('hex');
}

function input(seed: string, preset: string) {
  return { seed, params: parameters_for_preset(seed, preset), genes: colour_for_preset(seed, preset), form: form_for_preset(seed, preset) };
}

function expectValidMesh(m: MeshData, label: string) {
  const n = m.positions.length / 3;
  expect(m.normals.length).toBe(n * 3);
  expect(m.uvs.length).toBe(n * 2);
  expect(m.axial.length).toBe(n);
  for (const i of m.indices) if (i >= n) throw new Error(`${label}: index out of range`);
  for (const a of [m.positions, m.normals, m.uvs, m.axial, m.tangents ?? new Float32Array()]) for (const x of a) if (!Number.isFinite(x)) throw new Error(`${label}: non-finite`);
  for (let i = 0; i < n; i++) {
    const l = Math.hypot(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]);
    if (Math.abs(l - 1) > 1e-4) throw new Error(`${label}: normal ${i} has length ${l}`);
    if (m.tangents) {
      const t = Math.hypot(m.tangents[i * 4], m.tangents[i * 4 + 1], m.tangents[i * 4 + 2]);
      if (Math.abs(t - 1) > 1e-4 || Math.abs(Math.abs(m.tangents[i * 4 + 3]) - 1) > 1e-6) throw new Error(`${label}: bad tangent ${i}`);
    }
  }
}

/** Every edge, after welding coincident vertices, is shared by exactly two
 * triangles that traverse it in opposite directions. */
function watertight(m: MeshData) {
  const ids = new Map<string, number>();
  const weld = (i: number) => {
    const key = [0, 1, 2].map(c => Math.round(m.positions[i * 3 + c] * 1e4)).join(',');
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    return id;
  };
  const directed = new Map<string, number>();
  let degenerate = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const v = [weld(m.indices[t]), weld(m.indices[t + 1]), weld(m.indices[t + 2])];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) { degenerate++; continue; }
    for (let k = 0; k < 3; k++) {
      const key = `${v[k]}>${v[(k + 1) % 3]}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  let open = 0, nonManifold = 0;
  for (const [key, count] of directed) {
    const [a, b] = key.split('>');
    if (count !== 1) nonManifold++;
    if (directed.get(`${b}>${a}`) !== 1) open++;
  }
  return { open, nonManifold, degenerate };
}

describe('build', () => {
  test('is deterministic and seed-dependent', () => {
    const a = modelHash(build(input('Build A', 'procedural')));
    expect(modelHash(build(input('Build A', 'procedural')))).toBe(a);
    expect(modelHash(build(input('Build B', 'procedural')))).not.toBe(a);
    // Reusing a generate() result gives the same model.
    const i = input('Build A', 'procedural');
    expect(modelHash(build({ ...i, fish: generate(i.seed, i.params) }))).toBe(a);
  });

  for (const preset of presets) {
    test(`valid, finite meshes with unit normals and a watertight outward body: ${preset}`, () => {
      for (const detail of ['preview', 'full'] as const) {
        const model = build(input('Valid', preset), { detail });
        expect(model.parts.length).toBeGreaterThan(0);
        for (const part of model.parts) expectValidMesh(part.mesh, `${preset}/${part.name}`);
        const body = model.parts.find(p => p.group === 'body')!.mesh;
        // The head with the roof of its mouth is one closed solid.
        const { open, nonManifold } = watertight(merge([body, model.parts.find(p => p.name === 'mouth')!.mesh]));
        expect({ open, nonManifold }).toEqual({ open: 0, nonManifold: 0 });
        // Face winding agrees with the vertex normals everywhere.
        const p = body.positions, n = body.normals;
        let bad = 0;
        for (let t = 0; t < body.indices.length; t += 3) {
          const [a, b, c] = [body.indices[t], body.indices[t + 1], body.indices[t + 2]];
          const e1 = [0, 1, 2].map(k => p[b * 3 + k] - p[a * 3 + k]), e2 = [0, 1, 2].map(k => p[c * 3 + k] - p[a * 3 + k]);
          const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          const d = [0, 1, 2].reduce((s, k) => s + f[k] * (n[a * 3 + k] + n[b * 3 + k] + n[c * 3 + k]), 0);
          if (d <= 0) bad++;
        }
        expect(bad).toBe(0);
        for (const v of [...model.bounds.min, ...model.bounds.max]) expect(Number.isFinite(v)).toBe(true);
        expect(model.motion.frequency).toBeGreaterThanOrEqual(0);
        expect(body.axial.reduce((m, x) => Math.min(m, x), Infinity)).toBeCloseTo(0, 6);
        expect(body.axial.reduce((m, x) => Math.max(m, x), -Infinity)).toBeCloseTo(1, 6);
      }
    }, 120_000);
  }

  const forms = [{}, Object.fromEntries(formGeneGroups().flatMap(g => g.genes.map(s => [`${g.key}.${s.key}`, s.kind === 'range' ? s.max : 0])))];
  for (const body_curve_type of [0, 1, 2, 3, 4, 5]) {
    test(`builds shape ${body_curve_type} across arrangements, tails and gene extremes`, () => {
      for (const finlet_type of [0, 2, 3, 4, 5]) for (const tail_type of [0, 5, 8]) {
        const seed = `Combo ${body_curve_type}`;
        const params = { ...parameters_for_preset(seed, 'procedural'), body_curve_type, finlet_type, tail_type };
        const fish = generate(seed, params);
        for (const form of forms) {
          const model = build({ seed, params, genes: {}, form, fish });
          for (const part of model.parts) expectValidMesh(part.mesh, `${body_curve_type}/${finlet_type}/${tail_type}`);
        }
      }
    }, 120_000);
  }
});

describe('form genes', () => {
  test('cover the plan, sample deterministically within range, and derive from params', () => {
    const keys = formGeneGroups().flatMap(g => g.genes.map(s => `${g.key}.${s.key}`));
    for (const k of ['section.compression', 'section.widthPeak', 'section.shoulder', 'section.dorsalRidge', 'section.ventralKeel', 'section.bellyFlat',
      'section.peduncleKeel', 'head.width', 'head.snoutWidth', 'head.snoutFlatten', 'head.operculum', 'eye.bulge', 'eye.elevation',
      'fins.pectoralSplay', 'fins.pelvicSplay', 'fins.fold', 'fins.curl', 'fins.thickness',
      'skin.relief', 'skin.wetness', 'skin.asymmetry', 'motion.mode', 'motion.speed', 'motion.amplitude',
      'pupil.size', 'pupil.stretch', 'pupil.point', 'pupil.lid', 'pupil.iris']) expect(keys).toContain(k);
    const params = parameters_for_preset('Genes', 'procedural');
    const a = formGenes('Genes', params);
    expect(formGenes('Genes', params)).toEqual(a);
    expect(formGenes('Other genes', params)).not.toEqual(a);
    for (const g of formGeneGroups()) for (const s of g.genes) {
      const v = a[`${g.key}.${s.key}`];
      if (s.kind === 'range') { expect(v).toBeGreaterThanOrEqual(s.min); expect(v).toBeLessThanOrEqual(s.max); }
    }
    const eel = formGenes('Genes', { ...params, body_curve_type: 4, finlet_type: 5 });
    const disc = formGenes('Genes', { ...params, body_curve_type: 3 });
    expect(eel['section.compression']).toBeGreaterThan(disc['section.compression'] + 0.3);
    expect(eel['motion.mode']).toBe(0);
    expect(formGenes('Genes', { ...params, tail_type: 5, body_curve_type: 2 })['motion.mode']).toBe(3);
  });

  test('normalizeForm fills and clamps; form_for_preset is complete', () => {
    const f = normalizeForm({ 'section.compression': 99, 'motion.mode': 17, bogus: 1 });
    expect(f['section.compression']).toBe(1.6);
    expect(f['motion.mode']).toBe(0);
    expect('bogus' in f).toBe(false);
    for (const preset of presets) expect(Object.keys(form_for_preset('Preset', preset)).length).toBe(Object.keys(f).length);
  });
});

describe('mesh helpers', () => {
  const quad = grid(3, 4, (i, j) => ({ position: [i, 0, j] }), {});
  test('grid, merge, mirrorZ and transform keep meshes valid', () => {
    expectValidMesh(quad, 'grid');
    const merged = merge([quad, quad]);
    expect(merged.indices.length).toBe(quad.indices.length * 2);
    expect(Math.max(...merged.indices)).toBe(quad.positions.length / 3 * 2 - 1);
    const t = tube([[0, 0, 0], [10, 2, 0], [20, 0, 3]], u => 2 * (1 - u) + 0.2, { segments: 8, capStart: true, capEnd: true });
    expectValidMesh(t, 'tube');
    expect(watertight(t)).toEqual({ open: 0, nonManifold: 0, degenerate: 0 });
    // Tube faces point outward: away from the axis.
    const n = computeNormals(merge([t])).normals;
    expect(n.length).toBe(t.normals.length);
    const m = mirrorZ(t);
    expectValidMesh(m, 'mirror');
    expect(m.positions[2]).toBe(-t.positions[2]);
    expect(m.indices[1]).toBe(t.indices[2]);
    expect(watertight(m)).toEqual({ open: 0, nonManifold: 0, degenerate: 0 });
    const moved = transform(t, mat4.multiply(mat4.translation([5, 0, 0]), mat4.rotation([0, 1, 0], 0.7)));
    expectValidMesh(moved, 'transform');
  });

  test('tube normals point away from its axis', () => {
    const t = tube([[0, 0, 0], [30, 0, 0]], 3, { segments: 12 });
    for (let i = 0; i < t.positions.length / 3; i++) {
      const r = [0, t.positions[i * 3 + 1], t.positions[i * 3 + 2]];
      expect(r[1] * t.normals[i * 3 + 1] + r[2] * t.normals[i * 3 + 2]).toBeGreaterThan(0);
    }
    // Winding agrees with normals.
    const p = t.positions, nn = t.normals;
    for (let k = 0; k < t.indices.length; k += 3) {
      const [a, b, c] = [t.indices[k], t.indices[k + 1], t.indices[k + 2]];
      const e1 = [0, 1, 2].map(q => p[b * 3 + q] - p[a * 3 + q]), e2 = [0, 1, 2].map(q => p[c * 3 + q] - p[a * 3 + q]);
      const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      expect([0, 1, 2].reduce((s, q) => s + f[q] * nn[a * 3 + q], 0)).toBeGreaterThan(0);
    }
  });
});

describe('raster', () => {
  test('sampling wraps in v and clamps in u; splats and blur behave', () => {
    const f = createField(16, 8);
    splatDisc(f, 0.5, 0.0, 0.1, 0.2, 1);
    expect(sampleField(f, 0.5, 0.01)).toBeGreaterThan(0.5);
    expect(sampleField(f, 0.5, 0.99)).toBeGreaterThan(0.5);
    expect(sampleField(f, 0.05, 0.5)).toBe(0);
    const g = createField(32, 32);
    splatDisc(g, 0.5, 0.5, 0.2, 0.2, 1);
    const sum = (x: Float32Array) => x.reduce((a, b) => a + b, 0);
    expect(sum(blur(g, 3).data)).toBeCloseTo(sum(g.data), 0);
    const flat = heightToNormal(createField(8, 8, 2), [1, 1]);
    expect([...flat.data.slice(0, 4)]).toEqual([128, 128, 255, 255]);
  });
});
