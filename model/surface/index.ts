/** Surface relief (docs/3d-plan.md §8, §17): the skin type's fields and normal
 * map on the body, the fins' relief, and scutes as geometry.
 * `ctx.shared.surface.body|fins` (SurfaceFields) go to paint/. */
import { hash } from '../../colour/random.ts';
import { MATERIAL, TEXTURE, type BuildContext } from '../types.ts';
import { FIN_LAYOUT_KEY, type FinPaintLayout } from '../fins.ts';
import { bodyGrid } from './grid.ts';
import { bodySkin } from './skin.ts';
import { skinType } from './types.ts';
import { finSkin } from './finskin.ts';
import { bodyNormalMap } from './normal.ts';
import { placeScutes, scuteMeshes, underScutes } from './scutes.ts';

export { TEXTURES } from './types.ts';

export function buildSurface(ctx: BuildContext): void {
  const { body, params } = ctx;
  const [W, H] = ctx.detail.bodyTexture;
  const relief = ctx.form['skin.relief'], scaleScale = params.scale_scale;
  const seed = hash(`${ctx.seed}\u00003d:surface`) | 0;
  const type = skinType(params.scale_type);

  const grid = bodyGrid(body, W, H);
  const scutes = type.key === 'scutes' ? placeScutes(body, grid, ctx.random('surface:scutes'), 22 * scaleScale) : [];
  const skin = bodySkin(body, grid, { type, scaleScale, relief, headTexture: params.head_texture_amount, seed, bare: underScutes(body, scutes) });
  ctx.shared.surface.body = skin;
  ctx.setMap(MATERIAL.body, 'normal', TEXTURE.bodyNormal, bodyNormalMap(skin.height, grid));

  if (ctx.finAtlas.length) {
    const fins = finSkin(ctx.finAtlas, ctx.detail.finTexture, relief, seed + 1, (ctx.shared.extra[FIN_LAYOUT_KEY] as FinPaintLayout[] | undefined) ?? []);
    ctx.shared.surface.fins = fins;
    ctx.setMap(MATERIAL.fin, 'normal', TEXTURE.finNormal, fins.normal());
  }

  for (const { row, mesh, far } of scuteMeshes(body, scutes, ctx.options.detail)) {
    ctx.addPart({ name: `scute.${row}${far ? '.far' : ''}`, group: 'scute', mesh, material: MATERIAL.body, ...(far ? { mirrored: true } : {}) });
  }
}
