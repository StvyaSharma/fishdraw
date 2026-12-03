/** Plain data the panels need without loading three.js. */
import type { Look } from './scene.ts';

export const lookOptions: readonly { value: Look; label: string }[] = [
  { value: 'realistic', label: 'Realistic · PBR' },
  { value: 'ink', label: 'Ink · engraved' },
  { value: 'watercolour', label: 'Watercolour · toon' },
];

export type ModelFormat = 'glb' | 'stl' | 'obj' | 'png' | 'webm';
export const modelFormats: readonly { value: ModelFormat; label: string }[] = [
  { value: 'glb', label: 'GLB · glTF model' },
  { value: 'stl', label: 'STL · 3D print' },
  { value: 'obj', label: 'OBJ + MTL' },
  { value: 'png', label: 'PNG still' },
  { value: 'webm', label: 'WebM turntable' },
];
