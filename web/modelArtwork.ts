import { build } from '../model/build.ts';
import type { FishModel } from '../model/types.ts';
import { fishFor, type Artwork, type ArtworkRequest, type ModelDetail } from './artwork.ts';

/** The 3D model for a request. Worker-only: it pulls in every build stage. */
export function modelArtwork({ seed, params, genes, form }: ArtworkRequest, detail: ModelDetail): Extract<Artwork, { kind: 'model' }> {
  const model = build({ seed, params, genes, form: form ?? {}, fish: fishFor(seed, params) }, { detail });
  return { kind: 'model', model, detail };
}

/** Every buffer in a model, each once, so the model can be posted without copying.
 * (Two views of one buffer would make `postMessage` throw on a duplicate.) */
export function modelTransferables(model: FishModel): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  const add = (array: ArrayBufferView | undefined) => {
    if (array && array.buffer instanceof ArrayBuffer && array.buffer.byteLength) buffers.add(array.buffer);
  };
  for (const part of model.parts) {
    const m = part.mesh;
    for (const array of [m.positions, m.normals, m.uvs, m.tangents, m.indices, m.axial]) add(array);
  }
  for (const texture of Object.values(model.textures)) add(texture.data);
  return [...buffers];
}
