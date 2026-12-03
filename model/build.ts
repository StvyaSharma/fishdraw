/** build(input, options) → FishModel (docs/3d-plan.md §2, §10). A pure
 * function of (seed, params, colour genes, form genes, detail). */
import { generate } from '../fishdraw.ts';
import { Body3D, toWorld } from './frame3d.ts';
import { formGenes, normalizeForm } from './genes.ts';
import { createContext } from './context.ts';
import { buildBody } from './body.ts';
import { buildHead } from './head.ts';
import { buildFins } from './fins.ts';
import { buildSurface } from './surface/index.ts';
import { buildPaint } from './paint/index.ts';
import { motionSpec } from './motion.ts';
import type { BuildContext, BuildInput, BuildModule, BuildOptions, FishModel, FormGenes, Vec3 } from './types.ts';

/** The build stages, in order. Later stages may read earlier stages' output. */
export const buildStages: readonly [string, BuildModule][] = [
  ['body', buildBody],
  ['head', buildHead],
  ['fins', buildFins],
  ['surface', buildSurface],
  ['paint', buildPaint],
];

/** The complete form genes `build` uses for an input. */
export function resolveForm(input: Pick<BuildInput, 'seed' | 'params' | 'form'>): FormGenes {
  return normalizeForm(input.form, formGenes(input.seed, input.params));
}

export function build(input: BuildInput, options: BuildOptions = { detail: 'preview' }): FishModel {
  const fish = input.fish ?? generate(input.seed, input.params);
  const form = resolveForm(input);
  const body = new Body3D(fish.spec, form);
  const ctx = createContext(input, options, fish, form, body);
  for (const [, stage] of buildStages) stage(ctx);
  validate(ctx);
  return {
    seed: input.seed,
    parts: ctx.parts,
    textures: ctx.textures,
    materials: ctx.materials,
    bounds: bounds(ctx),
    motion: motionSpec(form, body),
    form,
    rig: { pectoral: ctx.shared.pectoralRoot },
  };
}

/** Catch module bugs at the source rather than in the viewer. */
function validate(ctx: BuildContext) {
  for (const part of ctx.parts) {
    const m = part.mesh;
    const n = m.positions.length / 3;
    const where = `part "${part.name}"`;
    if (!Number.isInteger(n) || m.normals.length !== n * 3 || m.uvs.length !== n * 2 || m.axial.length !== n
      || (m.tangents && m.tangents.length !== n * 4) || m.indices.length % 3) {
      throw new Error(`${where}: attribute lengths disagree.`);
    }
    for (const i of m.indices) if (i >= n) throw new Error(`${where}: index ${i} out of range (${n} vertices).`);
    for (const arr of [m.positions, m.normals, m.uvs, m.axial, m.tangents ?? new Float32Array()]) {
      for (const x of arr) if (!Number.isFinite(x)) throw new Error(`${where}: non-finite attribute.`);
    }
    if (!(part.material in ctx.materials)) ctx.material(part.material);
  }
  for (const [key, mat] of Object.entries(ctx.materials)) {
    for (const [slot, tex] of Object.entries(mat.maps)) {
      if (tex && !(tex in ctx.textures)) throw new Error(`material "${key}" ${slot} map refers to missing texture "${tex}".`);
    }
  }
}

function bounds(ctx: BuildContext): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const part of ctx.parts) {
    const p = part.mesh.positions;
    for (let i = 0; i < p.length; i += 3) for (let c = 0; c < 3; c++) {
      if (p[i + c] < min[c]) min[c] = p[i + c];
      if (p[i + c] > max[c]) max[c] = p[i + c];
    }
  }
  if (!Number.isFinite(min[0])) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

export { motionSpec } from './motion.ts';
