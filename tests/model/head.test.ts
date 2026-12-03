import { describe, expect, test } from 'bun:test';
import { fishPresets } from '../../presets.ts';
import type { FishParams } from '../../fishdraw.ts';
import type { MeshData, ModelPart, Vec3 } from '../../model/index.ts';
import { CENTER_X, CENTER_Y } from '../../model/frame3d.ts';
import { barbelPaths } from '../../model/head/barbels.ts';
import { colour_for_preset, parameters_for_preset } from '../../presets.ts';
import { generate } from '../../fishdraw.ts';
import { Body3D, form_for_preset, resolveForm } from '../../model/index.ts';
import { createContext } from '../../model/context.ts';
import { SKIN, buildBody, type Skin } from '../../model/body.ts';
import { buildHead } from '../../model/head.ts';

// Helpers duplicated from body.test.ts (test files must not import each other).
/** Build only the body and head stages (fast; the rest of build is covered elsewhere). */
function headBuild(seed: string, preset: string, overrides: Partial<FishParams> = {}, formOverrides: Record<string, number> = {}, detail: 'preview' | 'full' = 'preview') {
  const params = { ...parameters_for_preset(seed, preset), ...overrides };
  const fish = generate(seed, params);
  const input = { seed, params, genes: colour_for_preset(seed, preset), form: { ...form_for_preset(seed, preset), ...formOverrides }, fish };
  const form = resolveForm(input);
  const body = new Body3D(fish.spec, form);
  const ctx = createContext(input, { detail }, fish, form, body);
  buildBody(ctx);
  buildHead(ctx);
  const parts = new Map<string, ModelPart>(ctx.parts.map(p => [p.name, p]));
  return { ctx, body, params, skin: ctx.shared.extra[SKIN] as Skin, parts };
}

function expectValidMesh(m: MeshData, label: string) {
  const n = m.positions.length / 3;
  expect(m.normals.length).toBe(n * 3);
  expect(m.uvs.length).toBe(n * 2);
  expect(m.axial.length).toBe(n);
  expect(m.indices.length % 3).toBe(0);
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

/** Triangles whose winding disagrees with the sum of their vertex normals
 * (zero-area triangles are skipped). */
function windingDisagreements(m: MeshData) {
  const p = m.positions, n = m.normals;
  let bad = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    const e1 = [0, 1, 2].map(k => p[b * 3 + k] - p[a * 3 + k]), e2 = [0, 1, 2].map(k => p[c * 3 + k] - p[a * 3 + k]);
    const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const area = Math.hypot(f[0], f[1], f[2]);
    if (area < 1e-9) continue;
    const d = [0, 1, 2].reduce((s, k) => s + f[k] * (n[a * 3 + k] + n[b * 3 + k] + n[c * 3 + k]), 0);
    if (d <= 0) bad++;
  }
  return bad;
}


const presets = ['procedural', 'explorer', ...fishPresets.map(p => p.id)];
const seeds = ['Valid', 'Head 2', 'Head 3', 'Head 4'];

const MATERIALS: Record<string, [ModelPart['group'], string]> = {
  'jaw': ['head', 'body'], 'jaw.inner': ['mouth', 'mouth'], 'mouth': ['mouth', 'mouth'],
  'teeth.upper': ['tooth', 'tooth'], 'teeth.lower': ['tooth', 'tooth'],
  'eye': ['eye', 'eye'], 'eye.pupil': ['eye', 'pupil'], 'eye.cornea': ['eye', 'cornea'],
  'eye.far': ['eye', 'eye'], 'eye.pupil.far': ['eye', 'pupil'], 'eye.cornea.far': ['eye', 'cornea'],
  'barbels': ['barbel', 'barbel'], 'nostrils': ['head', 'body'], 'body': ['body', 'body'],
};

function vertices(m: MeshData): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < m.positions.length; i += 3) out.push([m.positions[i], m.positions[i + 1], m.positions[i + 2]]);
  return out;
}

function checkHead(r: ReturnType<typeof headBuild>, label: string) {
  for (const part of r.ctx.parts) {
    expectValidMesh(part.mesh, `${label}/${part.name}`);
    const expected = MATERIALS[part.name];
    expect(expected, `${label}: unexpected part ${part.name}`).toBeDefined();
    expect([part.group, part.material]).toEqual(expected);
    expect(!!part.mirrored).toBe(part.name.endsWith('.far'));
    // Winding agrees with normals (mirrored copies included).
    expect(windingDisagreements(part.mesh), `${label}/${part.name}`).toBe(0);
    // axial follows X (a barbel's goes with its root).
    if (part.group !== 'barbel') for (let v = 0; v < part.mesh.axial.length; v++) expect(part.mesh.axial[v]).toBeCloseTo(r.body.axial(part.mesh.positions[v * 3]), 4);
  }
  const { body, skin, parts } = r, { orbit } = body.relief;
  // Eyes on both flanks: the ball reaches just past the rim the skin closes to.
  for (const [name, flank] of [['eye', 1], ['eye.far', -1]] as const) {
    const vs = vertices(parts.get(name)!.mesh);
    const pole = vs[0];
    const out = [0, 1, 2].reduce((sum, c) => sum + ((c === 2 ? flank : 1) * pole[c] - orbit.rim[c]) * orbit.axis[c], 0);
    expect(out).toBeGreaterThan(0);
    expect(out).toBeLessThan(0.6 * orbit.r);
    // The eyeball stays on its own side of the head.
    for (const v of vs) expect(v[2] * flank).toBeGreaterThan(0);
  }
  // Far eye is the exact mirror of the near eye.
  const near = parts.get('eye')!.mesh.positions, far = parts.get('eye.far')!.mesh.positions;
  for (let i = 0; i < near.length; i += 3) { expect(far[i]).toBe(near[i]); expect(far[i + 2]).toBe(-near[i + 2]); }
  // Iris UVs: the front pole is the pupil centre.
  expect(parts.get('eye')!.mesh.uvs[0]).toBeCloseTo(0.5, 6);
  expect(parts.get('eye')!.mesh.uvs[1]).toBeCloseTo(0.5, 6);
  // Barbel roots on the skin, or on the opened lower jaw.
  const paths = barbelPaths(body, skin);
  for (const b of paths) {
    if (b.on === 'jaw') {
      const d = Math.min(...vertices(parts.get('jaw')!.mesh).map(v => Math.hypot(v[0] - b.root[0], v[1] - b.root[1], v[2] - b.root[2])));
      expect(d, label).toBeLessThan(0.1 * body.anatomy.headDepth);
      continue;
    }
    const q = body.relief.attach(b.root[0] + CENTER_X, CENTER_Y - b.root[1]).point;
    expect(Math.hypot(b.root[0] - q[0], b.root[1] - q[1])).toBeLessThan(1e-3 * body.anatomy.headDepth);
    expect(Math.abs(Math.abs(b.root[2]) - q[2])).toBeLessThan(0.06 * body.anatomy.headDepth);
  }
  const spec = r.ctx.spec.head.barbels;
  const expectedCount = spec.reduce((n, b) => n + (b.kind === 'snout' ? 1 : 2), 0);
  expect(paths.length).toBe(expectedCount);
  expect(!!parts.get('barbels')).toBe(expectedCount > 0);
  // Teeth along the cut, on both sides, inside the head's width.
  for (const row of ['upper', 'lower'] as const) {
    const part = parts.get(`teeth.${row}`);
    expect(!!part).toBe(!!r.ctx.spec.head.teeth[row]);
    if (!part) continue;
    const vs = vertices(part.mesh), wide = Math.max(...skin.edges.rim.map(([p]) => p[2]));
    expect(vs.filter(v => v[2] > 0).length).toBe(vs.filter(v => v[2] < 0).length);
    for (const v of vs) expect(Math.abs(v[2])).toBeLessThan(wide + 1);
  }
}

describe('head parts', () => {
  for (const preset of presets) {
    test(`eyes, jaw, lips, teeth and barbels: ${preset}`, () => {
      for (const seed of seeds) checkHead(headBuild(seed, preset), `${preset}/${seed}`);
      checkHead(headBuild('Valid', preset, {}, {}, 'full'), `${preset}/full`);
    }, 120_000);
  }

  test('teeth, barbel, eye, jaw and mouth-position combinations', () => {
    const combos: Partial<FishParams>[] = [];
    for (const has_teeth of [0, 1]) for (const mouth_position of [0, 1]) for (const eye_type of [0, 1]) for (const jaw_open of [0, 0.4, 1]) {
      combos.push({ has_teeth, mouth_position, eye_type, jaw_open, has_moustache: 1, has_beard: 1, barbel_type: jaw_open > 0.5 ? 1 : 0 });
    }
    combos.push({ has_moustache: 0, has_beard: 0 }, { jaw_size: 0.7, has_teeth: 1, jaw_open: 1 }, { jaw_size: 1.4, has_teeth: 1, teeth_length: 15, teeth_space: 3 },
      { eye_size: 28 }, { eye_size: 8, head_length: 10 }, { nose_height: -50 }, { nose_height: 35, mouth_position: 1, has_beard: 1, barbel_type: 1 });
    combos.forEach((c, k) => {
      const r = headBuild(`Combo ${k}`, 'procedural', c);
      checkHead(r, `combo ${k} ${JSON.stringify(c)}`);
      if (c.has_teeth === 0) expect(r.parts.get('teeth.upper')).toBeUndefined();
    });
  }, 120_000);

  test('sturgeon: four snout barbels, two a side along the upper jaw', () => {
    const r = headBuild('Valid', 'sturgeon');
    const snout = barbelPaths(r.body, r.skin).filter(b => b.kind === 'snout');
    expect(snout.length).toBe(4);
    for (const b of snout) expect(r.skin.jaws.belowCut(b.root[0], b.root[1])).toBeLessThan(0);
    expect(snout.filter(b => b.root[2] > 0).length).toBe(2);
    expect(snout.filter(b => b.root[2] < 0).length).toBe(2);
    // Under the snout: below the section centre.
    for (const b of snout) expect(b.root[1]).toBeLessThan(r.body.center(r.body.sAtWorldX(b.root[0]))[1]);
  });

  test('catfish: moustache barbels at the mouth corners, chin barbels in pairs under the jaw', () => {
    const r = headBuild('Valid', 'catfish');
    const paths = barbelPaths(r.body, r.skin);
    const moustache = paths.filter(b => b.kind === 'moustache'), chin = paths.filter(b => b.kind === 'chin');
    expect(moustache.length).toBe(2);
    expect(moustache[0].root[2]).toBeCloseTo(-moustache[1].root[2], 6);
    for (const b of moustache) expect(Math.hypot(b.root[0] - r.skin.jaws.corner[0], b.root[1] - r.skin.jaws.corner[1])).toBeLessThan(1e-6);
    // Barbels splay away from the head.
    for (const b of moustache) expect(Math.abs(b.path[b.path.length - 1][2])).toBeGreaterThan(Math.abs(b.root[2]));
    expect(chin.length % 2).toBe(0);
    for (const b of chin) expect(b.on).toBe('jaw');
  });

  test('the jaws are the two halves of the head: shut they meet, jaw_open turns the lower one down', () => {
    const shut = headBuild('Jaw', 'procedural', { jaw_open: 0, jaw_size: 1 });
    const { jaws, edges } = shut.skin;
    for (const [near, far] of [...edges.rim, ...edges.rear]) {
      // Both sides of the cut share its edge, mirrored across the midplane.
      expect(Math.hypot(near[0] - far[0], near[1] - far[1], near[2] + far[2])).toBeLessThan(1e-3);
      const p = jaws.pose(near);
      expect(Math.hypot(p[0] - near[0], p[1] - near[1], p[2] - near[2])).toBeLessThan(1e-6);
    }
    let prev = Infinity;
    for (const jaw_open of [0, 0.3, 0.6, 1]) {
      const r = headBuild('Jaw', 'procedural', { jaw_open, has_teeth: 1 });
      const tip = r.skin.jaws.pose([...r.skin.jaws.tip, 0]);
      expect(tip[1]).toBeLessThan(prev);
      prev = tip[1];
      // The throat stays joined at any opening.
      for (const [p] of r.skin.edges.rear) expect(Math.hypot(...r.skin.jaws.pose(p).map((v, c) => v - p[c]))).toBeLessThan(0.02 * r.skin.jaws.length);
    }
    const long = headBuild('Jaw', 'procedural', { jaw_open: 0, jaw_size: 1.3 }).skin.jaws;
    expect(Math.hypot(...long.pose([...long.tip, 0]).map((v, c) => v - [...long.corner, 0][c]))).toBeCloseTo(1.3 * long.length, 3);
  });

  test('every mouth is cut where the drawing has it, however steep', () => {
    for (const mouth_position of [0, 1]) for (const mouth_size of [4, 8, 11]) for (const nose_height of [-50, 0, 35]) {
      const r = headBuild('Steep', 'procedural', { mouth_position, mouth_size, nose_height });
      const { jaws, edges } = r.skin, tip = edges.rim[edges.rim.length - 1][0];
      expect(Math.hypot(tip[0] - jaws.tip[0], tip[1] - jaws.tip[1])).toBeLessThan(0.1 * jaws.length);
      for (const [p] of edges.rim) expect(Math.abs(jaws.belowCut(p[0], p[1]))).toBeLessThan(0.01);
    }
  }, 60_000);

  test('the pupil varies in size and shape, one outline for mesh and texture, always inside the iris', () => {
    const ratio: number[] = [], wide: number[] = [];
    for (let i = 0; i < 60; i++) {
      const seed = `Pupil ${i}`, preset = i % 2 ? 'explorer' : 'procedural';
      const body = new Body3D(generate(seed, parameters_for_preset(seed, preset)).spec, form_for_preset(seed, preset));
      const { pupil } = body.anatomy.eye;
      expect(body.relief.orbit.pupil).toBe(pupil);
      const radii = Array.from({ length: 64 }, (_, k) => pupil(k / 32 * Math.PI));
      for (const r of radii) { expect(r).toBeGreaterThan(0.03); expect(r).toBeLessThanOrEqual(0.9 + 1e-9); }
      ratio.push(radii.reduce((a, b) => a + b, 0) / 64);
      wide.push((pupil(0) + pupil(Math.PI)) / (pupil(Math.PI / 2) + pupil(-Math.PI / 2)));
    }
    expect(Math.max(...ratio) - Math.min(...ratio)).toBeGreaterThan(0.2);
    expect(Math.max(...wide)).toBeGreaterThan(1.3);
    expect(Math.min(...wide)).toBeLessThan(0.8);
    const r = headBuild('Pupil', 'pike'), { orbit } = r.body.relief;
    let reach = 0;
    for (const v of vertices(r.parts.get('eye.pupil')!.mesh)) {
      const d = v.map((x, c) => x - orbit.center[c]), along = d.reduce((sum, x, c) => sum + x * orbit.axis[c], 0);
      reach = Math.max(reach, Math.hypot(...d.map((x, c) => x - along * orbit.axis[c])));
    }
    expect(reach).toBeLessThan(0.95 * orbit.irisRadius);
  }, 60_000);

  test('elevation turns the eyes up', () => {
    const low = headBuild('Eyes', 'procedural', {}, { 'eye.elevation': -0.5 }).body.relief.orbit.axis;
    const high = headBuild('Eyes', 'procedural', {}, { 'eye.elevation': 1 }).body.relief.orbit.axis;
    expect(high[1]).toBeGreaterThan(low[1] + 0.5);
  });

  test('deterministic', () => {
    const h = (r: ReturnType<typeof headBuild>) => {
      const x = new Bun.CryptoHasher('sha256');
      for (const p of r.ctx.parts) for (const a of [p.mesh.positions, p.mesh.normals, p.mesh.uvs, p.mesh.indices]) x.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
      return x.digest('hex');
    };
    expect(h(headBuild('Det', 'sturgeon'))).toBe(h(headBuild('Det', 'sturgeon')));
  });
});
