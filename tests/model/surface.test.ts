import { describe, expect, test } from 'bun:test';
import { fishPresets, parameters_for_preset, colour_for_preset } from '../../presets.ts';
import { generate, type FishParams } from '../../fishdraw.ts';
import { Body3D, build, form_for_preset, resolveForm, MATERIAL, TEXTURE, type BuildContext, type MeshData } from '../../model/index.ts';
import { createContext } from '../../model/context.ts';
import { buildBody } from '../../model/body.ts';
import { buildSurface, TEXTURES } from '../../model/surface/index.ts';
import type { Field } from '../../model/raster.ts';

const presets = ['procedural', 'explorer', ...fishPresets.map(p => p.id)];

/** body + surface only (fast: no fins/paint). */
function surfaceContext(seed: string, preset: string, overrides: Partial<FishParams> = {}, detail: 'preview' | 'full' = 'preview', form: Record<string, number> = {}): BuildContext {
  const params = { ...parameters_for_preset(seed, preset), ...overrides };
  const fish = generate(seed, params);
  const input = { seed, params, genes: colour_for_preset(seed, preset), form: { ...form_for_preset(seed, preset), ...form }, fish };
  const f = resolveForm(input);
  const ctx = createContext(input, { detail }, fish, f, new Body3D(fish.spec, f));
  buildBody(ctx);
  buildSurface(ctx);
  return ctx;
}

function expectFinite(f: Field | undefined, label: string, lo = -Infinity, hi = Infinity) {
  expect(f, label).toBeDefined();
  for (const x of f!.data) if (!(Number.isFinite(x) && x >= lo && x <= hi)) throw new Error(`${label}: bad value ${x}`);
}

function hashFields(ctx: BuildContext) {
  const h = new Bun.CryptoHasher('sha256');
  const b = ctx.shared.surface.body!;
  for (const f of [b.height, b.cavity, b.roughness, b.scaleEdge]) h.update(new Uint8Array(f!.data.buffer));
  for (const key of Object.keys(ctx.textures).sort()) h.update(key).update(ctx.textures[key].data);
  for (const p of ctx.parts) h.update(p.name).update(new Uint8Array(p.mesh.positions.buffer));
  return h.digest('hex');
}

/** Mean |difference| between texel rows a and b. */
function rowDiff(f: Field, a: number, b: number) {
  let s = 0;
  for (let x = 0; x < f.width; x++) s += Math.abs(f.data[a * f.width + x] - f.data[b * f.width + x]);
  return s / f.width;
}

describe('surface relief', () => {
  test('every texture × scale_scale extreme builds finite fields and maps', () => {
    for (let type = 0; type < TEXTURES.length; type++) for (const scale_scale of [0.5, 1, 2.5]) for (const preset of ['procedural', 'moray']) {
      const label = `type ${type} ss ${scale_scale} ${preset}`;
      const ctx = surfaceContext(`Texture ${type}`, preset, { scale_type: type, scale_scale, lateral_line_type: type % 3 }, 'preview', { 'skin.relief': 0.6 });
      const s = ctx.shared.surface.body!;
      const [W, H] = ctx.detail.bodyTexture;
      for (const f of [s.height, s.cavity, s.roughness, s.scaleEdge]) { expect(f!.width).toBe(W); expect(f!.height).toBe(H); }
      expectFinite(s.height, `${label} height`);
      expectFinite(s.cavity, `${label} cavity`, 0, 1);
      expectFinite(s.roughness, `${label} roughness`, -1, 1);
      expectFinite(s.scaleEdge, `${label} edge`, 0, 1);
      const n = ctx.textures[TEXTURE.bodyNormal];
      expect(n.width).toBe(W);
      expect(ctx.materials[MATERIAL.body].maps.normal).toBe(TEXTURE.bodyNormal);
      // The relief is real: some texels tilt the normal. Scales too small for the
      // preview (384×192) fade out of it by design, but are there in full.
      const tilted = ({ data }: { data: Uint8ClampedArray }) => {
        let t = 0;
        for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - 128) > 3 || Math.abs(data[i + 1] - 128) > 3) t++;
        return t / (data.length / 4);
      };
      if (tilted(n) <= 0.0015) {
        const full = surfaceContext(`Texture ${type}`, preset, { scale_type: type, scale_scale, lateral_line_type: type % 3 }, 'full', { 'skin.relief': 0.6 });
        expect(tilted(full.textures[TEXTURE.bodyNormal]), label).toBeGreaterThan(0.04);
      }
      expect(ctx.parts.some(p => p.group === 'scute')).toBe(type === 9);
    }
  }, 120_000);

  for (const preset of presets) {
    test(`full model builds with relief: ${preset}`, () => {
      const model = build({ seed: 'Relief', params: parameters_for_preset('Relief', preset), genes: colour_for_preset('Relief', preset), form: form_for_preset('Relief', preset) });
      expect(model.textures[TEXTURE.bodyNormal]).toBeDefined();
      if (model.parts.some(p => p.group === 'fin')) expect(model.textures[TEXTURE.finNormal]).toBeDefined();
    }, 60_000);
  }

  test('is deterministic and seed-dependent', () => {
    const a = hashFields(surfaceContext('Det', 'sturgeon'));
    expect(hashFields(surfaceContext('Det', 'sturgeon'))).toBe(a);
    expect(hashFields(surfaceContext('Det 2', 'sturgeon'))).not.toBe(a);
  });

  test('is seamless across the dorsal v wrap', () => {
    for (let type = 0; type < TEXTURES.length; type++) {
      const ctx = surfaceContext('Seam', 'procedural', { scale_type: type, lateral_line_type: 1 }, 'preview', { 'skin.relief': 0.8 });
      const f = ctx.shared.surface.body!.height!;
      const H = f.height;
      let typical = 0;
      for (let y = 0; y < H - 1; y++) typical += rowDiff(f, y, y + 1);
      typical /= H - 1;
      const seam = rowDiff(f, H - 1, 0);
      expect(seam, `type ${type}`).toBeLessThan(typical * 2 + 1e-6);
      // The normal map wraps too.
      const n = ctx.textures[TEXTURE.bodyNormal];
      const W = n.width;
      let d = 0, t = 0;
      for (let x = 0; x < W; x++) for (let c = 0; c < 2; c++) {
        d += Math.abs(n.data[((H - 1) * W + x) * 4 + c] - n.data[x * 4 + c]);
        // Compared with neighbouring rows right beside the seam (the dorsal
        // relief is stronger than the belly's, which fades).
        t += Math.abs(n.data[((H - 2) * W + x) * 4 + c] - n.data[((H - 1) * W + x) * 4 + c]);
      }
      expect(d, `normal seam type ${type}`).toBeLessThan(t * 2.5 + W);
    }
  });

  test('the head carries bone texture, not scales', () => {
    const ctx = surfaceContext('Head', 'procedural', { scale_type: 5 });
    const e = ctx.shared.surface.body!.scaleEdge!;
    const { width: W, height: H } = e;
    const sHead = ctx.body.sGill * 0.6;
    let edge = 0, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < Math.floor(sHead * W); x++) { edge += e.data[y * W + x]; n++; }
    expect(edge / n).toBeLessThan(0.01);
    const h = ctx.shared.surface.body!.height!;
    let rough = 0;
    for (let y = 0; y < H; y++) for (let x = 1; x < Math.floor(sHead * W); x++) rough += Math.abs(h.data[y * W + x] - h.data[y * W + x - 1]);
    expect(rough).toBeGreaterThan(0);
  });

  test('skin.relief is in proportion: twice the gene, twice the height', () => {
    for (let type = 0; type < TEXTURES.length; type++) {
      const height = (relief: number) => surfaceContext('Relief', 'procedural', { scale_type: type }, 'preview', { 'skin.relief': relief }).shared.surface.body!.height!.data;
      const a = height(0.4), b = height(0.8);
      let sa = 0, sb = 0;
      for (let i = 0; i < a.length; i++) { sa += Math.abs(a[i]); sb += Math.abs(b[i]); }
      expect(sa, `type ${type}`).toBeGreaterThan(0);
      expect(sb / sa, `type ${type}`).toBeCloseTo(2, 2);
    }
  });

  test('scales end at the orbit, the head and the tail fin, and no two skins are alike', () => {
    const seen = new Set<string>();
    for (let type = 0; type < TEXTURES.length; type++) {
      const ctx = surfaceContext('Cover', 'procedural', { scale_type: type }, 'full'), { body } = ctx;
      const f = ctx.shared.surface.body!.scaleEdge!, { eye } = body.anatomy;
      const at = (s: number, theta: number) => f.data[Math.min(f.height - 1, Math.floor(theta / (2 * Math.PI) * f.height)) * f.width + Math.min(f.width - 1, Math.floor(s * f.width))];
      for (let k = 0; k < 24; k++) {
        const a = k / 24 * 2 * Math.PI, p = body.fromSide(eye.x + eye.r * Math.cos(a), eye.y + eye.r * Math.sin(a), 1);
        expect(at(p.s, p.theta), `orbit, type ${type}`).toBe(0);
        expect(at(0.9999, a), `tail, type ${type}`).toBeLessThan(0.02);
      }
      seen.add(new Bun.CryptoHasher('sha256').update(new Uint8Array(ctx.shared.surface.body!.height!.data.buffer)).digest('hex'));
    }
    expect(seen.size).toBe(TEXTURES.length);
  }, 60_000);

  test('zero relief gives a flat normal map', () => {
    const ctx = surfaceContext('Flat', 'procedural', { scale_type: 6 }, 'preview', { 'skin.relief': 0 });
    const n = ctx.textures[TEXTURE.bodyNormal];
    for (let i = 0; i < n.width * n.height; i++) {
      expect(n.data[i * 4]).toBe(128);
      expect(n.data[i * 4 + 1]).toBe(128);
    }
  });

  test('scutes: five keeled rows attached to the body surface', () => {
    for (const detail of ['preview', 'full'] as const) {
      const ctx = surfaceContext('Scutes', 'sturgeon', { scale_type: 9 }, detail);
      const parts = ctx.parts.filter(p => p.group === 'scute');
      expect(parts.map(p => p.name).sort()).toEqual(['scute.dorsal', 'scute.lateral', 'scute.lateral.far', 'scute.ventrolateral', 'scute.ventrolateral.far']);
      const [nx, ny] = detail === 'full' ? [17, 13] : [9, 7];
      const body = ctx.body;
      for (const part of parts) {
        const m: MeshData = part.mesh;
        expect(m.tangents).toBeDefined();
        const per = nx * ny * 2;
        const count = m.positions.length / 3 / per;
        expect(Number.isInteger(count) && count > 0).toBe(true);
        let worst = 0, keel = 0;
        for (let k = 0; k < count; k++) {
          for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
            const v = k * per + i * ny + j;
            const p: [number, number, number] = [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]];
            const d = distanceToBody(body, p);
            if (i === 0 || i === nx - 1 || j === 0 || j === ny - 1) worst = Math.max(worst, d);
            else keel = Math.max(keel, d);
          }
        }
        // Outline sunk just below the skin (δ ≤ ~1.5 units), keels standing proud.
        expect(worst, part.name).toBeLessThan(1.6);
        expect(keel, part.name).toBeGreaterThan(worst + 0.5);
        for (const a of m.axial) expect(a > 0 && a < 1.05).toBe(true);
      }
    }
  });

  test('preview surface stays fast', () => {
    surfaceContext('Warm', 'procedural', { scale_type: 6 });
    const t0 = performance.now();
    for (const type of [0, 6, 7, 9]) surfaceContext(`Fast ${type}`, 'procedural', { scale_type: type });
    const per = (performance.now() - t0) / 4;
    // Includes generate() and the body loft; surface alone is ~30–60 ms.
    expect(per).toBeLessThan(600);
  });
});

/** Distance from p to the Body3D surface, searching the section at p's X. */
function distanceToBody(body: Body3D, p: [number, number, number]) {
  const s = body.sAtWorldX(p[0]);
  let best = Infinity, bt = 0;
  for (let k = 0; k < 360; k++) {
    const t = k / 360 * Math.PI * 2;
    const q = body.point(s, t);
    const d = Math.hypot(q[1] - p[1], q[2] - p[2]);
    if (d < best) { best = d; bt = t; }
  }
  for (let step = Math.PI / 360; step > 1e-5; step /= 2) {
    for (const t of [bt - step, bt + step]) {
      const q = body.point(s, t);
      const d = Math.hypot(q[1] - p[1], q[2] - p[2]);
      if (d < best) { best = d; bt = t; }
    }
  }
  return best;
}
