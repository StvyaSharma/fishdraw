import { draw_ps, draw_svg, draw_svg_anim, type Drawing } from './fishdraw.ts';

/** 2D drawing formats, written by `serialize`. */
export const formats = ['svg', 'smil', 'json', 'csv', 'ps'] as const;
export type OutputFormat = (typeof formats)[number];
export function isOutputFormat(value: string): value is OutputFormat {
  return formats.some(format => format === value);
}

/** 3D model formats, written by `model/export` (kept apart from `formats` so the
 * 2D exports never pull in the model). `glb` and `stl` are binary. */
export const modelFormats = ['glb', 'stl', 'obj'] as const;
export type ModelFormat = (typeof modelFormats)[number];
export function isModelFormat(value: string): value is ModelFormat {
  return modelFormats.some(format => format === value);
}
export const modelFormatInfo: Record<ModelFormat, { extension: string; mime: string; binary: boolean }> = {
  glb: { extension: 'glb', mime: 'model/gltf-binary', binary: true },
  stl: { extension: 'stl', mime: 'model/stl', binary: true },
  obj: { extension: 'obj', mime: 'model/obj', binary: false },
};
/** `colors`, when present, names the pen for each stroke (parallel to `drawing`). */
export function serialize(drawing: Drawing, format: OutputFormat, speed = 1, colors?: string[]): string {
  if (!Number.isFinite(speed) || speed <= 0) throw new Error('Speed must be a positive number.');
  switch (format) {
    case 'svg': return draw_svg(drawing, colors);
    case 'smil': return draw_svg_anim(drawing, 0.005 / speed, colors);
    case 'json': return JSON.stringify(colors ? drawing.map((points, i) => ({ color: colors[i], points })) : drawing);
    case 'csv': return drawing.map((line, i) => (colors ? [colors[i], ...line.flat()] : line.flat()).join(',')).join('\n');
    case 'ps': return draw_ps(drawing, colors);
  }
}
