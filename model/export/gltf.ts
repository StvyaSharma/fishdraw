/** A minimal glTF 2.0 binary (GLB) writer for `FishModel` — no three.js, no
 * WebGL, so it runs in Bun (CLI, tests) and in the browser worker alike.
 *
 * Layout: one mesh (one triangle primitive) per model part; nodes
 * `fish → group (body, head, eye, fin, …) → part`; PBR metallic-roughness
 * materials with embedded PNG textures and the KHR material extensions the
 * model actually uses.
 *
 * UV convention: model textures store row 0 at v ≈ 0 (raster.ts), and glTF puts
 * texcoord (0, 0) at the first (top) row of the image. PNG rows are written in
 * buffer order, so model UVs and pixels go out unchanged — the image and v are
 * both "flipped" relative to OpenGL, which is the identity (docs/3d-plan.md §16).
 */
import { type FishModel, type MaterialDef, type ModelPart, type PartGroup, type TextureMap } from '../types.ts';
import { encodePNG, encodePNGSync } from './png.ts';

export interface GLBOptions {
  /** Scale applied on the root node: model units → metres. The default 0.001
   * reads one construction unit as a millimetre (a ~0.4 m fish). */
  unitScale?: number;
}

const ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963;
const FLOAT = 5126, UNSIGNED_INT = 5125;
const LINEAR = 9729, LINEAR_MIPMAP_LINEAR = 9987, CLAMP = 33071, REPEAT = 10497;
const GLB_MAGIC = 0x46546c67, CHUNK_JSON = 0x4e4f534a, CHUNK_BIN = 0x004e4942;

const GROUP_ORDER: readonly PartGroup[] = ['body', 'head', 'eye', 'mouth', 'tooth', 'barbel', 'fin', 'scute'];

/** Parts that can be exported (non-empty triangle meshes). */
export function exportableParts(model: FishModel): ModelPart[] {
  return model.parts.filter(p => p.mesh.positions.length >= 9 && p.mesh.indices.length >= 3);
}

/** Texture keys a glTF material slot can carry (ink has no glTF equivalent). */
const GLTF_SLOTS = ['albedo', 'normal', 'orm', 'iridescence', 'coat', 'transmission'] as const;

/** The textures the exported materials reference, in first-use order. */
export function referencedTextures(model: FishModel): string[] {
  const keys: string[] = [];
  const used = new Set(exportableParts(model).map(p => p.material));
  for (const key of used) {
    const mat = model.materials[key];
    if (!mat) continue;
    for (const slot of GLTF_SLOTS) {
      const tex = mat.maps[slot];
      if (tex && model.textures[tex] && !keys.includes(tex)) keys.push(tex);
    }
  }
  return keys;
}

/** '#rgb' / '#rrggbb' → linear-light RGB (glTF factors are linear). */
export function hexToLinearRGB(hex: string | undefined): [number, number, number] {
  if (!hex) return [1, 1, 1];
  let h = hex.replace('#', '').trim();
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (!/^[0-9a-f]{6}/i.test(h) || !Number.isFinite(n)) return [1, 1, 1];
  const lin = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255)].map(round6) as [number, number, number];
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
const clamp01 = (x: number) => Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0));

function hasTransparency(map: TextureMap | undefined): boolean {
  if (!map) return false;
  for (let i = 3; i < map.data.length; i += 4) if (map.data[i] < 255) return true;
  return false;
}

/** Growing binary buffer whose every view starts on a 4-byte boundary. */
class BinWriter {
  private chunks: Uint8Array[] = [];
  length = 0;
  push(bytes: Uint8Array): number {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) { this.chunks.push(new Uint8Array(pad)); this.length += pad; }
    const offset = this.length;
    this.chunks.push(bytes);
    this.length += bytes.length;
    return offset;
  }
  bytes(): Uint8Array {
    const total = this.length + ((4 - (this.length % 4)) % 4);
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of this.chunks) { out.set(c, o); o += c.length; }
    return out;
  }
}

const asBytes = (a: Float32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/** Assembles the GLB from already-encoded PNG images (keyed by texture key). */
export function assembleGLB(model: FishModel, images: ReadonlyMap<string, Uint8Array>, options: GLBOptions = {}): Uint8Array {
  const parts = exportableParts(model);
  const bin = new BinWriter();
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const extensionsUsed = new Set<string>();

  const view = (bytes: Uint8Array, target?: number) => {
    const byteOffset = bin.push(bytes);
    bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    return bufferViews.length - 1;
  };
  const accessor = (data: Float32Array | Uint32Array, type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4', target: number, minMax = false) => {
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    const acc: Record<string, unknown> = {
      bufferView: view(asBytes(data), target), componentType: data instanceof Uint32Array ? UNSIGNED_INT : FLOAT,
      count: data.length / size, type,
    };
    if (minMax) {
      const min = new Array(size).fill(Infinity), max = new Array(size).fill(-Infinity);
      for (let i = 0; i < data.length; i++) {
        const c = i % size;
        if (data[i] < min[c]) min[c] = data[i];
        if (data[i] > max[c]) max[c] = data[i];
      }
      acc.min = min; acc.max = max;
    }
    accessors.push(acc);
    return accessors.length - 1;
  };

  // Images, samplers and textures.
  const textureKeys = referencedTextures(model).filter(k => images.has(k));
  const gltfImages: Record<string, unknown>[] = [];
  const textures: Record<string, unknown>[] = [];
  const samplers = [
    // Body maps wrap around the girth (v) and clamp along the body (u).
    { magFilter: LINEAR, minFilter: LINEAR_MIPMAP_LINEAR, wrapS: CLAMP, wrapT: REPEAT },
    { magFilter: LINEAR, minFilter: LINEAR_MIPMAP_LINEAR, wrapS: CLAMP, wrapT: CLAMP },
  ];
  const textureIndex = new Map<string, number>();
  for (const key of textureKeys) {
    gltfImages.push({ name: key, mimeType: 'image/png', bufferView: view(images.get(key)!) });
    textures.push({ name: key, source: gltfImages.length - 1, sampler: key.startsWith('body.') ? 0 : 1 });
    textureIndex.set(key, textures.length - 1);
  }

  // Materials (only those parts use).
  const finMaterials = new Set(parts.filter(p => p.group === 'fin').map(p => p.material));
  const materialIndex = new Map<string, number>();
  const materials: Record<string, unknown>[] = [];
  for (const part of parts) {
    if (materialIndex.has(part.material)) continue;
    const def: MaterialDef = model.materials[part.material] ?? { key: part.material, maps: {}, params: { roughness: 0.5, metalness: 0, clearcoat: 0, transmission: 0, iridescence: 0, ior: 1.5, thickness: 0 } };
    materials.push(materialJSON(def, model, textureIndex, finMaterials.has(part.material), extensionsUsed));
    materialIndex.set(part.material, materials.length - 1);
  }

  // Meshes and nodes.
  const meshes: Record<string, unknown>[] = [];
  const nodes: Record<string, unknown>[] = [{ name: `fish ${model.seed}`, children: [] as number[] }];
  const groupNodes = new Map<PartGroup, number>();
  const groups = [...new Set(parts.map(p => p.group))].sort((a, b) => GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b));
  for (const group of groups) {
    nodes.push({ name: group, children: [] as number[] });
    groupNodes.set(group, nodes.length - 1);
    (nodes[0].children as number[]).push(nodes.length - 1);
  }
  for (const part of parts) {
    const m = part.mesh;
    const attributes: Record<string, number> = {
      POSITION: accessor(m.positions, 'VEC3', ARRAY_BUFFER, true),
      NORMAL: accessor(m.normals, 'VEC3', ARRAY_BUFFER),
      TEXCOORD_0: accessor(m.uvs, 'VEC2', ARRAY_BUFFER),
    };
    if (m.tangents) attributes.TANGENT = accessor(m.tangents, 'VEC4', ARRAY_BUFFER);
    attributes._AXIAL = accessor(m.axial, 'SCALAR', ARRAY_BUFFER);
    const indices = accessor(m.indices, 'SCALAR', ELEMENT_ARRAY_BUFFER);
    meshes.push({ name: part.name, primitives: [{ attributes, indices, material: materialIndex.get(part.material), mode: 4 }] });
    nodes.push({ name: part.name, mesh: meshes.length - 1, ...(part.mirrored ? { extras: { mirrored: true } } : {}) });
    (nodes[groupNodes.get(part.group)!].children as number[]).push(nodes.length - 1);
  }
  const scale = options.unitScale ?? 0.001;
  if (scale !== 1) nodes[0].scale = [scale, scale, scale];

  const binBytes = bin.bytes();
  const gltf: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'fishdraw' },
    ...(extensionsUsed.size ? { extensionsUsed: [...extensionsUsed].sort() } : {}),
    scene: 0,
    scenes: [{
      name: model.seed, nodes: [0],
      extras: { seed: model.seed, units: 'fishdraw construction units (×unitScale → metres)', motion: model.motion, form: model.form },
    }],
    nodes,
    ...(meshes.length ? { meshes } : {}),
    ...(materials.length ? { materials } : {}),
    ...(textures.length ? { textures, images: gltfImages, samplers } : {}),
    ...(accessors.length ? { accessors } : {}),
    ...(bufferViews.length ? { bufferViews } : {}),
    ...(binBytes.length ? { buffers: [{ byteLength: binBytes.length }] } : {}),
  };
  return glbContainer(JSON.stringify(gltf), binBytes);
}

function materialJSON(def: MaterialDef, model: FishModel, textureIndex: Map<string, number>, isFin: boolean, used: Set<string>): Record<string, unknown> {
  const p = def.params;
  const tex = (slot: keyof MaterialDef['maps']) => {
    const key = def.maps[slot];
    return key !== undefined ? textureIndex.get(key) : undefined;
  };
  const albedo = tex('albedo'), normal = tex('normal'), orm = tex('orm');
  const iridescence = tex('iridescence'), transmissionMap = tex('transmission');
  const pbr: Record<string, unknown> = {
    baseColorFactor: [...hexToLinearRGB(p.color), 1],
    metallicFactor: round6(clamp01(p.metalness)),
    roughnessFactor: round6(clamp01(p.roughness)),
  };
  if (albedo !== undefined) pbr.baseColorTexture = { index: albedo };
  if (orm !== undefined) pbr.metallicRoughnessTexture = { index: orm };
  const out: Record<string, unknown> = { name: def.key, pbrMetallicRoughness: pbr };
  if (normal !== undefined) out.normalTexture = { index: normal, scale: 1 };
  if (orm !== undefined) out.occlusionTexture = { index: orm, strength: 1 };

  const transparent = albedo !== undefined && hasTransparency(model.textures[def.maps.albedo!]);
  if (transparent) {
    out.alphaMode = isFin ? 'BLEND' : 'MASK';
    if (!isFin) out.alphaCutoff = 0.5;
  }
  const transmission = clamp01(p.transmission);
  // Fin membranes render from both sides and transmit as thin walls; the
  // volume extension is reserved for single-sided closed shells (corneas), as
  // the spec advises against volume on double-sided materials.
  if (isFin) out.doubleSided = true;
  const volume = !isFin && transmission > 0 && p.thickness > 0;

  const ext: Record<string, unknown> = {};
  if (p.clearcoat > 0) {
    const coat = tex('coat');
    ext.KHR_materials_clearcoat = { clearcoatFactor: round6(clamp01(p.clearcoat)), ...(coat !== undefined ? { clearcoatTexture: { index: coat } } : {}), clearcoatRoughnessFactor: round6(p.clearcoatRoughness ?? 0.3) };
  }
  if (p.iridescence > 0 || iridescence !== undefined) {
    ext.KHR_materials_iridescence = {
      iridescenceFactor: round6(clamp01(p.iridescence > 0 ? p.iridescence : 1)),
      ...(iridescence !== undefined ? { iridescenceTexture: { index: iridescence } } : {}),
      // Without a thickness texture the film is uniformly `maximum` nm thick
      // (guanine platelet stacks are ~100–400 nm).
      iridescenceIor: 1.3, iridescenceThicknessMaximum: 300,
    };
  }
  if (transmission > 0) {
    ext.KHR_materials_transmission = {
      transmissionFactor: round6(transmission),
      ...(transmissionMap !== undefined ? { transmissionTexture: { index: transmissionMap } } : {}),
    };
    if (volume) ext.KHR_materials_volume = { thicknessFactor: round6(p.thickness) };
  }
  if (Number.isFinite(p.ior) && p.ior >= 1 && Math.abs(p.ior - 1.5) > 1e-6) ext.KHR_materials_ior = { ior: round6(p.ior) };
  if (Object.keys(ext).length) {
    out.extensions = ext;
    for (const k of Object.keys(ext)) used.add(k);
  }
  return out;
}

/** GLB container: 12-byte header, space-padded JSON chunk, zero-padded BIN chunk. */
function glbContainer(json: string, bin: Uint8Array): Uint8Array {
  const jsonRaw = new TextEncoder().encode(json);
  const jsonLen = jsonRaw.length + ((4 - (jsonRaw.length % 4)) % 4);
  const binLen = bin.length + ((4 - (bin.length % 4)) % 4);
  const total = 12 + 8 + jsonLen + (binLen ? 8 + binLen : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, GLB_MAGIC, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, CHUNK_JSON, true);
  out.fill(0x20, 20, 20 + jsonLen);
  out.set(jsonRaw, 20);
  if (binLen) {
    const o = 20 + jsonLen;
    dv.setUint32(o, binLen, true);
    dv.setUint32(o + 4, CHUNK_BIN, true);
    out.set(bin, o + 8);
  }
  return out;
}

/** The model as a GLB file. Async because PNG compression in browsers uses
 * `CompressionStream`; in Bun it is effectively synchronous. */
export async function exportGLB(model: FishModel, options: GLBOptions = {}): Promise<Uint8Array> {
  const images = new Map<string, Uint8Array>();
  for (const key of referencedTextures(model)) images.set(key, await encodePNG(model.textures[key]));
  return assembleGLB(model, images, options);
}

/** Synchronous `exportGLB` (Bun deflate, else uncompressed PNGs). */
export function exportGLBSync(model: FishModel, options: GLBOptions = {}): Uint8Array {
  const images = new Map<string, Uint8Array>();
  for (const key of referencedTextures(model)) images.set(key, encodePNGSync(model.textures[key]));
  return assembleGLB(model, images, options);
}
