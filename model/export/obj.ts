/** Wavefront OBJ + MTL. One `o`/`g` block per part, shared global vertex
 * numbering, positions/uvs/normals per vertex (`f v/vt/vn`).
 *
 * OBJ texture coordinates put v = 0 at the *bottom* of the image, while model
 * textures store row 0 at v ≈ 0 and PNGs are written top row first, so `vt`
 * is written as (u, 1 − v). Materials carry colour plus the common PBR
 * extension keys (Pr, Pm, Pc); texture maps are only referenced when
 * `textureFiles` names the PNG files the caller writes next to the MTL
 * (`objTextureFiles` + `encodePNG`). Y is up, units are model units. */
import type { FishModel } from '../types.ts';
import { exportableParts, hexToLinearRGB } from './gltf.ts';

export interface OBJOptions {
  /** Name written in `mtllib` (default `fish.mtl`). */
  mtlName?: string;
  /** Texture key → file name to reference from the MTL (see `objTextureFiles`). */
  textureFiles?: Record<string, string>;
}

const num = (x: number) => {
  const r = Math.round(x * 1e5) / 1e5;
  return Object.is(r, -0) ? '0' : String(r);
};
const safe = (name: string) => name.replace(/[^\w.-]+/g, '_') || 'part';

/** Suggested PNG file names for every texture the MTL can reference. */
export function objTextureFiles(model: FishModel, prefix = 'fish'): Record<string, string> {
  const files: Record<string, string> = {};
  const used = new Set(exportableParts(model).map(p => p.material));
  for (const key of used) {
    const mat = model.materials[key];
    for (const slot of ['albedo', 'normal', 'orm', 'transmission'] as const) {
      const tex = mat?.maps[slot];
      if (tex && model.textures[tex]) files[tex] = `${safe(prefix)}_${safe(tex)}.png`;
    }
  }
  return files;
}

export function exportOBJ(model: FishModel, options: OBJOptions = {}): { obj: string; mtl: string } {
  const mtlName = options.mtlName ?? 'fish.mtl';
  const parts = exportableParts(model);
  const lines: string[] = [`# fishdraw ${model.seed}`, `# Y up; ${parts.length} parts`, `mtllib ${mtlName}`];
  let base = 1;
  for (const part of parts) {
    const m = part.mesh, n = m.positions.length / 3;
    lines.push(`o ${safe(part.name)}`, `g ${safe(part.group)}_${safe(part.name)}`, `usemtl ${safe(part.material)}`);
    for (let i = 0; i < n; i++) lines.push(`v ${num(m.positions[i * 3])} ${num(m.positions[i * 3 + 1])} ${num(m.positions[i * 3 + 2])}`);
    for (let i = 0; i < n; i++) lines.push(`vt ${num(m.uvs[i * 2])} ${num(1 - m.uvs[i * 2 + 1])}`);
    for (let i = 0; i < n; i++) lines.push(`vn ${num(m.normals[i * 3])} ${num(m.normals[i * 3 + 1])} ${num(m.normals[i * 3 + 2])}`);
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = [m.indices[t] + base, m.indices[t + 1] + base, m.indices[t + 2] + base];
      lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
    }
    base += n;
  }

  const used = [...new Set(parts.map(p => p.material))];
  const mtl: string[] = [`# fishdraw ${model.seed}`];
  for (const key of used) {
    const def = model.materials[key];
    const p = def?.params;
    const [r, g, b] = hexToLinearRGB(p?.color);
    mtl.push('', `newmtl ${safe(key)}`, `Kd ${num(r)} ${num(g)} ${num(b)}`, 'Ka 0 0 0', 'Ks 0.04 0.04 0.04');
    if (p) {
      mtl.push(`Ns ${num((1 - p.roughness) ** 2 * 1000)}`, `Pr ${num(p.roughness)}`, `Pm ${num(p.metalness)}`);
      if (p.clearcoat > 0) mtl.push(`Pc ${num(p.clearcoat)}`);
      if (p.ior) mtl.push(`Ni ${num(p.ior)}`);
      mtl.push(`d ${num(1 - Math.min(1, Math.max(0, p.transmission)) * 0.7)}`);
    }
    mtl.push('illum 2');
    const file = (slot: 'albedo' | 'normal' | 'orm' | 'transmission') => {
      const tex = def?.maps[slot];
      return tex ? options.textureFiles?.[tex] : undefined;
    };
    if (file('albedo')) mtl.push(`map_Kd ${file('albedo')}`);
    if (file('normal')) mtl.push(`norm ${file('normal')}`, `map_Bump -bm 1 ${file('normal')}`);
    if (file('orm')) mtl.push(`map_Pr -imfchan g ${file('orm')}`, `map_Pm -imfchan b ${file('orm')}`);
  }
  return { obj: lines.join('\n') + '\n', mtl: mtl.join('\n') + '\n' };
}
