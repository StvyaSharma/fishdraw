/** fishdraw 3D model: plain TypeScript, no 3D library (docs/3d-plan.md). */
export * from './types.ts';
export { build, buildStages, motionSpec, resolveForm } from './build.ts';
export { Body3D, toWorld, toConstruction, CENTER_X, CENTER_Y, type Attachment, type SidePoint, type SurfaceFrame } from './frame3d.ts';
export { formGenes, formGeneGroups, formGeneSpecs, form_for_preset, normalizeForm, derivedForm, motionModeOptions } from './genes.ts';
export { DETAIL, finAtlas, defaultMaterials } from './context.ts';
export * as mesh from './mesh.ts';
export * as raster from './raster.ts';
