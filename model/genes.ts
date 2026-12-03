/** Form genes (docs/3d-plan.md §4): the morphology a side view cannot show.
 * Declared with the colour system's GeneSpec so panels, randomisation, presets
 * and validation share one spec. */
import type { FishParams } from '../fishdraw.ts';
import type { GeneSpec, Genes } from '../colour/types.ts';
import type { GeneGroup } from '../colour/index.ts';
import { stream } from '../colour/random.ts';
import { fishPresets, parameters_for_preset } from '../presets.ts';
import { motionModes, type FormGenes } from './types.ts';

const range = (key: string, label: string, min: number, max: number, step: number, mode: number): GeneSpec =>
  ({ key, label, kind: 'range', min, max, step, sample: r => r.tri(min, mode, max) });

export const motionModeOptions = motionModes.map((m, id) => ({ id, label: m[0].toUpperCase() + m.slice(1) }));

export const sectionGenes: readonly GeneSpec[] = [
  range('compression', 'Width ÷ height', 0.15, 1.6, 0.01, 0.65),
  range('widthPeak', 'Widest point', 0.15, 0.6, 0.01, 0.35),
  range('shoulder', 'Shoulder height', 0.3, 0.65, 0.01, 0.47),
  range('dorsalRidge', 'Dorsal ridge', 0, 1, 0.01, 0.15),
  range('ventralKeel', 'Ventral keel', 0, 1, 0.01, 0.1),
  range('bellyFlat', 'Flat belly', 0, 1, 0.01, 0.1),
  range('peduncleKeel', 'Peduncle keels', 0, 1, 0.01, 0.1),
];
export const headGenes: readonly GeneSpec[] = [
  range('width', 'Head width', 0.5, 1.6, 0.01, 1),
  range('snoutWidth', 'Snout width', 0.2, 1.5, 0.01, 0.65),
  range('snoutFlatten', 'Snout flattening', 0, 1, 0.01, 0.15),
  range('operculum', 'Gill cover', 0, 1, 0.01, 0.5),
];
export const eyeGenes: readonly GeneSpec[] = [
  range('bulge', 'Eye bulge', 0, 1, 0.01, 0.4),
  range('elevation', 'Eye elevation', -0.5, 1, 0.01, 0.05),
];
/** The pupil's outline (`pupilOutline` in anatomy.ts) and how far the iris fills the eye. */
export const pupilGenes: readonly GeneSpec[] = [
  range('size', 'Pupil ÷ iris', 0.3, 0.75, 0.01, 0.46),
  range('stretch', 'Tall ↔ wide', -0.7, 0.7, 0.01, 0.05),
  { ...range('point', 'Forward point', 0, 1, 0.01, 0), sample: r => Math.max(0, r.next() * 2 - 1) },
  { ...range('lid', 'Drooping lid', 0, 1, 0.01, 0), sample: r => Math.max(0, r.next() * 5 - 4) },
  range('iris', 'Iris ÷ eye', 0.78, 0.97, 0.01, 0.93),
];
export const finGenes: readonly GeneSpec[] = [
  range('pectoralSplay', 'Pectoral splay °', 0, 60, 1, 30),
  range('pelvicSplay', 'Pelvic splay °', 0, 60, 1, 30),
  range('fold', 'Membrane pleats', 0, 1, 0.01, 0.3),
  range('curl', 'Tip curl', 0, 1, 0.01, 0.2),
  range('thickness', 'Thickness', 0.2, 2, 0.01, 1),
];
export const skinGenes: readonly GeneSpec[] = [
  range('relief', 'Relief', 0, 1, 0.01, 0.5),
  range('wetness', 'Wetness', 0, 1, 0.01, 0.55),
  range('asymmetry', 'Far-side difference', 0, 1, 0.01, 0.3),
];
export const motionGenes: readonly GeneSpec[] = [
  { key: 'mode', label: 'Swimming', kind: 'choice', options: motionModeOptions, sample: r => r.pick([0, 1, 2, 3, 4], [1, 3, 2, 1, 1]) },
  range('speed', 'Speed', 0, 2, 0.01, 1),
  range('amplitude', 'Amplitude', 0, 2, 0.01, 1),
];

export function formGeneGroups(): GeneGroup[] {
  return [
    { key: 'section', label: 'Cross-section', genes: sectionGenes },
    { key: 'head', label: 'Head', genes: headGenes },
    { key: 'eye', label: 'Eyes', genes: eyeGenes },
    { key: 'fins', label: 'Fins', genes: finGenes },
    { key: 'skin', label: 'Skin', genes: skinGenes },
    { key: 'motion', label: 'Motion', genes: motionGenes },
    { key: 'pupil', label: 'Pupil and iris', genes: pupilGenes },
  ];
}

/** Every form gene spec keyed `group.gene`. */
export function formGeneSpecs(): Map<string, GeneSpec> {
  const out = new Map<string, GeneSpec>();
  for (const group of formGeneGroups()) for (const gene of group.genes) out.set(`${group.key}.${gene.key}`, gene);
  return out;
}

function clampGene(spec: GeneSpec, value: number): number {
  if (spec.kind === 'range') {
    const v = Math.min(spec.max, Math.max(spec.min, value));
    return Number.isFinite(v) ? v : (spec.min + spec.max) / 2;
  }
  if (spec.kind === 'choice') {
    const ids = spec.options.map(o => o.id);
    const v = Math.round(value);
    return ids.includes(v) ? v : ids[0];
  }
  return value ? 1 : 0;
}

/** Where FishParams say something about form: centres the seeded variation
 * (range genes) or fixes the value (choice genes). */
export function derivedForm(params: FishParams): Partial<FormGenes> {
  const d: Partial<FormGenes> = {};
  const shape = params.body_curve_type;
  const eel = shape === 4 || params.finlet_type === 5;
  switch (shape) {
    case 0: d['section.compression'] = 0.55; break;
    case 1: d['section.compression'] = 0.6; d['section.widthPeak'] = 0.3; break;
    case 2: d['section.compression'] = 0.75; d['section.shoulder'] = 0.45; d['section.widthPeak'] = 0.38; break;
    case 3: d['section.compression'] = 0.3; d['section.dorsalRidge'] = 0.45; d['section.ventralKeel'] = 0.35; d['section.widthPeak'] = 0.32; break;
    case 4: d['section.compression'] = 0.9; d['section.widthPeak'] = 0.25; d['section.shoulder'] = 0.5; break;
    case 5: d['section.compression'] = 0.8; d['section.widthPeak'] = 0.3; break;
  }
  if (params.mouth_position === 1) {
    d['section.bellyFlat'] = 0.55; d['head.snoutFlatten'] = 0.5; d['eye.elevation'] = 0.35;
  }
  if (params.has_moustache && params.moustache_length > 25) {
    d['head.width'] = 1.3; d['head.snoutFlatten'] = 0.6; d['eye.elevation'] = 0.4; d['section.bellyFlat'] = 0.5;
  }
  if (params.scale_type === 9) d['section.bellyFlat'] = 0.6;
  if (params.scale_type === 4 && shape === 2) d['skin.relief'] = 0.15;
  if (params.head_length > 60) { d['head.snoutFlatten'] = d['head.snoutFlatten'] ?? 0.4; d['head.snoutWidth'] = 0.55; }
  if (params.tail_type === 5) d['section.peduncleKeel'] = 0.7;
  if (params.wing_texture_type === 1) d['fins.pectoralSplay'] = 45;
  // Large eyes gather light through large pupils; bottom fish have small ones
  // under a drooping lid.
  const benthic = params.mouth_position === 1 || !!params.has_moustache && params.moustache_length > 25;
  d['pupil.size'] = Math.min(0.7, 0.36 + 0.9 * params.eye_size / params.body_height - (benthic ? 0.08 : 0));
  if (benthic) d['pupil.lid'] = 0.5;
  // Swimming style follows the silhouette and tail.
  d['motion.mode'] = eel ? 0 : params.tail_type === 5 ? 3 : shape === 2 ? 2 : shape === 3 ? 4 : 1;
  return d;
}

/** A seed's form genotype for these line-work parameters. Every gene consumes
 * exactly one sample from `stream(seed, '3d:form')` in declaration order, so
 * the stream is stable; derived values then centre or fix the result. */
export function formGenes(seed: string, params: FishParams): FormGenes {
  const random = stream(seed, '3d:form');
  const derived = derivedForm(params);
  const genes: FormGenes = {};
  for (const group of formGeneGroups()) {
    for (const spec of group.genes) {
      const key = `${group.key}.${spec.key}`;
      let value = spec.sample(random);
      const centre = derived[key];
      if (centre !== undefined) {
        if (spec.kind === 'range') {
          const mid = (spec.min + spec.max) / 2;
          value = centre + (value - mid) * 0.35;
        } else value = centre;
      }
      if (spec.kind === 'range') value = Math.round(value / spec.step) * spec.step;
      genes[key] = clampGene(spec, value);
    }
  }
  return genes;
}

/** Fill missing keys (from `fallback`, else the range midpoint) and clamp every
 * value into its spec. Unknown keys are dropped. */
export function normalizeForm(form: Partial<Genes>, fallback: Partial<Genes> = {}): FormGenes {
  const out: FormGenes = {};
  for (const [key, spec] of formGeneSpecs()) {
    const given = form[key] ?? fallback[key];
    let value: number;
    if (given !== undefined && Number.isFinite(given)) value = given;
    else if (spec.kind === 'range') value = (spec.min + spec.max) / 2;
    else value = 0;
    out[key] = clampGene(spec, value);
  }
  return out;
}

/** A seed's form genes with the inspiration's researched form laid over them. */
export function form_for_preset(seed: string, presetId = 'procedural'): FormGenes {
  const params = parameters_for_preset(seed, presetId);
  const overlay = fishPresets.find(p => p.id === presetId)?.form ?? {};
  return normalizeForm({ ...formGenes(seed, params), ...overlay });
}
