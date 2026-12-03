import { generate, type Drawing, type FishParams } from '../fishdraw.ts';
import { colourPlan, type Genes, type PaintPlan } from '../colour/index.ts';
import { engrave } from '../colour/engrave.ts';
import { serialize } from '../formats.ts';
import type { FishModel, FormGenes } from '../model/types.ts';
import type { View } from './view.ts';

export interface ArtworkRequest {
  seed: string; params: FishParams; genes: Genes; view: View;
  /** Form genes for the 3D model (view 'model'); missing keys come from the seed. */
  form?: Partial<FormGenes>;
}
export type ModelDetail = 'preview' | 'full';
export type Artwork =
  | { kind: 'painting'; plan: PaintPlan }
  | { kind: 'svg'; svg: string; drawing: Drawing; colors?: string[] }
  | { kind: 'model'; model: FishModel; detail: ModelDetail };

// Colour edits do not change the fish: keep the last one instead of regenerating it.
let last: { key: string; fish: ReturnType<typeof generate> } | null = null;
export function fishFor(seed: string, params: FishParams) {
  const key = JSON.stringify([seed, params]);
  if (last?.key !== key) last = { key, fish: generate(seed, params) };
  return last.fish;
}

/** Everything the 2D views show, computed from plain data so it can run in a
 * worker. The 3D model is built by `modelArtwork` (modelArtwork.ts), which only
 * the worker imports. */
export function artwork({ seed, params, genes, view }: ArtworkRequest): Exclude<Artwork, { kind: 'model' }> {
  if (view === 'model') throw new Error('The 3D model is built by modelArtwork().');
  const fish = fishFor(seed, params);
  if (view === 'lines') return { kind: 'svg', svg: serialize(fish.polylines, 'svg'), drawing: fish.polylines };
  const plan = colourPlan(fish, genes, seed);
  if (view === 'watercolour') return { kind: 'painting', plan };
  const { strokes, colors } = engrave(plan);
  return { kind: 'svg', svg: serialize(strokes, 'svg', 1, colors), drawing: strokes, colors };
}
