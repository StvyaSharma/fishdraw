import { artwork, type Artwork, type ArtworkRequest } from './artwork.ts';
import { modelArtwork, modelTransferables } from './modelArtwork.ts';

/** Messages in: `{ id, request }`. Messages out: `{ id, result }` or `{ id, error }`.
 * A 3D request answers twice with the same id: a preview model at once, then
 * the full-detail model once no newer request has arrived for SETTLE_MS. */
export interface ArtworkReply { id: number; result?: Artwork; error?: string }

const SETTLE_MS = 400;
let latest = 0;

const reply = (message: ArtworkReply) => {
  const transfer = message.result?.kind === 'model' ? modelTransferables(message.result.model) : [];
  self.postMessage(message, { transfer });
};
const fail = (id: number, error: unknown) => reply({ id, error: error instanceof Error ? error.message : String(error) });

/** Generation and colour planning take 100–500 ms; here they never block the controls. */
self.onmessage = (event: MessageEvent<{ id: number; request: ArtworkRequest }>) => {
  const { id, request } = event.data;
  latest = id;
  try {
    if (request.view !== 'model') return reply({ id, result: artwork(request) });
    reply({ id, result: modelArtwork(request, 'preview') });
    setTimeout(() => {
      // Edits keep arriving: only the settled request earns full detail.
      if (latest !== id) return;
      try { reply({ id, result: modelArtwork(request, 'full') }); } catch (error) { fail(id, error); }
    }, SETTLE_MS);
  } catch (error) {
    fail(id, error);
  }
};
