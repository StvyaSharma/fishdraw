import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useDialKitController, type DialConfig } from 'dialkit';
import { colour_for_preset, parameters_for_preset } from '../presets.ts';
import { isOutputFormat, serialize } from '../formats.ts';
import type { FishParams } from '../fishdraw.ts';
import type { Genes, PaintPlan } from '../colour/index.ts';
import { formGeneGroups, form_for_preset, motionModeOptions } from '../model/genes.ts';
import type { FishModel } from '../model/types.ts';
import { motionSpec } from '../model/motion.ts';
import { controlConfig, parameterOverrides } from './controls.ts';
import { colourControlConfig, colourOverrides, geneControlConfig, geneOverrides } from './colourControls.ts';
import { artwork, type Artwork, type ArtworkRequest } from './artwork.ts';
import type { ArtworkReply } from './artwork.worker.ts';
import { ModelView } from './viewer/ModelView.tsx';
import { lookOptions, modelFormats, type ModelFormat } from './viewer/looks.ts';
import type { Look, ViewerSettings } from './viewer/scene.ts';

import type { View } from './view.ts';

function download(content: string | Blob | Uint8Array, filename: string, type: string) {
  const blob = content instanceof Blob ? content : new Blob([content as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const fileName = (seed: string) => seed.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'fish';

/** Hosts the shared p5.brush canvas and repaints when the plan changes. */
function Painting({ plan, seed }: { plan: PaintPlan; seed: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    if (!host.current) return;
    const element = host.current;
    setBusy(true);
    const controller = new AbortController();
    // p5.brush loads only when a painting is first shown.
    import('./paint.ts').then(async ({ paint, paintCanvas }) => {
      if (controller.signal.aborted) return;
      const canvas = paintCanvas(element);
      canvas.setAttribute('aria-label', `Watercolour painting of a procedural fish named ${seed}`);
      if (await paint(plan, seed, controller.signal)) setBusy(false);
    });
    return () => controller.abort();
  }, [plan, seed]);
  return <div ref={host} className="painting" aria-busy={busy} />;
}


type Outcome = Artwork | { error: string };

/** One worker for the page; only the newest request's answer is shown. A 3D
 * request is answered twice (preview, then full detail): `settled` turns true
 * with the last answer. */
let worker: Worker | null = null;
let nextId = 0;
function useArtwork(request: ArtworkRequest) {
  const [state, setState] = useState<{ result: Outcome | null; pending: boolean; settled: boolean }>({ result: null, pending: true, settled: false });
  useEffect(() => {
    worker ??= new Worker(new URL('./artwork.worker.ts', import.meta.url), { type: 'module' });
    const id = ++nextId;
    setState(s => ({ ...s, pending: true, settled: false }));
    const listen = (event: MessageEvent<ArtworkReply>) => {
      const { id: replyId, result, error } = event.data;
      if (replyId !== id) return;
      if (error) console.error(error);
      setState(s => {
        // A failed full-detail build keeps the preview it follows.
        if (!result && s.result && 'kind' in s.result && s.result.kind === 'model' && !s.pending) return { ...s, settled: true };
        const outcome = result ?? { error: 'Unable to draw this combination. Reset the parameters or try another seed.' };
        return { result: outcome, pending: false, settled: !(result?.kind === 'model' && result.detail === 'preview') };
      });
    };
    // A worker that fails to load or throws outside a request would otherwise leave the view busy forever.
    const crash = (event: ErrorEvent) => {
      console.error(event.message);
      setState({ result: { error: 'Unable to draw this combination. Reset the parameters or try another seed.' }, pending: false, settled: true });
      current.terminate();
      if (worker === current) worker = null;
    };
    const current = worker;
    current.addEventListener('message', listen);
    current.addEventListener('error', crash);
    current.postMessage({ id, request });
    return () => { current.removeEventListener('message', listen); current.removeEventListener('error', crash); };
  }, [request]);
  return state;
}

export function FishEditor({ seed, presetId, view }: { seed: string; presetId: string; view: View }) {
  const painted = view === 'watercolour';
  const modelled = view === 'model';
  const baseParams = useMemo(() => parameters_for_preset(seed, presetId), [seed, presetId]);
  const config = useMemo(() => ({
    ...controlConfig(baseParams),
    reset: { type: 'action' },
    export: {
      _collapsed: true,
      format: { type: 'select', options: ['png', 'svg', 'smil', 'json', 'csv', 'ps'], default: 'png' },
      speed: [1, 0.5, 4, 0.5],
      download: { type: 'action' },
    },
  } satisfies DialConfig), [baseParams]);
  const dial = useDialKitController('Anatomy', config, {
    onAction(path) {
      if (path === 'reset') dial.resetValues();
      if (path === 'export.download') {
        const values = dial.getValues();
        const format = values.export.format;
        const filename = fileName(seed);
        if (format === 'png') {
          const save = (canvas: HTMLCanvasElement) => canvas.toBlob(blob => blob && download(blob, `${filename}.png`, 'image/png'), 'image/png');
          if (modelled) { void saveModelStill(filename); return; }
          if (painted) { const canvas = document.querySelector<HTMLCanvasElement>('#fish-painting'); if (canvas) save(canvas); return; }
          // The line drawing rasterises at twice its size.
          const img = document.querySelector<HTMLImageElement>('#root > img');
          if (!img) return;
          const canvas = Object.assign(document.createElement('canvas'), { width: 1040, height: 640 });
          canvas.getContext('2d')!.drawImage(img, 0, 0, 1040, 640);
          save(canvas);
          return;
        }
        if (!isOutputFormat(format)) return;
        const art = artwork({
          seed, view: view === 'lines' ? 'lines' : 'engraved',
          params: { ...baseParams, ...parameterOverrides(values) },
          genes: { ...baseGenes, ...colourOverrides(colour.getValues() as Record<string, unknown>) },
        });
        if (art.kind !== 'svg') return;
        const extension = format === 'smil' ? 'svg' : format;
        const type = format === 'svg' || format === 'smil' ? 'image/svg+xml' : format === 'json' ? 'application/json' : 'text/plain';
        // Coloured views export the engraved colour: one pen per pigment.
        download(serialize(art.drawing, format, values.export.speed, art.colors), `${filename}.${extension}`, type);
      }
    },
  });
  // After Anatomy, so the Colour panel sits below it.
  const baseGenes = useMemo(() => colour_for_preset(seed, presetId), [seed, presetId]);
  // A stable config: DialKit re-registers (and reorders) a panel whose config changes identity.
  const colourConfig = useMemo(() => ({
    ...colourControlConfig(baseGenes),
    resetColour: { type: 'action', label: 'Reset colour' },
  } as DialConfig), [baseGenes]);
  const colour = useDialKitController('Colour', colourConfig, {
    onAction(path) { if (path === 'resetColour') colour.resetValues(); },
  });
  const values = useDeferredValue(dial.values);
  const colourValues = useDeferredValue(colour.values) as Record<string, unknown>;
  const params = useMemo(() => ({ ...baseParams, ...parameterOverrides(values) }), [baseParams, values]);
  const genes = useMemo(() => ({ ...baseGenes, ...colourOverrides(colourValues) }), [baseGenes, colourValues]);
  const editing = values !== dial.values;
  // Children's effects run before their parent's: wait one commit so Anatomy
  // and Colour register first and the 3D panels sit below them.
  const [registered, setRegistered] = useState(false);
  useEffect(() => { if (modelled) setRegistered(true); }, [modelled]);

  if (modelled && !registered) return <div className="model" aria-busy="true" />;
  if (modelled) return <ModelEditor seed={seed} presetId={presetId} params={params} genes={genes} editing={editing} />;
  return <Drawing request={{ seed, view, params, genes }} editing={editing} />;
}

/** The 2D views: SVG line work, engraved colour, or the watercolour painting. */
function Drawing({ request, editing }: { request: ArtworkRequest; editing: boolean }) {
  const stable = useMemo(() => request, [request.seed, request.view, request.params, request.genes]);
  const { result, pending } = useArtwork(stable);
  const { seed, view } = request;
  if (!result) return <div className="placeholder" aria-busy="true" />;
  if ('error' in result) return <p role="alert">{result.error}</p>;
  if (result.kind === 'painting') return <Painting plan={result.plan} seed={seed} />;
  if (result.kind !== 'svg') return <div className="placeholder" aria-busy="true" />;
  return <img
    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svg)}`}
    alt={`Procedural fish drawing named ${seed}${view === 'engraved' ? ', engraved in colour' : ''}`}
    width="520"
    height="320"
    aria-busy={pending || editing}
  />;
}

/** model/export/ is written separately: load it if it is there, so the editor
 * builds either way. Exporters may return bytes, text, or a promise of either. */
type Exported = Uint8Array | ArrayBuffer | string | { obj: string; mtl?: string };
interface ExportModule {
  exportGLB?: (model: FishModel) => Exported | Promise<Exported>;
  exportSTL?: (model: FishModel) => Exported | Promise<Exported>;
  exportOBJ?: (model: FishModel) => Exported | Promise<Exported>;
}
const exportModules = import.meta.glob<ExportModule>('../model/export/index.ts');
async function loadExporters(): Promise<ExportModule | null> {
  const load = exportModules['../model/export/index.ts'];
  return load ? load() : null;
}

async function saveModelStill(filename: string) {
  const { currentViewer } = await import('./viewer/scene.ts');
  const blob = await currentViewer()?.snapshot();
  if (blob) download(blob, `${filename}.png`, 'image/png');
}

const MIME: Record<ModelFormat, string> = {
  glb: 'model/gltf-binary', stl: 'model/stl', obj: 'model/obj', png: 'image/png', webm: 'video/webm',
};

/** The model as the Motion panel animates it: exports carry the panel's
 * swimming (mode, speed, amplitude), not the seed's. */
function withMotion(model: FishModel | null, values: { mode: string | number; speed: number; amplitude: number }): FishModel | null {
  if (!model) return model;
  const genes = { 'motion.mode': Number(values.mode), 'motion.speed': values.speed, 'motion.amplitude': values.amplitude };
  const form = { ...model.form, ...genes };
  return { ...model, form, motion: motionSpec(form, { xStart: model.motion.axialOrigin, length: model.motion.axialLength }) };
}

async function saveModel(model: FishModel | null, format: ModelFormat, filename: string) {
  if (format === 'png') return saveModelStill(filename);
  if (format === 'webm') {
    const { currentViewer } = await import('./viewer/scene.ts');
    const blob = await currentViewer()?.record();
    if (blob) download(blob, `${filename}.webm`, MIME.webm);
    else console.warn('This browser cannot record the canvas (MediaRecorder or WebM is missing).');
    return;
  }
  if (!model) return;
  const exporters = await loadExporters();
  const exporter = exporters?.[format === 'glb' ? 'exportGLB' : format === 'stl' ? 'exportSTL' : 'exportOBJ'];
  if (!exporter) { console.warn(`3D export (${format}) is not available in this build.`); return; }
  const out = await exporter(model);
  if (typeof out === 'object' && 'obj' in out) {
    download(out.obj, `${filename}.obj`, MIME.obj);
    if (out.mtl) download(out.mtl, `${filename}.mtl`, 'text/plain');
    return;
  }
  download(out instanceof ArrayBuffer ? new Uint8Array(out) : out, `${filename}.${format}`, MIME[format]);
}

/** The 3D view with its Form, Motion and Look panels (registered below
 * Anatomy and Colour, and only while the model is shown). */
function ModelEditor({ seed, presetId, params, genes, editing }: {
  seed: string; presetId: string; params: FishParams; genes: Genes; editing: boolean;
}) {
  const baseForm = useMemo(() => form_for_preset(seed, presetId), [seed, presetId]);
  const shapeGroups = useMemo(() => formGeneGroups().filter(g => g.key !== 'motion'), []);
  const formConfig = useMemo(() => ({
    ...geneControlConfig(baseForm, shapeGroups, ['section']),
    resetForm: { type: 'action', label: 'Reset form' },
  } as DialConfig), [baseForm, shapeGroups]);
  const form = useDialKitController('Form', formConfig, {
    onAction(path) { if (path === 'resetForm') form.resetValues(); },
  });

  const motionConfig = useMemo(() => ({
    swim: true,
    turntable: false,
    mode: { type: 'select', options: motionModeOptions.map(o => ({ value: String(o.id), label: o.label })), default: String(baseForm['motion.mode']) },
    speed: [baseForm['motion.speed'], 0, 2, 0.01],
    amplitude: [baseForm['motion.amplitude'], 0, 2, 0.01],
    resetMotion: { type: 'action', label: 'Reset motion' },
  } satisfies DialConfig), [baseForm]);
  const motion = useDialKitController('Motion', motionConfig, {
    onAction(path) { if (path === 'resetMotion') motion.resetValues(); },
  });

  const latest = useRef<FishModel | null>(null);
  const lookConfig = useMemo(() => ({
    look: { type: 'select', options: [...lookOptions], default: 'realistic' },
    underwater: false,
    exposure: [1, 0.3, 2.5, 0.05],
    save: {
      _collapsed: true,
      format: { type: 'select', options: [...modelFormats], default: 'glb' },
      download: { type: 'action', label: 'Download 3D' },
    },
    resetLook: { type: 'action', label: 'Reset look' },
  } satisfies DialConfig), []);
  const look = useDialKitController('Look', lookConfig, {
    onAction(path) {
      if (path === 'resetLook') look.resetValues();
      if (path === 'save.download') void saveModel(withMotion(latest.current, motion.getValues()), look.getValues().save.format as ModelFormat, fileName(seed));
    },
  });

  // Motion is animated by the viewer alone: only shape genes rebuild the model.
  const formValues = useDeferredValue(form.values) as Record<string, unknown>;
  const shape = useMemo(() => ({ ...baseForm, ...geneOverrides(formValues, shapeGroups) }), [baseForm, formValues, shapeGroups]);
  const request = useMemo<ArtworkRequest>(() => ({ seed, view: 'model', params, genes, form: shape }), [seed, params, genes, shape]);
  const { result, pending, settled } = useArtwork(request);

  const m = motion.values, l = look.values;
  const settings = useMemo<ViewerSettings>(() => ({
    look: l.look as Look, underwater: l.underwater, exposure: l.exposure,
    swim: m.swim, turntable: m.turntable,
    motion: { mode: Number(m.mode), speed: m.speed, amplitude: m.amplitude },
  }), [l.look, l.underwater, l.exposure, m.swim, m.turntable, m.mode, m.speed, m.amplitude]);

  if (!result) return <div className="model" aria-busy="true" />;
  if ('error' in result) return <p role="alert">{result.error}</p>;
  if (result.kind !== 'model') return <div className="model" aria-busy="true" />;
  latest.current = result.model;
  return <ModelView
    model={result.model}
    seed={seed}
    building={pending || !settled || editing || formValues !== form.values}
    settings={settings}
  />;
}
