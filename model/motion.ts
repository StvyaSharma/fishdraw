/** Swimming: MotionSpec from the motion form genes, and the swimming midline (docs/3d-plan.md §11). */
import { motionModes, type FormGenes, type MotionSpec } from './types.ts';

const MODE_SHAPES: Record<MotionSpec['mode'], { frequency: number; wavelength: number; head: number; tail: number; exponent: number; flap: number }> = {
  anguilliform: { frequency: 1.1, wavelength: 0.65, head: 0.035, tail: 0.1, exponent: 1, flap: 0 },
  subcarangiform: { frequency: 1.6, wavelength: 1.0, head: 0.01, tail: 0.09, exponent: 2, flap: 0.1 },
  carangiform: { frequency: 2.0, wavelength: 1.2, head: 0.006, tail: 0.08, exponent: 3, flap: 0.05 },
  thunniform: { frequency: 2.6, wavelength: 1.4, head: 0.002, tail: 0.07, exponent: 5, flap: 0 },
  labriform: { frequency: 1.2, wavelength: 1.5, head: 0.002, tail: 0.015, exponent: 3, flap: 1 },
};

/** The swimming description for form genes (only `motion.*` are read) and a
 * body's axial extent. Light enough for the main thread (the editor's exports). */
export function motionSpec(form: FormGenes, body: { xStart: number; length: number }): MotionSpec {
  const mode = motionModes[Math.round(form['motion.mode'])] ?? 'subcarangiform';
  const shape = MODE_SHAPES[mode];
  const amplitude = form['motion.amplitude'];
  return {
    mode,
    frequency: shape.frequency * form['motion.speed'],
    wavelength: shape.wavelength,
    envelope: { head: shape.head * amplitude, tail: shape.tail * amplitude, exponent: shape.exponent },
    axialOrigin: body.xStart,
    axialLength: body.length,
    pectoralFlap: 0.45 * shape.flap * amplitude,
  };
}

/** Points of the midline, snout tip → peduncle end. */
export const MIDLINE = 65;

/** The midline at `time` (s), bent by `amount` (0 straight … 1 swimming): X, Z
 * and heading at equal steps of length. The heading is the slope of the
 * travelling wave and the points follow it step by step, so the body bends and
 * never stretches. Ahead of the snout and behind the peduncle it runs straight on. */
export function midline(m: MotionSpec, time: number, amount: number, out = new Float32Array(3 * MIDLINE)): Float32Array {
  const { head, tail, exponent } = m.envelope, k = 2 * Math.PI / m.wavelength, step = m.axialLength / (MIDLINE - 1);
  const phase = -2 * Math.PI * m.frequency * time;
  let x = m.axialOrigin, z = amount * m.axialLength * head * Math.sin(phase), last = 0;
  for (let i = 0; i < MIDLINE; i++) {
    const a = i / (MIDLINE - 1), ph = k * a + phase;
    const slope = (tail - head) * exponent * a ** (exponent - 1) * Math.sin(ph) + (head + (tail - head) * a ** exponent) * k * Math.cos(ph);
    const heading = Math.atan(amount * slope);
    if (i) { x += step * Math.cos((heading + last) / 2); z += step * Math.sin((heading + last) / 2); }
    out[i * 3] = x; out[i * 3 + 1] = z; out[i * 3 + 2] = last = heading;
  }
  return out;
}
