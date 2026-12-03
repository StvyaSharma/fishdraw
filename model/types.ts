/** The 3D model's data types (docs/3d-plan.md §10). Plain TypeScript: no 3D
 * library is imported anywhere under model/ (plan §0.3). */
import type { FishParams, FishSpec, FinSpec, generate } from '../fishdraw.ts';
import type { Genes } from '../colour/types.ts';
import type { Noise, Random } from '../colour/random.ts';
import type { Body3D } from './frame3d.ts';
import type { Field } from './raster.ts';

export type Vec3 = [number, number, number];

/** Indexed triangle mesh. Winding is counter-clockwise seen from outside.
 * `tangents` are xyzw: w is the handedness, so that
 * `bitangent = w · cross(normal, tangent.xyz)` points along +uv.y (+v). */
export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  tangents?: Float32Array;
  indices: Uint32Array;
  /** The section of the body a vertex swims with: `Body3D.axial(X)`, 0 at the
   * snout tip and 1 at the peduncle's end (the caudal fin goes above 1). Parts
   * that stand free of the body (paired fins, barbels) go with their root. */
  axial: Float32Array;
}

export type PartGroup = 'body' | 'head' | 'eye' | 'fin' | 'tooth' | 'barbel' | 'scute' | 'mouth';

/** A key into `FishModel.materials`. */
export type MaterialRef = string;

export interface ModelPart {
  name: string;
  group: PartGroup;
  mesh: MeshData;
  material: MaterialRef;
  /** The −Z copy of a paired part (already mirrored in `mesh`). */
  mirrored?: boolean;
  /** A pectoral fin (membrane or rays): paddles about `FishModel.rig.pectoral`. */
  role?: 'pectoral';
}

/** RGBA8 pixels, row-major. Row 0 is v ≈ 0 (see raster.ts for the convention). */
export interface TextureMap {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  colorSpace: 'srgb' | 'linear';
}

export type MapSlot = 'albedo' | 'normal' | 'orm' | 'iridescence' | 'coat' | 'transmission' | 'ink';

export interface MaterialParams {
  roughness: number;
  metalness: number;
  clearcoat: number;
  /** Default 0.3. */
  clearcoatRoughness?: number;
  transmission: number;
  iridescence: number;
  ior: number;
  thickness: number;
  /** CSS hex colour used when there is no albedo map (and as a tint otherwise). */
  color?: string;
}

export interface MaterialDef {
  key: string;
  /** Slot → key into `FishModel.textures`. */
  maps: Partial<Record<MapSlot, string>>;
  params: MaterialParams;
}

/** Form genes: flat numbers keyed `group.gene` (plan §4), e.g. `section.compression`.
 * After `normalizeForm` every key in `formGeneGroups()` is present and in range. */
export type FormGenes = Genes;

export const motionModes = ['anguilliform', 'subcarangiform', 'carangiform', 'thunniform', 'labriform'] as const;
export type MotionMode = (typeof motionModes)[number];

/** How the model swims: a wave travelling down the midline (`midline` in
 * motion.ts) with `z = A(a)·sin(k·a − ωt)`, where `a` is the vertex `axial`
 * value, `A(a) = axialLength · (head + (tail − head)·a^exponent)`,
 * `k = 2π / wavelength`, `ω = 2π · frequency`. */
export interface MotionSpec {
  mode: MotionMode;
  /** Tail beats per second. */
  frequency: number;
  /** Body wave length in axial units (body lengths). */
  wavelength: number;
  /** Lateral amplitude as a fraction of body length at the snout and at the tail. */
  envelope: { head: number; tail: number; exponent: number };
  /** World X of axial 0, and world length of one axial unit. */
  axialOrigin: number;
  axialLength: number;
  /** Pectoral paddling (radians either way). */
  pectoralFlap: number;
}

export interface FishModel {
  seed: string;
  parts: ModelPart[];
  textures: Record<string, TextureMap>;
  materials: Record<string, MaterialDef>;
  bounds: { min: Vec3; max: Vec3 };
  motion: MotionSpec;
  form: FormGenes;
  /** The root of the +Z pectoral fin (the far one mirrors it), if there is one. */
  rig: { pectoral?: Vec3 };
}

/** The 2D result `build` reads its `FishSpec` from. */
export type GeneratedFish = ReturnType<typeof generate>;

export interface BuildInput {
  seed: string;
  /** Complete line-work parameters (e.g. from `parameters_for_preset`). */
  params: FishParams;
  /** Colour genes. */
  genes: Genes;
  /** Form genes; missing keys are filled from `formGenes(seed, params)`. */
  form: Partial<FormGenes>;
  /** A `generate(seed, params)` result to reuse instead of regenerating. */
  fish?: GeneratedFish;
}

export interface BuildOptions {
  detail: 'preview' | 'full';
}

/** Resolution choices derived from `BuildOptions.detail`. */
export interface DetailSettings {
  /** Body loft stations along s (plan §5: 96 preview, 256 full). */
  stations: number;
  /** Body loft vertices around the girth. */
  around: number;
  /** Body texture size in texels (u along the body, v around). */
  bodyTexture: [number, number];
  /** Fin atlas texture size (square). */
  finTexture: number;
  /** Samples along each fin ray. */
  finRaySamples: number;
  /** Segments around tubes (barbels, rays, teeth). */
  tubeSegments: number;
  /** Segments around/along spheres (eyes). */
  sphereSegments: number;
}

/** A fin's rectangle in the shared fin texture atlas, allocated by build.ts
 * before any module runs so fins.ts (UVs) and paint/ (pixels) agree.
 * Local fin coordinates: `u` 0..1 along the base, `v` 0..1 base → tip;
 * atlas uv = (u0 + u·(u1−u0), v0 + v·(v1−v0)). Mirrored paired fins share it. */
export interface FinAtlasEntry {
  /** Index into `spec.fins`. */
  index: number;
  fin: FinSpec;
  rect: { u0: number; v0: number; u1: number; v1: number };
}

/** UV-space fields surface/ hands to paint/ (all at `detail.bodyTexture` or
 * `detail.finTexture` resolution, 0..1 unless stated). */
export interface SurfaceFields {
  /** Relief height in world units. */
  height?: Field;
  /** Ambient occlusion / cavity, 1 = open, 0 = fully occluded. */
  cavity?: Field;
  /** Roughness of the dry, unpigmented skin (body) or a modulation −1..1 (fins). */
  roughness?: Field;
  /** 1 on scale/plate edges, for paint. */
  scaleEdge?: Field;
  /** Clear coat of the skin (body only). */
  coat?: Field;
  /** A random value per scale, 0.5 on bare skin (body only). */
  scaleId?: Field;
}

/** Cross-module hand-offs. Each field has one writer; readers must cope with
 * it being absent (modules are written and may run independently). */
export interface SharedOutputs {
  /** The +Z pectoral's root (fins → the viewer's rig). */
  pectoralRoot?: Vec3;
  /** Written by surface/, read by paint/. */
  surface: { body?: SurfaceFields; fins?: SurfaceFields };
  /** Free-form extras; key by module name, e.g. `extra['head.eyes']`. Note new
   * keys in docs/3d-plan.md §16. */
  extra: Record<string, unknown>;
}

/** Everything a build module gets. Modules only add to the accumulators via
 * the methods; they never replace another module's parts, textures or materials
 * (except materials' maps/params, which paint/ owns). */
export interface BuildContext {
  readonly input: BuildInput;
  readonly options: BuildOptions;
  readonly detail: DetailSettings;
  readonly seed: string;
  readonly params: FishParams;
  /** Colour genes. */
  readonly genes: Genes;
  /** Complete, clamped form genes. */
  readonly form: FormGenes;
  readonly spec: FishSpec;
  /** The full 2D result (polylines, tags, framed anatomy, spec). */
  readonly fish: GeneratedFish;
  readonly body: Body3D;
  readonly finAtlas: readonly FinAtlasEntry[];
  /** The seeded stream `stream(seed, '3d:' + channel)`; the same instance for
   * repeated calls. Use your module's name as the channel prefix, e.g. 'fins:rays'. */
  random(channel: string): Random;
  /** Seeded value noise for `channel`, independent of every other channel. */
  noise(channel: string): Noise;
  readonly parts: ModelPart[];
  readonly textures: Record<string, TextureMap>;
  readonly materials: Record<string, MaterialDef>;
  readonly shared: SharedOutputs;
  addPart(part: ModelPart): void;
  /** Adds a texture; throws if the key is taken. */
  addTexture(key: string, map: TextureMap): void;
  /** The material for `key`, created with defaults if missing. */
  material(key: MaterialRef): MaterialDef;
  /** Adds `map` as texture `textureKey` (if given) and links it to `slot` of `material`. */
  setMap(material: MaterialRef, slot: MapSlot, textureKey: string, map?: TextureMap): void;
}

/** A build stage: body.ts, head.ts, fins.ts, surface/, paint/. */
export type BuildModule = (ctx: BuildContext) => void;

/** Well-known material keys. build.ts creates them with neutral defaults. */
export const MATERIAL = {
  body: 'body', fin: 'fin', eye: 'eye', pupil: 'pupil', cornea: 'cornea',
  tooth: 'tooth', mouth: 'mouth', barbel: 'barbel',
} as const;

/** Well-known texture keys, so modules agree without importing each other. */
export const TEXTURE = {
  bodyAlbedo: 'body.albedo', bodyNormal: 'body.normal', bodyOrm: 'body.orm',
  bodyIridescence: 'body.iridescence', bodyInk: 'body.ink', bodyCoat: 'body.coat',
  finAlbedo: 'fin.albedo', finNormal: 'fin.normal', finOrm: 'fin.orm', finTransmission: 'fin.transmission',
  eyeIris: 'eye.iris',
} as const;
