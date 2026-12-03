import { useEffect, useRef, useState } from 'react';
import type { FishModel } from '../../model/types.ts';
import type { FishViewer, ViewerSettings } from './scene.ts';

/** Follows the user's motion preference: reduced motion stops swimming and the turntable. */
function usePrefersReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const list = matchMedia(query);
    const change = () => setReduced(list.matches);
    list.addEventListener('change', change);
    return () => list.removeEventListener('change', change);
  }, []);
  return reduced;
}

/** Hosts the shared three.js canvas. `three` loads only when a model is first shown. */
export function ModelView({ model, seed, building, settings }: {
  model: FishModel; seed: string; building: boolean; settings: ViewerSettings;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [viewer, setViewer] = useState<FishViewer | null>(null);
  const [drawn, setDrawn] = useState<FishModel | null>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    let alive = true;
    let attached: FishViewer | null = null;
    import('./scene.ts').then(({ getViewer }) => {
      if (!alive || !host.current) return;
      attached = getViewer();
      attached.attach(host.current);
      setViewer(attached);
    });
    return () => { alive = false; attached?.detach(); };
  }, []);

  useEffect(() => {
    viewer?.setLabel(`3D model of a procedural fish named ${seed}`);
  }, [viewer, seed]);

  useEffect(() => {
    if (!viewer) return;
    viewer.setSettings({ ...settings, swim: settings.swim && !reduced, turntable: settings.turntable && !reduced });
  }, [viewer, settings, reduced]);

  useEffect(() => {
    if (!viewer) return;
    let alive = true;
    viewer.setModel(model);
    // Busy until this model has reached the screen.
    viewer.rendered().then(() => { if (alive) setDrawn(model); });
    return () => { alive = false; };
  }, [viewer, model]);

  return <div ref={host} className="model" aria-busy={building || drawn !== model} />;
}
