/** The BuildContext implementation shared by every build module. */
import type { FinSpec } from '../fishdraw.ts';
import { hash, stream, valueNoise, type Noise, type Random } from '../colour/random.ts';
import type { Body3D } from './frame3d.ts';
import {
  MATERIAL, type BuildContext, type BuildInput, type BuildOptions, type DetailSettings, type FinAtlasEntry,
  type FormGenes, type GeneratedFish, type MapSlot, type MaterialDef, type MaterialParams, type ModelPart, type TextureMap,
} from './types.ts';

export const DETAIL: Record<BuildOptions['detail'], DetailSettings> = {
  preview: { stations: 96, around: 64, bodyTexture: [384, 192], finTexture: 256, finRaySamples: 12, tubeSegments: 6, sphereSegments: 16 },
  full: { stations: 256, around: 128, bodyTexture: [2048, 1024], finTexture: 1024, finRaySamples: 32, tubeSegments: 12, sphereSegments: 40 },
};

const BASE: MaterialParams = { roughness: 0.5, metalness: 0, clearcoat: 0, transmission: 0, iridescence: 0, ior: 1.4, thickness: 0 };

/** Neutral starting materials; paint/ replaces params and adds maps. */
export function defaultMaterials(form: FormGenes): Record<string, MaterialDef> {
  const wet = form['skin.wetness'] ?? 0.5;
  const m = (key: string, params: Partial<MaterialParams>): MaterialDef => ({ key, maps: {}, params: { ...BASE, ...params } });
  return {
    [MATERIAL.body]: m(MATERIAL.body, { roughness: 0.45, clearcoat: wet, color: '#9c9a88' }),
    [MATERIAL.fin]: m(MATERIAL.fin, { roughness: 0.5, clearcoat: wet * 0.3, transmission: 0.35, thickness: 0.5, color: '#b9b09e' }),
    [MATERIAL.eye]: m(MATERIAL.eye, { roughness: 0.3, color: '#c9b77a' }),
    [MATERIAL.pupil]: m(MATERIAL.pupil, { roughness: 0.2, color: '#080808' }),
    [MATERIAL.cornea]: m(MATERIAL.cornea, { roughness: 0.02, clearcoat: 1, transmission: 1, ior: 1.376, thickness: 0.5, color: '#ffffff' }),
    [MATERIAL.tooth]: m(MATERIAL.tooth, { roughness: 0.35, color: '#efe8d8' }),
    [MATERIAL.mouth]: m(MATERIAL.mouth, { roughness: 0.7, color: '#3a1a1a' }),
    [MATERIAL.barbel]: m(MATERIAL.barbel, { roughness: 0.5, clearcoat: wet * 0.5, color: '#8a8070' }),
  };
}

/** Equal cells in a near-square grid, a 1/64 gutter around each, in spec.fins order. */
export function finAtlas(fins: readonly FinSpec[]): FinAtlasEntry[] {
  const n = fins.length;
  if (!n) return [];
  const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
  const pad = 1 / 64;
  return fins.map((fin, index) => {
    const cx = index % cols, cy = Math.floor(index / cols);
    return {
      index, fin,
      rect: { u0: cx / cols + pad / cols, v0: cy / rows + pad / rows, u1: (cx + 1) / cols - pad / cols, v1: (cy + 1) / rows - pad / rows },
    };
  });
}

export function createContext(input: BuildInput, options: BuildOptions, fish: GeneratedFish, form: FormGenes, body: Body3D): BuildContext {
  const randoms = new Map<string, Random>();
  const noises = new Map<string, Noise>();
  const parts: ModelPart[] = [];
  const textures: Record<string, TextureMap> = {};
  const materials = defaultMaterials(form);
  const ctx: BuildContext = {
    input, options, detail: DETAIL[options.detail], seed: input.seed, params: input.params, genes: input.genes,
    form, spec: body.spec, fish, body, finAtlas: finAtlas(body.spec.fins),
    parts, textures, materials,
    shared: { surface: {}, extra: {} },
    random(channel) {
      let r = randoms.get(channel);
      if (!r) { r = stream(input.seed, `3d:${channel}`); randoms.set(channel, r); }
      return r;
    },
    noise(channel) {
      let n = noises.get(channel);
      if (!n) { n = valueNoise(hash(`${input.seed}\u00003d:noise:${channel}`)); noises.set(channel, n); }
      return n;
    },
    addPart(part) { parts.push(part); },
    addTexture(key, map) {
      if (key in textures) throw new Error(`Texture already exists: ${key}`);
      if (map.data.length !== map.width * map.height * 4) throw new Error(`Texture ${key} has the wrong size.`);
      textures[key] = map;
    },
    material(key) {
      return materials[key] ??= { key, maps: {}, params: { ...BASE } };
    },
    setMap(material: string, slot: MapSlot, textureKey: string, map?: TextureMap) {
      if (map) ctx.addTexture(textureKey, map);
      ctx.material(material).maps[slot] = textureKey;
    },
  };
  return ctx;
}
