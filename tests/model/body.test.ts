import { describe, expect, test } from 'bun:test';
import { fishPresets, parameters_for_preset, colour_for_preset } from '../../presets.ts';
import { generate, type FishParams } from '../../fishdraw.ts';
import { Body3D, formGeneGroups, form_for_preset, resolveForm, type MeshData, type ModelPart } from '../../model/index.ts';
import { createContext } from '../../model/context.ts';
import { buildBody } from '../../model/body.ts';
import { buildHead } from '../../model/head.ts';
import { merge } from '../../model/mesh.ts';

const presets = ['procedural', 'explorer', ...fishPresets.map(p => p.id)];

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
  return { ctx, body, params, parts };
}

/** Signed volume of a closed mesh; positive when wound outward. */
function signedVolume(m: MeshData): number {
  const p = m.positions;
  let v = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t] * 3, m.indices[t + 1] * 3, m.indices[t + 2] * 3];
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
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

/** Every edge, after welding coincident vertices, is shared by exactly two
 * triangles that traverse it in opposite directions. */
function watertight(m: MeshData, precision = 1e4) {
  const ids = new Map<string, number>();
  const weld = (i: number) => {
    const key = [0, 1, 2].map(c => Math.round(m.positions[i * 3 + c] * precision)).join(',');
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

function hashParts(parts: ModelPart[]) {
  const h = new Bun.CryptoHasher('sha256');
  for (const part of parts) {
    h.update(part.name + part.group + part.material + (part.mirrored ? 'm' : ''));
    for (const a of [part.mesh.positions, part.mesh.normals, part.mesh.uvs, part.mesh.tangents ?? new Float32Array(), part.mesh.axial, part.mesh.indices]) h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  }
  return h.digest('hex');
}

function checkBody(r: ReturnType<typeof headBuild>, label: string, stress = false) {
  const body = r.parts.get('body')!, jaw = r.parts.get('jaw')!;
  expect([body.group, body.material, jaw.material]).toEqual(['body', 'body', 'body']);
  // The head with the roof of its mouth, and the lower jaw with its floor, are
  // two closed solids.
  for (const [skin, lining] of [['body', 'mouth'], ['jaw', 'jaw.inner']]) {
    const part = r.parts.get(skin)!, inner = r.parts.get(lining)!;
    expect([inner.group, inner.material]).toEqual(['mouth', 'mouth']);
    expectValidMesh(part.mesh, `${label}/${skin}`);
    expectValidMesh(inner.mesh, `${label}/${lining}`);
    const solid = merge([part.mesh, inner.mesh]);
    const { open, nonManifold } = watertight(solid);
    expect({ label, skin, open, nonManifold }).toEqual({ label, skin, open: 0, nonManifold: 0 });
    expect(signedVolume(solid)).toBeGreaterThan(0);
  }
  // Exactly zero, but for every form gene at its limit at once (a head a fraction of a unit thin).
  expect(windingDisagreements(body.mesh)).toBeLessThanOrEqual(stress ? body.mesh.indices.length / 3 * 0.001 : 0);
}

describe('body loft', () => {
  for (const preset of presets) {
    test(`watertight, outward and finite with head features: ${preset}`, () => {
      for (const seed of ['Valid', 'Body 2', 'Body 3']) {
        for (const detail of ['preview', 'full'] as const) checkBody(headBuild(seed, preset, {}, {}, detail), `${preset}/${seed}/${detail}`);
      }
    }, 120_000);
  }

  test('extreme params and form genes stay valid', () => {
    const maxForm = Object.fromEntries(formGeneGroups().flatMap(g => g.genes.map(s => [`${g.key}.${s.key}`, s.kind === 'range' ? s.max : 0])));
    const minForm = Object.fromEntries(formGeneGroups().flatMap(g => g.genes.map(s => [`${g.key}.${s.key}`, s.kind === 'range' ? s.min : 0])));
    const variants: Partial<FishParams>[] = [
      { mouth_position: 0, jaw_open: 0, jaw_size: 1 }, { mouth_position: 1, jaw_open: 1, has_teeth: 1, jaw_size: 1.4 },
      { jaw_size: 0.7, jaw_open: 1 }, { eye_size: 28, head_length: 10 }, { nose_height: -50, head_length: 100 }, { nose_height: 35 },
      { mouth_size: 6, neck_type: 1 }, { mouth_size: 11, body_curve_type: 4 }, { body_curve_type: 3, eye_size: 28 },
    ];
    for (const [k, v] of variants.entries()) for (const form of [{}, maxForm, minForm]) {
      for (const shape of [0, 2, 4, 5]) {
        const r = headBuild(`Extreme ${k}`, 'procedural', { body_curve_type: shape, ...v }, form);
        checkBody(r, `extreme ${k}/${shape}`, Object.keys(form).length > 0);
        for (const part of r.ctx.parts) expectValidMesh(part.mesh, `extreme ${k}/${shape}/${part.name}`);
      }
    }
  }, 120_000);

  test('the relief moves the skin sideways only, and nothing on the midlines', () => {
    for (const preset of presets) {
      const { body } = headBuild('Relief', preset);
      for (let i = 1; i < 40; i++) for (let j = 0; j <= 16; j++) {
        const s = i / 40, theta = j / 16 * Math.PI, p = body.point(s, theta), f = body.frame(s, theta);
        const q = body.relief.apply(p, f.tangent, f.bitangent).point;
        expect([q[0], q[1]]).toEqual([p[0], p[1]]);
        expect(q[2]).toBeGreaterThanOrEqual(-1e-9);
        if (j % 16 === 0) expect(Math.abs(q[2])).toBeLessThan(0.02 * body.halfWidth(s) + 1e-9);
      }
    }
  });

  test('the gill cover overhangs the trunk, the trunk has form, and the skin closes round the eye', () => {
    const { body } = headBuild('Groove', 'tuna', {}, { 'head.operculum': 1 });
    const { gill, eye, headDepth } = body.anatomy, { relief } = body;
    const y = gill.points[20][1];
    const raised = (x: number, yy = y) => relief.z(x, yy, body.attach(x, yy, 1).point[2]) - body.attach(x, yy, 1).point[2];
    expect(raised(gill.x(y) - 0.01)).toBeGreaterThan(0.5 * relief.step);
    expect(raised(gill.x(y) + 1.1 * relief.step)).toBeLessThan(raised(gill.x(y) - 0.01) - 0.5 * relief.step);
    // Behind the head the flank is not a bare loft.
    const trunk = Array.from({ length: 21 }, (_, k) => raised(gill.x(y) + 1.2 * headDepth, 120 + 3 * k));
    expect(Math.max(...trunk) - Math.min(...trunk)).toBeGreaterThan(0.02 * body.halfWidth(0.5));
    // At the rim of the eye the skin is at the ball; inside, under it.
    const { orbit } = relief;
    for (let k = 0; k < 16; k++) {
      const phi = k / 16 * Math.PI * 2, at = (d: number) => [0, 1, 2].map(c => orbit.rim[c] + (orbit.u[c] * Math.cos(phi) + orbit.v[c] * Math.sin(phi)) * d * eye.r);
      const [X, Y, Z] = at(1.12), z = relief.z(X + 225, 150 - Y, body.attach(X + 225, 150 - Y, 1).point[2]);
      expect(Math.abs(z - Z)).toBeLessThan(0.2 * eye.r);
      const [x1, y1, z1] = at(0.8);
      expect(relief.z(x1 + 225, 150 - y1, body.attach(x1 + 225, 150 - y1, 1).point[2])).toBeLessThan(z1);
    }
  });

  test('the trunk tapers to a blade at the tail: no cap', () => {
    for (const preset of presets) {
      const { body } = headBuild('Taper', preset);
      expect(body.halfWidth(1)).toBeLessThan(1e-9);
      for (let s = 0.85; s < 0.99; s += 0.02) expect(body.halfWidth(s + 0.01)).toBeLessThan(body.halfWidth(s));
    }
  });

  test('deterministic', () => {
    const a = headBuild('Determinism', 'catfish');
    const b = headBuild('Determinism', 'catfish');
    expect(hashParts(a.ctx.parts)).toBe(hashParts(b.ctx.parts));
    expect(hashParts(headBuild('Determinism 2', 'catfish').ctx.parts)).not.toBe(hashParts(a.ctx.parts));
  });
});
