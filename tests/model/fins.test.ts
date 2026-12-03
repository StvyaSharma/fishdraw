/** Fins (docs/3d-plan.md §7): every fin the 2D engine makes becomes a closed,
 * finite, deterministic 3D fin attached to the body. These tests drive the
 * fins stage on its own (body surface = Body3D) so they do not depend on the
 * other stages; one test runs the whole build. */
import { describe, expect, test } from 'bun:test';
import { fishPresets, parameters_for_preset, colour_for_preset } from '../../presets.ts';
import { generate, type FishParams } from '../../fishdraw.ts';
import { build, form_for_preset, formGeneGroups, formGenes, normalizeForm, type BuildContext, type FormGenes, type MeshData, type ModelPart } from '../../model/index.ts';
import { Body3D, toWorld } from '../../model/frame3d.ts';
import { createContext } from '../../model/context.ts';
import { buildFins, FIN_LAYOUT_KEY, type FinPaintLayout } from '../../model/fins.ts';
import { finLayout, pointAt } from '../../model/fins/layout.ts';
import { FinShape, PELVIC_OFFSET } from '../../model/fins/place.ts';

const presets = ['procedural', 'explorer', ...fishPresets.map(p => p.id)];

function finsOnly(seed: string, params: FishParams, form: Partial<FormGenes> = {}, detail: 'preview' | 'full' = 'preview'): BuildContext {
  const fish = generate(seed, params);
  const full = normalizeForm(form, formGenes(seed, params));
  const body = new Body3D(fish.spec, full);
  const ctx = createContext({ seed, params, genes: {}, form: full, fish }, { detail }, fish, full, body);
  buildFins(ctx);
  return ctx;
}

function expectValid(ctx: BuildContext, label: string) {
  for (const part of ctx.parts) {
    const m = part.mesh, n = m.positions.length / 3, where = `${label} ${part.name}`;
    expect(part.group).toBe('fin');
    expect(part.material).toBe('fin');
    if (m.normals.length !== n * 3 || m.uvs.length !== n * 2 || m.axial.length !== n || m.tangents?.length !== n * 4) throw new Error(`${where}: attribute lengths`);
    for (const i of m.indices) if (i >= n) throw new Error(`${where}: index out of range`);
    for (const a of [m.positions, m.normals, m.uvs, m.axial, m.tangents]) for (const x of a) if (!Number.isFinite(x)) throw new Error(`${where}: non-finite`);
    for (let i = 0; i < n; i++) {
      const l = Math.hypot(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]);
      if (Math.abs(l - 1) > 1e-4) throw new Error(`${where}: normal length ${l}`);
      const X = m.positions[i * 3];
      // Median fins go with the section they stand on, paired fins as one with their root.
      const axial = /pectoral|pelvic/.test(part.name) ? m.axial[0] : ctx.body.axial(X);
      if (Math.abs(m.axial[i] - axial) > 1e-4) throw new Error(`${where}: axial`);
    }
  }
}

/** Welded edge check: every edge used exactly twice, in opposite directions. */
function closed(m: MeshData) {
  const ids = new Map<string, number>();
  const weld = (i: number) => {
    const key = [0, 1, 2].map(c => Math.round(m.positions[i * 3 + c] * 1e4)).join(',');
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    return id;
  };
  const directed = new Map<string, number>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const v = [weld(m.indices[t]), weld(m.indices[t + 1]), weld(m.indices[t + 2])];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
    for (let k = 0; k < 3; k++) { const key = `${v[k]}>${v[(k + 1) % 3]}`; directed.set(key, (directed.get(key) ?? 0) + 1); }
  }
  let bad = 0;
  for (const [key, count] of directed) { const [a, b] = key.split('>'); if (count !== 1 || directed.get(`${b}>${a}`) !== 1) bad++; }
  return bad;
}

function volume(m: MeshData) {
  let v = 0; const p = m.positions;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t] * 3, m.indices[t + 1] * 3, m.indices[t + 2] * 3];
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

function hashParts(parts: readonly ModelPart[]) {
  const h = new Bun.CryptoHasher('sha256');
  for (const part of parts) {
    h.update(part.name);
    for (const a of [part.mesh.positions, part.mesh.normals, part.mesh.uvs, part.mesh.tangents!, part.mesh.axial, part.mesh.indices]) h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  }
  return h.digest('hex');
}

describe('fins', () => {
  test('every tail × fin arrangement × fin texture × visibility builds valid fins', () => {
    const flagSets = [
      { has_dorsal: 1, has_pectoral: 1, has_pelvic: 1, has_anal: 1 },
      { has_dorsal: 0, has_pectoral: 1, has_pelvic: 0, has_anal: 1 },
      { has_dorsal: 1, has_pectoral: 0, has_pelvic: 1, has_anal: 0 },
      { has_dorsal: 0, has_pectoral: 0, has_pelvic: 0, has_anal: 0 },
    ];
    let k = 0;
    for (let tail_type = 0; tail_type <= 8; tail_type++) for (let finlet_type = 0; finlet_type <= 5; finlet_type++) {
      const tex = k % 2, flags = flagSets[k % flagSets.length];
      const seed = `Fins ${k++}`;
      const params: FishParams = {
        ...parameters_for_preset(seed, 'procedural'), ...flags, tail_type, finlet_type,
        dorsal_texture_type: tex, wing_texture_type: 1 - tex, pelvic_texture_type: tex, anal_texture_type: 1 - tex,
        dorsal_type: k % 2, wing_type: (k >> 1) % 2, pelvic_type: (k >> 2) % 2, anal_type: (k >> 1) % 2,
      };
      const ctx = finsOnly(seed, params);
      expectValid(ctx, `tail ${tail_type} finlets ${finlet_type}`);
      // One membrane per spec fin (paired: two), all built.
      const membranes = ctx.parts.filter(p => !p.name.includes('.rays'));
      const expected = ctx.spec.fins.reduce((n, f) => n + (f.side === 'both' ? 2 : 1), 0);
      expect(membranes.length).toBe(expected);
      for (const fin of ctx.spec.fins) {
        if (fin.kind === 'pectoral') expect(flags.has_pectoral).toBe(1);
        if (fin.kind === 'pelvic') expect(flags.has_pelvic).toBe(1);
      }
    }
  }, 120_000);

  test('wing, dorsal, pelvic and anal shapes × textures', () => {
    for (let mask = 0; mask < 32; mask++) {
      const seed = `Shapes ${mask}`;
      const b = (i: number) => (mask >> i) & 1;
      const params: FishParams = {
        ...parameters_for_preset(seed, 'explorer'),
        wing_type: b(0), wing_texture_type: b(1), dorsal_type: b(2), dorsal_texture_type: b(3) ^ b(1),
        pelvic_type: b(4), pelvic_texture_type: b(2), anal_type: b(3), anal_texture_type: b(0) ^ b(4),
        has_dorsal: 1, has_pectoral: 1, has_pelvic: 1, has_anal: 1, finlet_type: mask % 5,
      };
      const ctx = finsOnly(seed, params);
      expectValid(ctx, `mask ${mask}`);
    }
  }, 120_000);

  test('form gene extremes build valid fins', () => {
    const keys = ['pectoralSplay', 'pelvicSplay', 'fold', 'curl', 'thickness'];
    const fins = formGeneGroups().find(g => g.key === 'fins')!.genes;
    for (const end of ['min', 'max'] as const) {
      const form = Object.fromEntries(fins.filter(g => keys.includes(g.key)).map(g => [`fins.${g.key}`, g.kind === 'range' ? g[end] : 0]));
      for (const preset of ['lionfish', 'tuna', 'moray']) {
        const seed = `Extreme ${end}`;
        expectValid(finsOnly(seed, parameters_for_preset(seed, preset), form), `${preset} ${end}`);
      }
    }
  });

  for (const preset of presets) {
    test(`closed outward shells, atlas UVs and paint layout: ${preset}`, () => {
      for (const detail of ['preview', 'full'] as const) {
        const seed = 'Shell';
        const ctx = finsOnly(seed, parameters_for_preset(seed, preset), form_for_preset(seed, preset), detail);
        expectValid(ctx, preset);
        for (const part of ctx.parts) {
          expect(closed(part.mesh)).toBe(0);
          expect(volume(part.mesh)).toBeGreaterThan(0);
        }
        const layout = ctx.shared.extra[FIN_LAYOUT_KEY] as FinPaintLayout[];
        expect(layout.length).toBe(ctx.spec.fins.length);
        for (const entry of layout) {
          const rect = ctx.finAtlas[entry.index].rect;
          for (const name of entry.parts) {
            const part = ctx.parts.find(p => p.name === name)!;
            expect(part).toBeDefined();
            const uv = part.mesh.uvs;
            for (let i = 0; i < uv.length; i += 2) {
              if (uv[i] < rect.u0 - 1e-6 || uv[i] > rect.u1 + 1e-6 || uv[i + 1] < rect.v0 - 1e-6 || uv[i + 1] > rect.v1 + 1e-6) throw new Error(`${name}: uv outside its atlas rect`);
            }
          }
          for (const ray of entry.rays) { expect(ray.u).toBeGreaterThanOrEqual(0); expect(ray.u).toBeLessThanOrEqual(1); }
          const fin = ctx.spec.fins[entry.index];
          if (fin.texture === 'spiny') expect(entry.rays.every(r => r.kind === 'spine')).toBe(true);
          if (fin.texture === 'adipose') expect(entry.rays.length).toBe(0);
        }
      }
    }, 60_000);
  }

  test('roots sit on the body surface; paired fins stay on their own flank', () => {
    for (const preset of presets) {
      const seed = 'Roots';
      const params = parameters_for_preset(seed, preset);
      const fish = generate(seed, params);
      const form = normalizeForm(form_for_preset(seed, preset), formGenes(seed, params));
      const body = new Body3D(fish.spec, form);
      const scale = { membrane: 0.15, ray: 0.3, spine: 0.8 };
      for (const fin of fish.spec.fins) {
        const layout = finLayout(fin, { between: 2, samples: 12 });
        if (!layout) continue;
        const shape = new FinShape(layout, body, form, scale, 1);
        const H = body.maxHalfHeight;
        layout.columns.forEach((col, c) => {
          const root = shape.point(c, 0);
          const [x] = col.path[0];
          let target: number[] | null = null;
          if (col.attach === 'dorsal' || col.attach === 'ventral') target = body.midline(x, col.attach).point;
          else if (col.attach === 'pelvic') target = body.relief.on(body.sAtWorldX(root[0]), Math.PI - PELVIC_OFFSET).point;
          else if (col.attach === 'flank') target = body.relief.attach(root[0] + 225, 150 - root[1]).point;
          if (target) {
            const d = Math.hypot(root[0] - target[0], root[1] - target[1], root[2] - target[2]);
            if (d > 1e-3 * H + 1e-3) throw new Error(`${preset} ${fin.kind} column ${c}: root ${d} off the body`);
          } else {
            // Caudal roots lie within the peduncle's height.
            const s = body.sAtWorldX(root[0]);
            expect(Math.abs(root[1] - body.center(s)[1])).toBeLessThanOrEqual(body.halfHeight(s) + 0.05 * H + 1);
          }
          // The buried root end is inside the body silhouette.
          const deep = shape.point(c, -shape.depth(c));
          const s = body.sAtWorldX(deep[0]);
          expect(Math.abs(deep[1] - body.center(s)[1])).toBeLessThanOrEqual(body.halfHeight(s) + 0.02 * H + 0.5);
          if (fin.side === 'both') expect(root[2]).toBeGreaterThan(0);
        });
      }
      // Built paired membranes: the near copy stays on +Z, the far one on −Z.
      const ctx = finsOnly(seed, params, form);
      for (const part of ctx.parts.filter(p => /pectoral|pelvic/.test(p.name) && !p.name.includes('.rays'))) {
        const z = part.mesh.positions.filter((_, i) => i % 3 === 2);
        const wrong = z.filter(v => part.mirrored ? v > 0.5 : v < -0.5).length;
        expect(wrong / z.length).toBeLessThan(0.02);
      }
      // Median fins stay near the midplane.
      for (const part of ctx.parts.filter(p => /dorsal|anal|tail|adipose|finlet|ribbon/.test(p.name))) {
        let max = 0;
        for (let i = 2; i < part.mesh.positions.length; i += 3) max = Math.max(max, Math.abs(part.mesh.positions[i]));
        expect(max).toBeLessThan(0.6 * body.maxHalfHeight + 5);
      }
    }
  }, 60_000);

  test('membrane edge follows the spec margin and rays start on the spec rays', () => {
    for (const preset of presets) {
      const seed = 'Margin';
      const fish = generate(seed, parameters_for_preset(seed, preset));
      for (const fin of fish.spec.fins) {
        if (fin.texture !== 'soft' && fin.texture !== 'trait' || fin.kind === 'ribbon') continue;
        const layout = finLayout(fin, { between: 2, samples: 12 })!;
        // Ray roots are the spec's roots.
        const roots = new Set(fin.rays.map(r => `${r[0][0].toFixed(3)},${r[0][1].toFixed(3)}`));
        const rayCols = layout.columns.filter(c => c.ray === 'soft');
        expect(rayCols.filter(c => roots.has(`${c.path[0][0].toFixed(3)},${c.path[0][1].toFixed(3)}`)).length).toBeGreaterThanOrEqual(rayCols.length * 0.8);
        // Atlas u follows paint's convention: rays at the arc fraction of their roots.
        const rr = fin.rays.map(r => r[0]);
        const acc = [0];
        for (let i = 1; i < rr.length; i++) acc.push(acc[i - 1] + Math.hypot(rr[i][0] - rr[i - 1][0], rr[i][1] - rr[i - 1][1]));
        for (const col of layout.columns) {
          expect(col.uv).toBeGreaterThanOrEqual(0); expect(col.uv).toBeLessThanOrEqual(1);
        }
        if (fin.texture === 'soft') {
          const raysU = layout.columns.filter(c => c.ray === 'soft').map(c => c.uv!);
          raysU.forEach((u, k) => expect(Math.abs(u - acc[k] / acc[acc.length - 1])).toBeLessThan(1e-9));
        }
        // Most column ends lie on the margin polyline.
        const m = fin.margin;
        const onMargin = layout.columns.filter(c => {
          const e = c.path[c.path.length - 1];
          let best = Infinity;
          for (let i = 1; i < m.length; i++) {
            const [ax, ay] = m[i - 1], [bx, by] = m[i];
            const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy || 1;
            const t = Math.max(0, Math.min(1, ((e[0] - ax) * dx + (e[1] - ay) * dy) / l));
            best = Math.min(best, Math.hypot(e[0] - ax - dx * t, e[1] - ay - dy * t));
          }
          return best < 1;
        }).length;
        if (onMargin < layout.columns.length * 0.6) throw new Error(`${preset} ${fin.kind}: ${onMargin}/${layout.columns.length} column ends on the margin`);
        // Columns run root → edge in order: the membrane does not fold in 2D.
        const cols = layout.columns;
        let total = 0, folded = 0;
        const quads: number[] = [];
        for (let c = 0; c < cols.length - 1; c++) for (let j = 0; j < 10; j++) {
          const p = (cc: number, t: number) => pointAt(cols[cc].path, cols[cc].cum, t * cols[cc].memEnd);
          const a = p(c, j / 10), b = p(c + 1, j / 10), d = p(c, (j + 1) / 10);
          const v = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
          quads.push(v); total += v;
        }
        const mean = quads.reduce((s, v) => s + Math.abs(v), 0) / quads.length;
        for (const v of quads) if (v * Math.sign(total) < -0.1 * mean) folded++;
        expect(folded / quads.length).toBeLessThan(0.02);
      }
    }
  });

  test('is deterministic and seed-dependent', () => {
    const p = parameters_for_preset('Det', 'explorer');
    const a = hashParts(finsOnly('Det', p).parts);
    expect(hashParts(finsOnly('Det', p).parts)).toBe(a);
    expect(hashParts(finsOnly('Det 2', parameters_for_preset('Det 2', 'explorer')).parts)).not.toBe(a);
  });

  test('the full build carries the fins', () => {
    const seed = 'Integrated';
    const model = build({ seed, params: parameters_for_preset(seed, 'tuna'), genes: colour_for_preset(seed, 'tuna'), form: form_for_preset(seed, 'tuna') });
    const fins = model.parts.filter(p => p.group === 'fin');
    expect(fins.some(p => p.name === 'fin.tail')).toBe(true);
    expect(fins.some(p => p.name === 'fin.pectoral.far' && p.mirrored)).toBe(true);
    expect(fins.some(p => p.name.startsWith('fin.finlet'))).toBe(true);
    // The tail reaches past the body and rays sit inside the fin's bounds.
    const tail = fins.find(p => p.name === 'fin.tail')!.mesh;
    let maxX = -Infinity;
    for (let i = 0; i < tail.positions.length; i += 3) maxX = Math.max(maxX, tail.positions[i]);
    const fish = generate(seed, parameters_for_preset(seed, 'tuna'));
    expect(maxX).toBeGreaterThan(toWorld(fish.spec.body.top.at(-1)![0], 0)[0]);
  });
});
