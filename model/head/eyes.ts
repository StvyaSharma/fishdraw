/** Eyes (docs/3d-plan.md §6): an eyeball (sclera + iris, material eye), a domed
 * pupil/lens (material pupil) and a clear cornea shell (material cornea), built
 * on the +Z flank in the eye frame of `HeadLayout.eye`; head.ts mirrors them.
 *
 * Every eye part uses the iris UV convention (plan §16): (0.5, 0.5) is the pupil
 * centre and radius 0.5 the iris edge; u grows toward the tail (+X) and v upward
 * (+Y) as seen on the +Z flank; the sclera continues outward to radius 0.72.
 * (The 2D version's iris rings are painted: model/paint/eye.ts.) */
import { CENTER_X, CENTER_Y, type Body3D } from '../frame3d.ts';
import type { MeshData, Vec3 } from '../types.ts';
import { grid, setAxial, v3 } from '../mesh.ts';
import { clamp, gauss, mix, smoothstep } from '../surface/common.ts';

const TAU = Math.PI * 2;

/** The eyeball and the skin that closes round it (+Z flank). The skin meets the
 * ball along the rim: a circle of the eye's radius on a plane across the axis. */
export class Orbit {
  readonly x: number; readonly y: number; readonly r: number; 
  /** The pupil's outline, in iris radii (anatomy). */
  readonly pupil: (phi: number) => number;
  /** `axis` looks out of the eye; `u` grows tailward and `v` upward seen from outside. */
  readonly axis: Vec3; readonly u: Vec3; readonly v: Vec3;
  readonly rim: Vec3;
  /** Eyeball ellipsoid: semi-axes across (`b`) and along (`c`) the axis. */
  readonly center: Vec3; readonly b: number; readonly c: number;
  /** Polar angle and lateral radius of the iris edge. */
  readonly irisAngle: number; readonly irisRadius: number;
  private readonly outer: number;

  constructor(body: Body3D) {
    const { eye, orbitRoom } = body.anatomy, bulge = body.form['eye.bulge'];
    const { x, y, r } = eye;
    this.x = x; this.y = y; this.r = r; this.pupil = eye.pupil;
    const at = body.attach(x, y, 1), n = at.normal;
    // The eye lies in the skin; elevation turns it up or down.
    const out = v3.norm([0.8 * n[0], 0.8 * n[1] + 0.35 * body.form['eye.elevation'], Math.max(0.8, n[2])]);
    // On a thin head it looks straight out, or the rim would cross the midline.
    const tilt = Math.hypot(out[0], out[1]), k = Math.min(1, 0.4 * at.point[2] / r / Math.max(1e-9, tilt));
    this.axis = v3.norm([out[0] * k, out[1] * k, out[2]]);
    this.u = v3.norm(v3.sub([1, 0, 0], v3.scale(this.axis, this.axis[0])));
    this.v = v3.cross(this.axis, this.u);
    this.b = 1.12 * r;
    this.c = Math.min(0.36 * r * (1 + 0.5 * bulge), 0.8 * at.point[2]);
    // The rim is as high as the skin round it: a big eye on a round head sinks
    // into the head's curve instead of standing on it.
    let height = 0;
    for (let k = 0; k < 16; k++) {
      const c = Math.cos(k / 8 * Math.PI), s = Math.sin(k / 8 * Math.PI);
      const q = v3.add(at.point, v3.add(v3.scale(this.u, 1.1 * r * c), v3.scale(this.v, 1.1 * r * s)));
      height += v3.dot(v3.sub(body.attach(q[0] + CENTER_X, CENTER_Y - q[1], 1).point, at.point), this.axis) / 16;
    }
    this.rim = [at.point[0], at.point[1], at.point[2] + (height + 0.1 * r * bulge) * this.axis[2]];
    this.center = v3.sub(this.rim, v3.scale(this.axis, this.c * Math.sqrt(1 - (r / this.b) ** 2)));
    this.irisRadius = eye.iris * r;
    this.irisAngle = Math.asin(this.irisRadius / this.b);
    this.outer = Math.min(1.9 * r, orbitRoom);
  }

  /** Distance from the eye's axis at side view (x, y), in the rim's plane. */
  private radial(x: number, y: number): [rho: number, z: number] {
    const dx = x - this.x, dy = this.y - y, a = this.axis;
    const dz = -(a[0] * dx + a[1] * dy) / a[2];
    return [Math.hypot(dx, dy, dz), this.rim[2] + dz];
  }
  /** Signed distance outside the circle of `k` eye radii (for mesh edges along the orbit). */
  ring(x: number, y: number, k: number): number { return this.radial(x, y)[0] - k * this.r; }

  /** The skin half-width z brought to the rim: a lid round the ball, tucked under it inside. */
  close(x: number, y: number, z: number, edge: number): number {
    const r = this.r;
    if (Math.abs(x - this.x) > this.outer || Math.abs(y - this.y) > this.outer) return z;
    const [rho, rim] = this.radial(x, y);
    const w = edge * (1 - smoothstep(1.15 * r, this.outer, rho));
    if (w <= 0) return z;
    const lid = 0.09 * r * gauss((rho - 1.12 * r) / (0.11 * r)) - 0.25 * r * smoothstep(r, 0.8 * r, rho);
    return Math.max(0.1 * z, mix(z, rim + lid, w));
  }
}

interface Shell { b: number; c: number; center: Vec3 }

function shellPoint(e: Orbit, sh: Shell, alpha: number, phi: number, lift: number): { p: Vec3; n: Vec3 } {
  const ca = Math.cos(alpha), sa = Math.sin(alpha), cp = Math.cos(phi), sp = Math.sin(phi);
  const radial: Vec3 = [e.u[0] * cp + e.v[0] * sp, e.u[1] * cp + e.v[1] * sp, e.u[2] * cp + e.v[2] * sp];
  const n0: Vec3 = [e.axis[0] * ca / sh.c + radial[0] * sa / sh.b, e.axis[1] * ca / sh.c + radial[1] * sa / sh.b, e.axis[2] * ca / sh.c + radial[2] * sa / sh.b];
  const l = Math.hypot(...n0) || 1;
  const n: Vec3 = [n0[0] / l, n0[1] / l, n0[2] / l];
  const p: Vec3 = [
    sh.center[0] + e.axis[0] * sh.c * ca + radial[0] * sh.b * sa + n[0] * lift,
    sh.center[1] + e.axis[1] * sh.c * ca + radial[1] * sh.b * sa + n[1] * lift,
    sh.center[2] + e.axis[2] * sh.c * ca + radial[2] * sh.b * sa + n[2] * lift,
  ];
  return { p, n };
}

function irisUV(e: Orbit, alpha: number, phi: number): [number, number] {
  const rho = Math.min(0.72, 0.5 * alpha / e.irisAngle);
  return [0.5 + rho * Math.cos(phi), 0.5 + rho * Math.sin(phi)];
}

export interface EyeMeshes { ball: MeshData; pupil: MeshData; cornea: MeshData }

export function eyeMeshes(e: Orbit, segments: number, axial: (X: number) => number): EyeMeshes {
  const seg = Math.max(8, segments);
  const rows = seg + 1, cols = 2 * seg + 1;
  const ball: Shell = { b: e.b, c: e.c, center: e.center };
  // The iris lies nearly flat, well under the cornea's dome.
  const rimHeight = e.c * Math.cos(e.irisAngle);
  const sink = (p: Vec3): Vec3 => {
    const h = v3.dot(v3.sub(p, e.center), e.axis) - rimHeight;
    return h > 0 ? v3.sub(p, v3.scale(e.axis, 0.55 * h)) : p;
  };
  const ballMesh = grid(rows, cols, (i, j) => {
    const alpha = Math.PI * i / seg, phi = TAU * j / (cols - 1);
    const { p, n } = shellPoint(e, ball, alpha, phi, 0);
    return { position: sink(p), normal: n, uv: irisUV(e, alpha, phi) };
  }, { flip: true });

  // Pupil with the lens bulging through it.
  const pupilShell: Shell = { b: e.b + 0.004 * e.r, c: e.c + 0.004 * e.r, center: e.center };
  const prow = Math.max(4, Math.ceil(seg / 3)) + 1;
  const pupilMesh = grid(prow, cols, (i, j) => {
    const t = i / (prow - 1), phi = TAU * j / (cols - 1);
    const rp = e.irisRadius * e.pupil(phi);
    const ap = Math.asin(clamp(rp / pupilShell.b, 0.02, 0.95));
    const alpha = t * ap;
    const { p, n } = shellPoint(e, pupilShell, alpha, phi, 0.07 * e.r * (1 - t * t));
    return { position: sink(p), normal: n, uv: irisUV(e, alpha, phi) };
  }, { flip: true });

  // Cornea: a spherical dome over the iris, its edge tucked under the lid.
  const edge = 1.04 * e.r, height = Math.max(0.42 * e.r, e.c * 1.15 - v3.dot(v3.sub(e.rim, e.center), e.axis));
  const R = (edge * edge + height * height) / (2 * height);
  const corneaShell: Shell = { b: R, c: R, center: v3.add(e.rim, v3.scale(e.axis, height - R - 0.06 * e.r)) };
  const crow = Math.max(6, Math.ceil(seg / 2)) + 1;
  const aMax = Math.asin(Math.min(1, edge / R));
  const corneaMesh = grid(crow, cols, (i, j) => {
    const alpha = aMax * i / (crow - 1), phi = TAU * j / (cols - 1);
    const { p, n } = shellPoint(e, corneaShell, alpha, phi, 0);
    return { position: p, normal: n, uv: irisUV(e, alpha, phi) };
  }, { flip: true });
  // On very thin heads the hidden back of the eyeball would cross the midline:
  // flatten it against a plane just short of it instead.
  const zMin = 0.04 * Math.max(1e-3, e.rim[2]);
  for (const m of [ballMesh, pupilMesh, corneaMesh]) {
    for (let i = 2; i < m.positions.length; i += 3) if (m.positions[i] < zMin) m.positions[i] = zMin;
    setAxial(m, axial);
  }
  return { ball: ballMesh, pupil: pupilMesh, cornea: corneaMesh };
}
