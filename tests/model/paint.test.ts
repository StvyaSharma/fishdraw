import { describe, expect, test } from 'bun:test';
import { fishPresets, parameters_for_preset, colour_for_preset } from '../../presets.ts';
import { generate, type FishParams } from '../../fishdraw.ts';
import type { Genes } from '../../colour/types.ts';
import { paletteFamilies } from '../../colour/palette.ts';
import { pigmentPatterns } from '../../colour/effects/pigment.ts';
import { bodyMarkings } from '../../traits/markings.ts';
import { Body3D } from '../../model/frame3d.ts';
import { createContext } from '../../model/context.ts';
import { formGenes, form_for_preset, normalizeForm } from '../../model/genes.ts';
import { MATERIAL, TEXTURE, type BuildContext, type TextureMap } from '../../model/types.ts';
import { buildPaint, FIN_INK, PAINT_INFO, resolveGenes, type PaintInfo } from '../../model/paint/index.ts';
import { strokeGroups } from '../../model/paint/strokes.ts';
import { markingRaster } from '../../model/paint/markings.ts';
import { createField } from '../../model/raster.ts';

const fishCache = new Map<string, ReturnType<typeof generate>>();

/** Paint alone on a fresh context (independent of the other build stages). */
function paint(seed: string, preset = 'procedural', o: { params?: Partial<FishParams>; genes?: Genes; form?: Genes; detail?: 'preview' | 'full'; setup?: (ctx: BuildContext) => void } = {}) {
  const params = { ...parameters_for_preset(seed, preset), ...o.params };
  const genes = { ...colour_for_preset(seed, preset), ...o.genes };
  const key = JSON.stringify([seed, params]);
  const fish = fishCache.get(key) ?? generate(seed, params);
  fishCache.set(key, fish);
  const form = normalizeForm({ ...form_for_preset(seed, preset), ...o.form }, formGenes(seed, params));
  const body = new Body3D(fish.spec, form);
  const input = { seed, params, genes, form, fish };
  const ctx = createContext(input, { detail: o.detail ?? 'preview' }, fish, form, body);
  o.setup?.(ctx);
  buildPaint(ctx);
  return ctx;
}

const tex = (ctx: BuildContext, key: string) => {
  const t = ctx.textures[key];
  if (!t) throw new Error(`missing texture ${key}`);
  return t;
};

function hashTextures(ctx: BuildContext) {
  const h = new Bun.CryptoHasher('sha256');
  for (const key of Object.keys(ctx.textures).sort()) h.update(key).update(ctx.textures[key].data);
  h.update(JSON.stringify(ctx.materials));
  return h.digest('hex');
}

const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
/** Linear RGB of the texel nearest (u, v). */
function texel(t: TextureMap, u: number, v: number): [number, number, number] {
  const x = Math.min(t.width - 1, Math.max(0, Math.floor(u * t.width)));
  const y = ((Math.floor(v * t.height) % t.height) + t.height) % t.height;
  const o = (y * t.width + x) * 4;
  return [lin(t.data[o]), lin(t.data[o + 1]), lin(t.data[o + 2])];
}
const lum = (c: [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** Mean linear colour over a u range at a θ band. */
function meanColour(t: TextureMap, u0: number, u1: number, v0: number, v1: number): [number, number, number] {
  const acc = [0, 0, 0];
  let n = 0;
  for (let u = u0; u <= u1; u += 0.01) for (let v = v0; v <= v1; v += 0.01) {
    const c = texel(t, u, v);
    acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; n++;
  }
  return [acc[0] / n, acc[1] / n, acc[2] / n];
}

function expectValidPaint(ctx: BuildContext) {
  const [W, H] = ctx.detail.bodyTexture;
  for (const key of [TEXTURE.bodyAlbedo, TEXTURE.bodyOrm, TEXTURE.bodyIridescence, TEXTURE.bodyInk]) {
    const t = tex(ctx, key);
    expect([t.width, t.height]).toEqual([W, H]);
    expect(t.data.length).toBe(W * H * 4);
  }
  expect(tex(ctx, TEXTURE.bodyAlbedo).colorSpace).toBe('srgb');
  expect(tex(ctx, TEXTURE.bodyOrm).colorSpace).toBe('linear');
  if (ctx.finAtlas.length) {
    const T = ctx.detail.finTexture;
    for (const key of [TEXTURE.finAlbedo, TEXTURE.finOrm, TEXTURE.finTransmission, FIN_INK]) {
      const t = tex(ctx, key);
      expect([t.width, t.height]).toEqual([T, T]);
      expect(t.data.length).toBe(T * T * 4);
    }
  }
  expect(tex(ctx, TEXTURE.eyeIris).width).toBeGreaterThan(0);
  for (const [key, mat] of Object.entries(ctx.materials)) {
    for (const [name, value] of Object.entries(mat.params)) {
      if (name === 'color') { expect(String(value)).toMatch(/^#[0-9a-f]{6}$/); continue; }
      if (!Number.isFinite(value as number) || (value as number) < 0) throw new Error(`${key}.${name} = ${value}`);
    }
    expect(mat.params.ior).toBeGreaterThanOrEqual(1);
    for (const slot of Object.values(mat.maps)) expect(ctx.textures[slot!]).toBeDefined();
  }
  // Albedo is not a flat fill and stays opaque.
  const a = tex(ctx, TEXTURE.bodyAlbedo).data;
  let lo = 255, hi = 0;
  let opaque = true;
  for (let i = 0; i < a.length; i += 4) { lo = Math.min(lo, a[i + 1]); hi = Math.max(hi, a[i + 1]); if (a[i + 3] !== 255) opaque = false; }
  expect(opaque).toBe(true);
  expect(hi - lo).toBeGreaterThan(10);
}

/** Mean |row 0 − row H−1| against the mean difference of adjacent interior rows. */
function seamRatio(t: TextureMap) {
  const { width: W, height: H, data } = t;
  const rowDiff = (a: number, b: number) => {
    let s = 0;
    for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) s += Math.abs(data[(a * W + x) * 4 + c] - data[(b * W + x) * 4 + c]);
    return s / (W * 3);
  };
  let interior = 0;
  for (let y = 1; y < H; y++) interior += rowDiff(y - 1, y);
  interior /= H - 1;
  return { seam: rowDiff(H - 1, 0), interior };
}

describe('paint', () => {
  test('every preset paints valid, correctly sized maps and material params', () => {
    for (const preset of ['procedural', 'explorer', ...fishPresets.map(p => p.id)]) {
      const ctx = paint(`Paint ${preset}`, preset);
      expectValidPaint(ctx);
      const body = ctx.materials[MATERIAL.body];
      expect(body.maps).toMatchObject({ albedo: TEXTURE.bodyAlbedo, orm: TEXTURE.bodyOrm, iridescence: TEXTURE.bodyIridescence, ink: TEXTURE.bodyInk });
      expect(body.params.color).toBe('#ffffff');
      expect(ctx.materials[MATERIAL.eye].maps.albedo).toBe(TEXTURE.eyeIris);
      expect(ctx.materials[MATERIAL.cornea].params.transmission).toBe(1);
      const info = ctx.shared.extra[PAINT_INFO] as PaintInfo;
      expect(info.ink.body).toBe(TEXTURE.bodyInk);
    }
  }, 60000);

  test('every palette family × pigment pattern paints', () => {
    for (const family of paletteFamilies) for (const pattern of pigmentPatterns) {
      const ctx = paint('Palette grid', 'procedural', { genes: { 'palette.family': family.id, 'pigment.pattern': pattern.id, 'pigment.fins': 1 } });
      expectValidPaint(ctx);
    }
  }, 120000);

  test('every marking trait paints, including the legacy ids and the ocellus', () => {
    for (const marking of bodyMarkings) for (const ocellus of [0, 1]) {
      const seed = `Marking ${marking.id}`;
      const ctx = paint(seed, 'explorer', { params: { pattern_type: marking.id, has_ocellus: ocellus } });
      expectValidPaint(ctx);
      if (marking.id >= 5 && marking.id !== 8) {
        const strokes = strokeGroups(ctx.fish, ctx.spec);
        expect(strokes.markings.length).toBeGreaterThan(0);
        const raster = markingRaster(ctx.params, ctx.spec, strokes, 0.6)!.dark;
        expect(raster.data.reduce((a, b) => Math.max(a, b), 0)).toBeGreaterThan(0.5);
      }
    }
  }, 60000);

  test('marking strokes are recovered from the drawing and nothing else', () => {
    const none = paint('Plain', 'explorer', { params: { pattern_type: 0, has_ocellus: 0, lateral_line_type: 0 } });
    expect(strokeGroups(none.fish, none.spec).markings.length).toBe(0);
    const lateral = paint('Plain', 'explorer', { params: { pattern_type: 0, has_ocellus: 0, lateral_line_type: 1 } });
    const g = strokeGroups(lateral.fish, lateral.spec);
    expect(g.markings.length).toBe(0);
    expect(g.lateral.length).toBeGreaterThan(5);
  });

  test('the ocellus is dark on both flanks', () => {
    const ctx = paint('Foureye', 'butterflyfish');
    const oc = ctx.spec.ocellus!;
    expect(oc).toBeDefined();
    const albedo = tex(ctx, TEXTURE.bodyAlbedo);
    for (const flank of [1, -1] as const) {
      const c = ctx.body.fromSide(oc.center[0], oc.center[1], flank);
      const ring = ctx.body.fromSide(oc.center[0], oc.center[1] - oc.radius * 0.85, flank);
      const centre = lum(texel(albedo, c.s, c.theta / (2 * Math.PI)));
      const pale = lum(texel(albedo, ring.s, ring.theta / (2 * Math.PI)));
      expect(centre).toBeLessThan(0.08);
      expect(pale).toBeGreaterThan(centre * 3);
    }
  });

  test('is deterministic and seed-dependent', () => {
    const a = hashTextures(paint('Same seed', 'lionfish'));
    expect(hashTextures(paint('Same seed', 'lionfish'))).toBe(a);
    expect(hashTextures(paint('Other seed', 'lionfish'))).not.toBe(a);
  });

  test('maps are continuous across the v seam', () => {
    for (const [preset, genes] of [['lionfish', {}], ['moray', {}], ['pike', {}], ['procedural', { 'pigment.pattern': 2 }], ['procedural', { 'pigment.pattern': 6, 'speckle.on': 1 }]] as const) {
      const ctx = paint(`Seam ${preset}`, preset, { genes });
      for (const key of [TEXTURE.bodyAlbedo, TEXTURE.bodyOrm, TEXTURE.bodyIridescence]) {
        const { seam, interior } = seamRatio(tex(ctx, key));
        if (seam > interior * 3 + 1.5) throw new Error(`${preset} ${key}: seam ${seam.toFixed(2)} vs interior ${interior.toFixed(2)}`);
      }
    }
  }, 30000);

  test('colour genes change the maps', () => {
    const seed = 'Gene effects';
    const base = { 'pigment.pattern': 0, 'eyeBar.on': 0, 'speckle.on': 0, 'blush.on': 0 };
    const flank = (ctx: BuildContext) => meanColour(tex(ctx, TEXTURE.bodyAlbedo), 0.35, 0.75, 0.2, 0.3);
    const back = (ctx: BuildContext) => lum(meanColour(tex(ctx, TEXTURE.bodyAlbedo), 0.35, 0.75, 0.98, 1.02));
    const belly = (ctx: BuildContext) => lum(meanColour(tex(ctx, TEXTURE.bodyAlbedo), 0.35, 0.75, 0.48, 0.52));
    // Palette family moves the hue.
    const silver = flank(paint(seed, 'procedural', { genes: { ...base, 'palette.family': 0 } }));
    const ember = flank(paint(seed, 'procedural', { genes: { ...base, 'palette.family': 3 } }));
    expect(ember[0] - ember[2]).toBeGreaterThan(silver[0] - silver[2] + 0.05);
    // Countershading: a dark back over a pale belly, stronger with the gene.
    const weak = paint(seed, 'procedural', { genes: { ...base, 'countershade.strength': 0, 'style.contrast': 0 } });
    const strong = paint(seed, 'procedural', { genes: { ...base, 'countershade.strength': 1, 'style.contrast': 1 } });
    expect(back(strong)).toBeLessThan(back(weak) * 0.8);
    expect(belly(strong)).toBeGreaterThan(back(strong) * 1.5);
    // Sheen raises the iridescence map.
    const meanR = (t: TextureMap) => { let s = 0; for (let i = 0; i < t.data.length; i += 4) s += t.data[i]; return s / (t.data.length / 4); };
    const dull = paint(seed, 'procedural', { genes: { ...base, 'sheen.on': 0 } });
    const shiny = paint(seed, 'procedural', { genes: { ...base, 'sheen.on': 1, 'sheen.strength': 1 } });
    expect(meanR(tex(shiny, TEXTURE.bodyIridescence))).toBeGreaterThan(meanR(tex(dull, TEXTURE.bodyIridescence)) + 3);
    // A pattern darkens the flank.
    const plain = lum(flank(paint(seed, 'procedural', { genes: { ...base, 'pigment.pattern': 0 } })));
    const spotted = lum(flank(paint(seed, 'procedural', { genes: { ...base, 'pigment.pattern': 4, 'pigment.coverage': 0.8, 'pigment.dorsal': 0 } })));
    expect(spotted).toBeLessThan(plain * 0.92);
    // Wetness: glossier skin and a stronger clear-coat.
    const meanG = (t: TextureMap) => { let s = 0; for (let i = 1; i < t.data.length; i += 4) s += t.data[i]; return s / (t.data.length / 4); };
    const dry = paint(seed, 'procedural', { genes: base, form: { 'skin.wetness': 0 } });
    const wet = paint(seed, 'procedural', { genes: base, form: { 'skin.wetness': 1 } });
    expect(meanG(tex(wet, TEXTURE.bodyOrm))).toBeLessThan(meanG(tex(dry, TEXTURE.bodyOrm)) - 10);
    expect(wet.materials[MATERIAL.body].params.clearcoat).toBeGreaterThan(dry.materials[MATERIAL.body].params.clearcoat);
    // Fin margins and iris colour.
    const noMargin = paint(seed, 'procedural', { genes: { ...base, 'fins.margin': 0 } });
    const margin = paint(seed, 'procedural', { genes: { ...base, 'fins.margin': 2 } });
    expect(hashTextures(noMargin)).not.toBe(hashTextures(margin));
    const gold = texel(tex(paint(seed, 'procedural', { genes: { 'eye.iris': 0 }, form: { 'pupil.size': 0.4, 'pupil.stretch': 0 } }), TEXTURE.eyeIris), 0.5, 0.15);
    const red = texel(tex(paint(seed, 'procedural', { genes: { 'eye.iris': 3 }, form: { 'pupil.size': 0.4, 'pupil.stretch': 0 } }), TEXTURE.eyeIris), 0.5, 0.15);
    expect(gold[1]).toBeGreaterThan(red[1]);
  }, 60000);

  test('presets keep their signature colouring', () => {
    // Lionfish: red, barred around the body.
    const lion = paint('Signature', 'lionfish');
    const la = tex(lion, TEXTURE.bodyAlbedo);
    const lc = meanColour(la, 0.25, 0.85, 0.0, 0.5);
    expect(lc[0]).toBeGreaterThan(lc[1] * 1.3);
    expect(lc[0]).toBeGreaterThan(lc[2] * 1.8);
    let crossings = 0, prev: boolean | null = null;
    const row = (u: number) => lum(texel(la, u, 0.22));
    let mean = 0;
    for (let u = 0.2; u < 0.9; u += 0.004) mean += row(u) / 175;
    for (let u = 0.2; u < 0.9; u += 0.004) { const dark = row(u) < mean; if (prev !== null && dark !== prev) crossings++; prev = dark; }
    expect(crossings).toBeGreaterThanOrEqual(8);
    // Butterflyfish: yellow, with a dark bar through the eye on both sides.
    const bf = paint('Signature', 'butterflyfish');
    const ba = tex(bf, TEXTURE.bodyAlbedo);
    const yc = meanColour(ba, 0.4, 0.6, 0.12, 0.2);
    expect(yc[0]).toBeGreaterThan(yc[2] + 0.2);
    expect(yc[1]).toBeGreaterThan(yc[2] + 0.15);
    const eye = bf.spec.head.eye;
    for (const flank of [1, -1] as const) {
      const p = bf.body.fromSide(eye.x, eye.y - eye.r * 1.6, flank);
      // (Phase D: the flank's mean now includes scale-pocket shading.)
      expect(lum(texel(ba, p.s, p.theta / (2 * Math.PI)))).toBeLessThan(lum(yc) * 0.3);
    }
    // Tuna: a blue back over a pale, iridescent silver flank.
    const tuna = paint('Signature', 'tuna');
    const tb = meanColour(tex(tuna, TEXTURE.bodyAlbedo), 0.3, 0.8, 0.98, 1.02);
    expect(tb[2]).toBeGreaterThan(tb[0] * 1.2);
    const tbelly = meanColour(tex(tuna, TEXTURE.bodyAlbedo), 0.3, 0.8, 0.45, 0.55);
    expect(lum(tbelly)).toBeGreaterThan(lum(tb) * 2);
    expect(tuna.materials[MATERIAL.body].params.iridescence).toBe(1);
    // Pike: green.
    const pk = meanColour(tex(paint('Signature', 'pike'), TEXTURE.bodyAlbedo), 0.3, 0.8, 0.9, 1.1);
    expect(pk[1]).toBeGreaterThan(pk[2]);
    expect(pk[1]).toBeGreaterThan(pk[0] * 0.95);
  }, 30000);

  test('surface fields feed occlusion, roughness and scale edges when present', () => {
    const plain = paint('Surface', 'gar');
    const withFields = paint('Surface', 'gar', {
      setup: ctx => {
        const [W, H] = ctx.detail.bodyTexture;
        // Deliberately another size: paint resamples.
        const cavity = createField(W / 2, H / 2, 0.25);
        const scaleEdge = createField(W, H, 1);
        ctx.shared.surface.body = { cavity, scaleEdge, roughness: createField(W, H, 0.5) };
      },
    });
    const orm = tex(withFields, TEXTURE.bodyOrm).data, orm0 = tex(plain, TEXTURE.bodyOrm).data;
    expect(orm[0]).toBe(Math.round(0.25 * 255));
    expect(orm0[0]).toBe(255);
    expect(orm[1]).toBeGreaterThan(orm0[1]);
    expect(tex(withFields, TEXTURE.bodyAlbedo).data[1]).toBeLessThan(tex(plain, TEXTURE.bodyAlbedo).data[1]);
  });

  test('fins: rays are more opaque than membrane, margins sit on the free edge', () => {
    // Full detail: the preview atlas (256²) is too coarse to resolve single rays.
    const ctx = paint('Fins', 'procedural', { genes: { 'fins.margin': 1, 'fins.marginWidth': 4, 'pigment.fins': 0 }, detail: 'full' });
    const T = ctx.detail.finTexture;
    const tr = tex(ctx, TEXTURE.finTransmission).data, al = tex(ctx, TEXTURE.finAlbedo).data;
    const entry = ctx.finAtlas.find(e => e.fin.rays.length >= 6 && e.fin.texture === 'soft')!;
    expect(entry).toBeDefined();
    const at = (lu: number, lv: number) => {
      const x = Math.floor((entry.rect.u0 + lu * (entry.rect.u1 - entry.rect.u0)) * T), y = Math.floor((entry.rect.v0 + lv * (entry.rect.v1 - entry.rect.v0)) * T);
      return (y * T + x) * 4;
    };
    const roots = entry.fin.rays.map(r => r[0]);
    const cum = [0];
    for (let i = 1; i < roots.length; i++) cum.push(cum[i - 1] + Math.hypot(roots[i][0] - roots[i - 1][0], roots[i][1] - roots[i - 1][1]));
    const us = cum.map(c => c / cum[cum.length - 1]);
    const onRay = at(us[2], 0.5), between = at((us[2] + us[3]) / 2, 0.5);
    expect(tr[onRay]).toBeLessThan(tr[between]);
    expect(tr[onRay + 1]).toBeGreaterThan(tr[between + 1]);
    const tip = at((us[2] + us[3]) / 2, 0.995), mid = at((us[2] + us[3]) / 2, 0.5);
    expect(al[tip] + al[tip + 1]).toBeLessThan(al[mid] + al[mid + 1] - 40);
  });

  test('resolveGenes fills missing genes like the 2D plan', () => {
    const pg = resolveGenes({});
    for (const group of ['palette', 'style', 'countershade', 'pigment', 'eyeBar', 'fins', 'eye', 'speckle', 'sheen', 'blush', 'ground']) {
      expect(Object.values(pg.g[group]).every(Number.isFinite)).toBe(true);
    }
  });

  test('preview paint is fast and full detail is reasonable', () => {
    const seed = 'Timing';
    paint(seed, 'lionfish');
    let t = performance.now();
    const preview = paint(seed, 'lionfish');
    const previewMs = (preview.shared.extra[PAINT_INFO] as PaintInfo).ms;
    expect(previewMs).toBeLessThan(400);
    t = performance.now();
    const full = paint(seed, 'lionfish', { detail: 'full' });
    expect(tex(full, TEXTURE.bodyAlbedo).width).toBe(2048);
    expect((full.shared.extra[PAINT_INFO] as PaintInfo).ms).toBeLessThan(5000);
    void t;
  }, 30000);
});
