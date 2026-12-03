import { describe, expect, test } from 'bun:test';
import { colour_for_preset, parameters_for_preset } from '../../presets.ts';
import { build, form_for_preset, type FishModel, type MeshData, type TextureMap } from '../../model/index.ts';
import { grid } from '../../model/mesh.ts';
import { adler32, crc32, encodePNG, encodePNGSync, exportGLB, exportGLBSync, exportOBJ, exportSTL, objTextureFiles, stlTriangleCount } from '../../model/export/index.ts';
import { zlibStored } from '../../model/export/png.ts';

// ---------------------------------------------------------------- helpers

/** Decodes our PNGs (RGBA8, non-interlaced) completely, checking every CRC. */
export function decodePNG(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  sig.forEach((b, i) => { if (bytes[i] !== b) throw new Error('bad PNG signature'); });
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 8, width = 0, height = 0;
  const idat: Uint8Array[] = [];
  const types: string[] = [];
  while (o < bytes.length) {
    const len = dv.getUint32(o);
    const type = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
    const data = bytes.subarray(o + 8, o + 8 + len);
    if (crc32(bytes.subarray(o + 4, o + 8 + len)) !== dv.getUint32(o + 8 + len)) throw new Error(`bad CRC in ${type}`);
    types.push(type);
    if (type === 'IHDR') {
      width = dv.getUint32(o + 8); height = dv.getUint32(o + 12);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error('not RGBA8 non-interlaced');
    }
    if (type === 'IDAT') idat.push(data);
    o += 12 + len;
  }
  if (types[0] !== 'IHDR' || types.at(-1) !== 'IEND') throw new Error('bad chunk order');
  const z = Buffer.concat(idat);
  if (((z[0] << 8) | z[1]) % 31 !== 0 || (z[0] & 0x0f) !== 8) throw new Error('bad zlib header');
  const raw = Bun.inflateSync(z.subarray(2, z.length - 4));
  if (adler32(raw) !== new DataView(z.buffer, z.byteOffset).getUint32(z.length - 4)) throw new Error('bad adler32');
  const stride = width * 4, out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= 4 ? out[y * stride + i - 4] : 0, b = y ? out[(y - 1) * stride + i] : 0, c = y && i >= 4 ? out[(y - 1) * stride + i - 4] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >>> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + i] = (x + p) & 0xff;
    }
  }
  return { width, height, data: out };
}

interface ParsedGLB { json: any; bin: Uint8Array; length: number }

/** Parses a GLB and checks the container, chunk alignment and every accessor / bufferView. */
function parseGLB(glb: Uint8Array): ParsedGLB {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  expect(dv.getUint32(0, true)).toBe(0x46546c67);
  expect(dv.getUint32(4, true)).toBe(2);
  expect(dv.getUint32(8, true)).toBe(glb.length);
  expect(glb.length % 4).toBe(0);
  const jsonLen = dv.getUint32(12, true);
  expect(dv.getUint32(16, true)).toBe(0x4e4f534a);
  expect(jsonLen % 4).toBe(0);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));
  let bin: Uint8Array = new Uint8Array();
  if (20 + jsonLen < glb.length) {
    const binLen = dv.getUint32(20 + jsonLen, true);
    expect(dv.getUint32(24 + jsonLen, true)).toBe(0x004e4942);
    expect(binLen % 4).toBe(0);
    expect(28 + jsonLen + binLen).toBe(glb.length);
    bin = glb.subarray(28 + jsonLen, 28 + jsonLen + binLen);
    expect(json.buffers[0].byteLength).toBeLessThanOrEqual(binLen);
  }
  expect(json.asset).toEqual({ version: '2.0', generator: 'fishdraw' });
  const comp: Record<number, number> = { 5126: 4, 5125: 4, 5123: 2, 5121: 1 };
  const size: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  for (const v of json.bufferViews ?? []) {
    expect(v.byteOffset % 4).toBe(0);
    expect(v.byteOffset + v.byteLength).toBeLessThanOrEqual(bin.length);
  }
  for (const a of json.accessors ?? []) {
    const v = json.bufferViews[a.bufferView];
    expect(a.count).toBeGreaterThan(0);
    expect((a.byteOffset ?? 0) + a.count * size[a.type] * comp[a.componentType]).toBeLessThanOrEqual(v.byteLength);
  }
  return { json, bin, length: glb.length };
}

function accessorData(g: ParsedGLB, index: number): Float32Array | Uint32Array {
  const a = g.json.accessors[index], v = g.json.bufferViews[a.bufferView];
  const n = a.count * ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as Record<string, number>)[a.type];
  const bytes = g.bin.slice(v.byteOffset, v.byteOffset + n * 4);
  return a.componentType === 5125 ? new Uint32Array(bytes.buffer) : new Float32Array(bytes.buffer);
}

function presetModel(preset = 'tuna', seed = 'Export specimen'): FishModel {
  return build({ seed, params: parameters_for_preset(seed, preset), genes: colour_for_preset(seed, preset), form: form_for_preset(seed, preset) }, { detail: 'preview' });
}

function texture(width: number, height: number, alpha = 255, colorSpace: TextureMap['colorSpace'] = 'srgb'): TextureMap {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    data.set([x * 7 & 255, y * 13 & 255, (x ^ y) & 255, y === 0 ? 255 : alpha], i);
  }
  return { width, height, data, colorSpace };
}

function plane(name: string, z = 0): MeshData {
  return grid(4, 3, (i, j) => ({ position: [i * 10, j * 10, z], normal: [0, 0, 1], tangent: [1, 0, 0, 1], uv: [i / 3, j / 2], axial: i / 3 }));
}

/** A hand-built model that exercises every material slot and extension. */
function syntheticModel(): FishModel {
  const real = presetModel();
  const params = { roughness: 0.5, metalness: 0, clearcoat: 0, transmission: 0, iridescence: 0, ior: 1.5, thickness: 0 };
  return {
    ...real,
    parts: [
      ...real.parts,
      { name: 'dorsal', group: 'fin', mesh: plane('dorsal'), material: 'fin' },
      { name: 'eye', group: 'eye', mesh: plane('eye', 5), material: 'eye' },
      { name: 'eye mirrored', group: 'eye', mesh: plane('eye', -5), material: 'eye', mirrored: true },
      { name: 'cornea', group: 'eye', mesh: plane('cornea', 6), material: 'cornea' },
      { name: 'empty', group: 'tooth', mesh: { positions: new Float32Array(), normals: new Float32Array(), uvs: new Float32Array(), indices: new Uint32Array(), axial: new Float32Array() }, material: 'tooth' },
    ],
    textures: {
      'body.albedo': texture(8, 4), 'body.normal': texture(8, 4, 255, 'linear'), 'body.orm': texture(8, 4, 255, 'linear'),
      'body.iridescence': texture(8, 4, 255, 'linear'), 'fin.albedo': texture(6, 6, 128), 'fin.transmission': texture(6, 6, 255, 'linear'),
      'body.ink': texture(2, 2),
    },
    materials: {
      body: { key: 'body', maps: { albedo: 'body.albedo', normal: 'body.normal', orm: 'body.orm', iridescence: 'body.iridescence', ink: 'body.ink' }, params: { ...params, clearcoat: 0.6, iridescence: 0.4, color: '#ffffff' } },
      fin: { key: 'fin', maps: { albedo: 'fin.albedo', transmission: 'fin.transmission' }, params: { ...params, transmission: 0.4, thickness: 0.5, ior: 1.4 } },
      eye: { key: 'eye', maps: {}, params: { ...params, color: '#c9b77a' } },
      cornea: { key: 'cornea', maps: {}, params: { ...params, transmission: 1, thickness: 0.5, ior: 1.376 } },
      tooth: { key: 'tooth', maps: {}, params },
    },
  };
}

// ---------------------------------------------------------------- PNG

describe('PNG encoder', () => {
  test('round-trips RGBA pixels with valid chunks, CRCs and zlib stream', async () => {
    for (const [w, h] of [[1, 1], [7, 3], [64, 32]]) {
      const map = texture(w, h, 200);
      for (const png of [encodePNGSync(map), await encodePNG(map)]) {
        const decoded = decodePNG(png);
        expect([decoded.width, decoded.height]).toEqual([w, h]);
        expect(decoded.data).toEqual(new Uint8Array(map.data));
      }
    }
  });

  test('CRC-32 and Adler-32 match known values; stored fallback inflates', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(adler32(new TextEncoder().encode('Wikipedia'))).toBe(0x11e60398);
    const data = new Uint8Array(150_000).map((_, i) => i * 31);
    const z = zlibStored(data);
    expect(Bun.inflateSync(z.slice(2, z.length - 4))).toEqual(data);
  });

  test('rejects bad sizes', () => {
    expect(() => encodePNGSync({ width: 2, height: 2, data: new Uint8Array(3) })).toThrow();
    expect(() => encodePNGSync({ width: 0, height: 2, data: new Uint8Array(0) })).toThrow();
  });
});

// ---------------------------------------------------------------- GLB

describe('GLB', () => {
  test('a built preset parses: header, chunks, accessors in bounds, counts match', async () => {
    const model = presetModel();
    const glb = await exportGLB(model);
    const g = parseGLB(glb);
    const parts = model.parts.filter(p => p.mesh.indices.length);
    expect(g.json.meshes.length).toBe(parts.length);
    parts.forEach((part, i) => {
      const prim = g.json.meshes[i].primitives[0];
      const n = part.mesh.positions.length / 3;
      for (const key of ['POSITION', 'NORMAL', 'TEXCOORD_0', '_AXIAL', ...(part.mesh.tangents ? ['TANGENT'] : [])]) {
        expect(g.json.accessors[prim.attributes[key]].count).toBe(n);
      }
      const pos = g.json.accessors[prim.attributes.POSITION];
      expect(pos.min.length).toBe(3);
      expect(accessorData(g, prim.attributes.POSITION)).toEqual(part.mesh.positions);
      expect(accessorData(g, prim.attributes.TEXCOORD_0)).toEqual(part.mesh.uvs);
      expect(accessorData(g, prim.attributes._AXIAL)).toEqual(part.mesh.axial);
      const idx = accessorData(g, prim.indices);
      expect(g.json.accessors[prim.indices].componentType).toBe(5125);
      expect(idx).toEqual(part.mesh.indices);
      for (const k of idx) expect(k).toBeLessThan(n);
      for (let c = 0; c < 3; c++) {
        let lo = Infinity, hi = -Infinity;
        for (let v = c; v < part.mesh.positions.length; v += 3) { lo = Math.min(lo, part.mesh.positions[v]); hi = Math.max(hi, part.mesh.positions[v]); }
        expect(pos.min[c]).toBe(lo);
        expect(pos.max[c]).toBe(hi);
      }
    });
    // Node hierarchy: fish → group → part.
    const root = g.json.nodes[g.json.scenes[0].nodes[0]];
    expect(root.scale).toEqual([0.001, 0.001, 0.001]);
    const groupNames = root.children.map((c: number) => g.json.nodes[c].name);
    expect(groupNames).toContain('body');
    expect(g.json.scenes[0].extras.motion.mode).toBe('thunniform');
  });

  test('materials, textures and extensions; images decode; fins double-sided and blended', async () => {
    const model = syntheticModel();
    const g = parseGLB(await exportGLB(model));
    expect(g.json.extensionsUsed).toEqual(['KHR_materials_clearcoat', 'KHR_materials_ior', 'KHR_materials_iridescence', 'KHR_materials_transmission', 'KHR_materials_volume']);
    expect(g.json.meshes.some((m: any) => m.name === 'empty')).toBe(false);
    // Ink has no glTF slot, so it is not embedded.
    expect(g.json.images.map((i: any) => i.name).sort()).toEqual(['body.albedo', 'body.iridescence', 'body.normal', 'body.orm', 'fin.albedo', 'fin.transmission']);
    for (const img of g.json.images) {
      const v = g.json.bufferViews[img.bufferView];
      expect(img.mimeType).toBe('image/png');
      const decoded = decodePNG(g.bin.slice(v.byteOffset, v.byteOffset + v.byteLength));
      // Rows are written as stored: model row 0 (v ≈ 0) is the image's top row, glTF's v = 0.
      expect(decoded.data).toEqual(new Uint8Array(model.textures[img.name].data));
    }
    const mat = (name: string) => g.json.materials.find((m: any) => m.name === name);
    const tex = (i: number) => g.json.textures[i].name;
    const body = mat('body');
    expect(tex(body.pbrMetallicRoughness.baseColorTexture.index)).toBe('body.albedo');
    expect(tex(body.normalTexture.index)).toBe('body.normal');
    expect(tex(body.occlusionTexture.index)).toBe('body.orm');
    expect(body.pbrMetallicRoughness.metallicRoughnessTexture.index).toBe(body.occlusionTexture.index);
    expect(body.extensions.KHR_materials_clearcoat.clearcoatFactor).toBe(0.6);
    expect(tex(body.extensions.KHR_materials_iridescence.iridescenceTexture.index)).toBe('body.iridescence');
    expect(body.alphaMode).toBeUndefined();
    expect(g.json.samplers[g.json.textures[body.normalTexture.index].sampler].wrapT).toBe(10497);
    const fin = mat('fin');
    expect(fin.doubleSided).toBe(true);
    expect(fin.alphaMode).toBe('BLEND');
    expect(fin.extensions.KHR_materials_transmission.transmissionFactor).toBe(0.4);
    // Thin-walled: volume is not combined with double-sided (glTF validator warning).
    expect(fin.extensions.KHR_materials_volume).toBeUndefined();
    const cornea = mat('cornea');
    expect(cornea.doubleSided).toBeUndefined();
    expect(cornea.extensions.KHR_materials_volume.thicknessFactor).toBe(0.5);
    expect(cornea.extensions.KHR_materials_ior.ior).toBe(1.376);
    expect(fin.extensions.KHR_materials_ior.ior).toBe(1.4);
    const eye = mat('eye');
    expect(eye.extensions).toBeUndefined();
    expect(eye.pbrMetallicRoughness.baseColorFactor[3]).toBe(1);
    const mirrored = g.json.nodes.find((n: any) => n.name === 'eye mirrored');
    expect(mirrored.extras).toEqual({ mirrored: true });
  });

  test('no extensions declared when none are used; bytes are deterministic', async () => {
    const model = presetModel('catfish');
    const plain: FishModel = { ...model, materials: Object.fromEntries(Object.entries(model.materials).map(([k, m]) => [k, { ...m, maps: {}, params: { ...m.params, clearcoat: 0, transmission: 0, iridescence: 0, ior: 1.5 } }])) };
    expect(parseGLB(await exportGLB(plain)).json.extensionsUsed).toBeUndefined();
    const a = await exportGLB(model), b = await exportGLB(presetModel('catfish'));
    expect(Bun.hash(a)).toBe(Bun.hash(b));
    expect(Bun.hash(exportGLBSync(model))).toBe(Bun.hash(a));
    expect(Bun.hash(await exportGLB(presetModel('catfish', 'Another seed')))).not.toBe(Bun.hash(a));
  });

  test('an empty model is still a valid GLB', async () => {
    const empty: FishModel = { ...presetModel(), parts: [], textures: {}, materials: {} };
    const g = parseGLB(await exportGLB(empty));
    expect(g.json.meshes).toBeUndefined();
    expect(g.bin.length).toBe(0);
  });
});

// ---------------------------------------------------------------- STL / OBJ

describe('STL and OBJ', () => {
  test('STL has one record per triangle of every part, finite unit normals, Z up', () => {
    const model = syntheticModel();
    const stl = exportSTL(model);
    const triangles = model.parts.reduce((n, p) => n + p.mesh.indices.length / 3, 0);
    const dv = new DataView(stl.buffer);
    expect(dv.getUint32(80, true)).toBe(triangles);
    expect(stlTriangleCount(model)).toBe(triangles);
    expect(stl.length).toBe(84 + 50 * triangles);
    expect(new TextDecoder().decode(stl.subarray(0, 12))).toBe('fishdraw STL');
    let zMax = -Infinity;
    for (let t = 0; t < triangles; t++) {
      const o = 84 + t * 50;
      const n = [0, 1, 2].map(c => dv.getFloat32(o + c * 4, true));
      const l = Math.hypot(...n);
      expect(l === 0 || Math.abs(l - 1) < 1e-5).toBe(true);
      for (let k = 3; k < 12; k++) expect(Number.isFinite(dv.getFloat32(o + k * 4, true))).toBe(true);
      for (let v = 0; v < 3; v++) zMax = Math.max(zMax, dv.getFloat32(o + 12 + v * 12 + 8, true));
    }
    // The model's top (max world Y) becomes the STL's max Z.
    expect(zMax).toBeCloseTo(Math.max(model.bounds.max[1], 20), 3);
    const finTriangles = model.parts.filter(p => p.group === 'fin').reduce((n, p) => n + p.mesh.indices.length / 3, 0);
    expect(finTriangles).toBeGreaterThanOrEqual(12);
    expect(exportSTL(model, { excludeGroups: ['fin'] }).length).toBe(84 + 50 * (triangles - finTriangles));
  });

  test('OBJ faces index valid vertices, uvs and normals; MTL defines every material used', () => {
    const model = syntheticModel();
    const { obj, mtl } = exportOBJ(model, { textureFiles: objTextureFiles(model, 'reef') });
    const lines = obj.split('\n');
    const count = (p: string) => lines.filter(l => l.startsWith(p)).length;
    const v = count('v '), vt = count('vt '), vn = count('vn ');
    expect(v).toBe(model.parts.reduce((n, p) => n + p.mesh.positions.length / 3, 0));
    expect(vt).toBe(v);
    expect(vn).toBe(v);
    const faces = lines.filter(l => l.startsWith('f '));
    expect(faces.length).toBe(model.parts.reduce((n, p) => n + p.mesh.indices.length / 3, 0));
    for (const f of faces) for (const ref of f.slice(2).split(' ')) {
      const [a, b, c] = ref.split('/').map(Number);
      for (const [k, max] of [[a, v], [b, vt], [c, vn]]) expect(k >= 1 && k <= max).toBe(true);
    }
    for (const l of lines) if (l.startsWith('v')) for (const x of l.split(' ').slice(1)) expect(Number.isFinite(Number(x))).toBe(true);
    expect(obj).toContain('mtllib fish.mtl');
    for (const m of new Set(lines.filter(l => l.startsWith('usemtl ')).map(l => l.slice(7)))) expect(mtl).toContain(`newmtl ${m}`);
    expect(mtl).toContain('map_Kd reef_body.albedo.png');
    // vt is flipped for OBJ's bottom-left origin.
    const firstUV = model.parts[0].mesh.uvs;
    expect(lines.find(l => l.startsWith('vt '))).toBe(`vt ${Math.round(firstUV[0] * 1e5) / 1e5} ${Math.round((1 - firstUV[1]) * 1e5) / 1e5}`);
    expect(exportOBJ(model).mtl).not.toContain('map_Kd');
  });
});
