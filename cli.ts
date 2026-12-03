import { writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { binomen, generate, main, parameters_for_seed, type Drawing, type FishParams } from './fishdraw.ts';
import { colour_for_preset, fishInspirations, fishPresets, generate_preset, parameters_for_preset } from './presets.ts';
import { colourPlan } from './colour/index.ts';
import { engrave } from './colour/engrave.ts';
import { fishTraits } from './traits/index.ts';
import { formats, isModelFormat, isOutputFormat, modelFormats, serialize, type ModelFormat, type OutputFormat } from './formats.ts';
import { build, formGenes, formGeneSpecs, motionModes, normalizeForm, type FormGenes } from './model/index.ts';
import { encodePNGSync, exportGLBSync, exportOBJ, exportSTL, objTextureFiles } from './model/export/index.ts';

/** Parses one `--form key=value` override, validated against the form gene specs
 * (out-of-range values are errors, not silently clamped). */
export function parseFormOverride(text: string): [string, number] {
  const eq = text.indexOf('=');
  if (eq <= 0) throw new Error(`Invalid --form override: ${text}. Use key=value, e.g. section.compression=0.3.`);
  const key = text.slice(0, eq).trim(), raw = text.slice(eq + 1).trim();
  const spec = formGeneSpecs().get(key);
  if (!spec) throw new Error(`Unknown form gene: ${key}. Use --list-form.`);
  if (spec.kind === 'choice') {
    const named = spec.options.find(o => o.label.toLowerCase() === raw.toLowerCase() || motionModes[o.id] === raw.toLowerCase());
    const id = named ? named.id : raw === '' ? NaN : Number(raw);
    if (!spec.options.some(o => o.id === id)) {
      throw new Error(`Invalid value for form gene ${key}: ${raw}. Use one of ${spec.options.map(o => `${o.id} (${o.label.toLowerCase()})`).join(', ')}.`);
    }
    return [key, id];
  }
  const value = raw === '' ? NaN : Number(raw);
  if (spec.kind === 'range') {
    if (!(Number.isFinite(value) && value >= spec.min && value <= spec.max)) {
      throw new Error(`Invalid value for form gene ${key}: ${raw}. Expected a number from ${spec.min} to ${spec.max}.`);
    }
  } else if (value !== 0 && value !== 1) throw new Error(`Invalid value for form gene ${key}: ${raw}. Expected 0 or 1.`);
  return [key, value];
}

/** A seed's form genes for these (possibly overridden) line-work parameters,
 * with the inspiration's researched form, then explicit overrides, laid over them. */
export function cliForm(seed: string, preset: string, params: FishParams, overrides: Partial<FormGenes> = {}): FormGenes {
  const researched = fishPresets.find(p => p.id === preset)?.form ?? {};
  return normalizeForm({ ...formGenes(seed, params), ...researched, ...overrides });
}

function usage() {
  return [
    `Usage: bun cli.ts [--seed "Fish name"] [--preset ${fishInspirations.map(p => p.id).join('|')}] [--shape KEY] [--texture KEY] [--pattern KEY] [--tail KEY] [--colour] [--format ${[...formats, ...modelFormats].join('|')}] [--speed 2]`,
    '       3D formats also take [--detail preview|full] [--form key=value]... [--mtl fish.mtl]',
    "--colour engraves the seed's colouring as hatching, one pen per pigment.",
    '--format glb|stl|obj builds the 3D specimen: glb (binary glTF 2.0 with PBR textures) and stl (binary, for printing) write bytes to stdout; obj prints OBJ text.',
    '--detail sets the 3D mesh and texture resolution (default full).',
    '--form overrides one form gene, e.g. --form section.compression=0.3 --form motion.mode=thunniform; repeat it for several.',
    '--mtl writes the OBJ materials to that path, with their PNG textures beside it.',
    'Use --list-presets, --list-traits or --list-form to discover available choices.',
  ].join('\n');
}

function listForm() {
  return [...formGeneSpecs()].map(([key, spec]) => {
    const values = spec.kind === 'range' ? `${spec.min}–${spec.max}`
      : spec.kind === 'choice' ? spec.options.map(o => `${o.id}=${o.label.toLowerCase()}`).join(' ') : '0|1';
    return `${key}\t${values}\t${spec.label}`;
  }).join('\n');
}

/** Runs the CLI and returns what it prints: text, or bytes for glb/stl. */
export function execute(args: string[]): string | Uint8Array {
  let seed: string | undefined;
  let format: OutputFormat | ModelFormat = 'svg';
  let speed = 1;
  let preset = 'procedural';
  let colour = false;
  let detail: 'preview' | 'full' = 'full';
  let detailGiven = false;
  let mtlPath: string | undefined;
  const overrides: Partial<FishParams> = {};
  const formOverrides: Partial<FormGenes> = {};
  const selectors = {
    '--shape': { entries: fishTraits.shapes, param: 'body_curve_type' },
    '--texture': { entries: fishTraits.textures, param: 'scale_type' },
    '--pattern': { entries: fishTraits.markings, param: 'pattern_type' },
    '--tail': { entries: fishTraits.tails, param: 'tail_type' },
  } as const;
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === '--help' || option === '-h') return usage();
    if (option === '--list-presets') return fishInspirations.map(p => `${p.id}\t${p.label}: ${p.description}`).join('\n');
    if (option === '--list-traits') return JSON.stringify(Object.fromEntries(Object.entries(fishTraits).map(([key, entries]) => [key, entries.map(({ id, key, label }) => ({ id, key, label }))])), null, 2);
    if (option === '--list-form') return listForm();
    if (option === '--colour' || option === '--color') { colour = true; continue; }
    if (!['--seed', '--format', '--speed', '--preset', '--detail', '--form', '--mtl', ...Object.keys(selectors)].includes(option)) throw new Error(`Unknown option: ${option}`);
    const value = args[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${option}`);
    if (option === '--seed') seed = value;
    if (option === '--preset') {
      if (!fishInspirations.some(p => p.id === value)) throw new Error(`Unknown fish inspiration: ${value}.`);
      preset = value;
    }
    if (option in selectors) {
      const selector = selectors[option as keyof typeof selectors];
      const trait = selector.entries.find(t => t.key === value);
      if (!trait) throw new Error(`Unknown ${option.slice(2)}: ${value}. Use --list-traits.`);
      overrides[selector.param] = trait.id;
    }
    if (option === '--format') {
      if (!isOutputFormat(value) && !isModelFormat(value)) throw new Error(`Unknown format: ${value}`);
      format = value;
    }
    if (option === '--speed') {
      speed = Number(value);
      if (!Number.isFinite(speed) || speed <= 0) throw new Error('Speed must be a positive number.');
    }
    if (option === '--detail') {
      if (value !== 'preview' && value !== 'full') throw new Error(`Unknown detail: ${value}. Use preview or full.`);
      detail = value;
      detailGiven = true;
    }
    if (option === '--form') {
      const [key, gene] = parseFormOverride(value);
      formOverrides[key] = gene;
    }
    if (option === '--mtl') mtlPath = value;
  }
  if (isModelFormat(format)) {
    if (mtlPath !== undefined && format !== 'obj') throw new Error('--mtl only applies to --format obj.');
    if (seed === undefined) {
      parameters_for_seed(crypto.randomUUID());
      seed = binomen();
    }
    // 3D models are always painted from the colour genes; --colour is implied.
    const params: FishParams = { ...parameters_for_preset(seed, preset), ...overrides };
    const fish = generate(seed, params);
    const form = cliForm(seed, preset, params, formOverrides);
    const model = build({ seed, params, genes: colour_for_preset(seed, preset), form, fish }, { detail });
    if (format === 'glb') return exportGLBSync(model);
    if (format === 'stl') return exportSTL(model);
    if (mtlPath === undefined) return exportOBJ(model).obj;
    const stem = basename(mtlPath).replace(/\.mtl$/i, '');
    const files = objTextureFiles(model, stem);
    const { obj, mtl } = exportOBJ(model, { mtlName: basename(mtlPath), textureFiles: files });
    writeFileSync(mtlPath, mtl);
    for (const [key, file] of Object.entries(files)) writeFileSync(join(dirname(mtlPath), file), encodePNGSync(model.textures[key]));
    return obj;
  }
  if (detailGiven || Object.keys(formOverrides).length || mtlPath !== undefined) {
    throw new Error(`--detail, --form and --mtl only apply to 3D formats (${modelFormats.join(', ')}).`);
  }
  let drawing: Drawing;
  let colors: string[] | undefined;
  if (preset === 'procedural' && Object.keys(overrides).length === 0 && !colour) {
    drawing = main(seed);
  } else {
    if (seed === undefined) {
      parameters_for_seed(crypto.randomUUID());
      seed = binomen();
    }
    const fish = generate_preset(seed, preset, overrides);
    drawing = fish.polylines;
    if (colour) ({ strokes: drawing, colors } = engrave(colourPlan(fish, colour_for_preset(seed, preset), seed)));
  }
  return serialize(drawing, format, speed, colors);
}

/** The CLI's text output (every 2D format, obj and the list/help commands).
 * Binary formats (glb, stl) throw here: use `execute`. */
export function run(args: string[]): string {
  const out = execute(args);
  if (typeof out !== 'string') throw new Error('This format is binary: use execute() or redirect the command line output to a file.');
  return out;
}

if (import.meta.main) {
  try {
    const out = execute(Bun.argv.slice(2));
    if (typeof out === 'string') console.log(out);
    else await Bun.write(Bun.stdout, out);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
