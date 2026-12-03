/** The three.js specimen viewer (docs/3d-plan.md §11). The only web module
 * that imports `three`; ModelView loads it lazily. One renderer serves the
 * page (WebGL contexts are scarce), re-parented into whichever host mounts. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MIDLINE, midline, motionSpec } from '../../model/motion.ts';
import { MATERIAL, type FishModel, type MaterialDef, type ModelPart, type MotionSpec, type TextureMap } from '../../model/types.ts';
import { backdropTexture, contactShadowTexture, studioEnvironment } from './studio.ts';
import { CAUSTIC_GLSL, INK_FRAGMENT, NPR_VERTEX, OUTLINE_FRAGMENT, SWIM_VERTEX_HEAD, WATERCOLOUR_FRAGMENT } from './shaders.ts';

/** Looks: physically based, engraved ink, or watercolour (labels in looks.ts). */
export type Look = 'realistic' | 'ink' | 'watercolour';

export interface ViewerSettings {
  look: Look;
  underwater: boolean;
  exposure: number;
  swim: boolean;
  turntable: boolean;
  /** Form genes `motion.mode` (index into motionModes), `motion.speed`, `motion.amplitude`. */
  motion: { mode: number; speed: number; amplitude: number };
}

export const defaultSettings: ViewerSettings = {
  look: 'realistic', underwater: false, exposure: 1, swim: true, turntable: false,
  motion: { mode: 1, speed: 1, amplitude: 1 },
};

const TURNTABLE_SECONDS = 14;
const PAPER = '#f3ede1';
const INK = '#1d1a17';
const SEPIA = '#4a3b2c';
const WATER = '#124a60';

interface PartView {
  part: ModelPart;
  geometry: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  outline?: THREE.Mesh;
}

/** Uniforms shared by every fish material: updating one object animates all. */
function sharedUniforms() {
  return {
    uTime: { value: 0 },
    uMidline: { value: new Float32Array(3 * MIDLINE) },
    uAxis: { value: new THREE.Vector2(0, 1) },
    uFlap: { value: 0 },
    uUnderwater: { value: 0 },
    uCausticScale: { value: 0.02 },
    uLightDir: { value: new THREE.Vector3(0, 1, 0) },
    uResolution: { value: new THREE.Vector2(1, 1) },
  };
}
type Shared = ReturnType<typeof sharedUniforms>;

/** Adds the swim deformation (and optional underwater caustics) to a built-in
 * material. `swim: false` is for the ground, which has no axial attribute. */
/** Realistic-look shading added to MeshPhysicalMaterial (Phase D):
 * - `wrap`: wrapped diffuse, tinted by `tint`, beyond the terminator — light
 *   scattered under the skin (a cheap subsurface feel; no extra pass).
 * - `back`: diffuse transmission for thin parts: a fin lit from behind glows
 *   in its own colour.
 * - `toksvig`: roughness from the normal map's filtered length, so scale
 *   detail too fine for the screen turns into broader, dimmer highlights
 *   instead of sparkling aliasing (Toksvig's normal-variance mapping). */
export interface Realism { wrap: number; back: number; toksvig: number; tint: THREE.Color }

const SSS_GLSL = `
  #ifdef FISH_REALISM
  {
    float fishNdl = dot( geometryNormal, directLight.direction );
    float fishWrap = saturate( ( fishNdl + uFishSkin.x ) / ( 1.0 + uFishSkin.x ) ) - saturate( fishNdl );
    vec3 fishBase = material.diffuseContribution;
    reflectedLight.directDiffuse += directLight.color * BRDF_Lambert( fishBase ) * uFishTint * max( fishWrap, 0.0 );
    // Thin membranes: light from behind passes through and scatters forward.
    float fishThrough = saturate( -fishNdl ) * ( 0.45 + 0.55 * pow( saturate( dot( -geometryViewDir, directLight.direction ) ), 3.0 ) );
    reflectedLight.directDiffuse += directLight.color * BRDF_Lambert( fishBase ) * uFishTint * uFishSkin.y * fishThrough;
  }
  #endif
`;

function realismShader(shader: { uniforms: Record<string, THREE.IUniform>; fragmentShader: string }, r: Realism) {
  shader.uniforms.uFishSkin = { value: new THREE.Vector4(r.wrap, r.back, r.toksvig, 0) };
  shader.uniforms.uFishTint = { value: r.tint };
  const lights = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
    'reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );',
    `reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );\n${SSS_GLSL}`,
  );
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\n#define FISH_REALISM\nuniform vec4 uFishSkin;\nuniform vec3 uFishTint;')
    .replace('#include <lights_physical_pars_fragment>', lights)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      #ifdef USE_NORMALMAP
      {
        // Toksvig: the mip-filtered normal shortens where detail averages out.
        float fishLen = clamp( length( texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0 ), 0.0, 1.0 );
        float fishVar = ( 1.0 - fishLen ) / max( fishLen, 1e-3 );
        roughnessFactor = sqrt( clamp( roughnessFactor * roughnessFactor + uFishSkin.z * fishVar, 0.0, 1.0 ) );
      }
      #endif`);
}

function inject(material: THREE.Material, shared: Shared, { swim, caustics, realism }: { swim: boolean; caustics: boolean; realism?: Realism }) {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, shared);
    if (realism) realismShader(shader, realism);
    let vs = shader.vertexShader;
    let fs = shader.fragmentShader;
    if (swim) {
      vs = vs.replace('#include <common>', `#include <common>\n${SWIM_VERTEX_HEAD}`)
        .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
          objectNormal = fishSwimDir(objectNormal);
          #ifdef USE_TANGENT
            objectTangent = fishSwimDir(objectTangent);
          #endif`)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = fishSwimPoint(transformed);');
    }
    if (caustics) {
      vs = vs.replace('#include <common>', '#include <common>\nvarying vec3 vFishWorld;\nvarying vec3 vFishNormal;')
        .replace('#include <project_vertex>', `#include <project_vertex>
          vFishWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vFishNormal = normalize(mat3(modelMatrix) * ${swim ? 'objectNormal' : 'normal'});`);
      fs = fs.replace('#include <common>', `#include <common>
          uniform float uTime;
          uniform float uUnderwater;
          uniform float uCausticScale;
          varying vec3 vFishWorld;
          varying vec3 vFishNormal;
          ${CAUSTIC_GLSL}`)
        .replace('#include <opaque_fragment>', `
          if (uUnderwater > 0.0) {
            float up = max(normalize(vFishNormal).y, 0.0);
            float caustic = fishCaustic(vFishWorld.xz * uCausticScale + vec2(vFishWorld.y * 0.004), uTime * 0.55);
            outgoingLight += uUnderwater * caustic * up * diffuseColor.rgb * vec3(0.55, 0.85, 1.0) * 0.55;
          }
          #include <opaque_fragment>`);
    }
    shader.vertexShader = vs;
    shader.fragmentShader = fs;
  };
  // Same onBeforeCompile source, different code: keep the variants apart in the program cache.
  material.customProgramCacheKey = () => `fish:${swim ? 's' : ''}${caustics ? 'c' : ''}${realism ? 'r' : ''}`;
}

function textureFrom(key: string, map: TextureMap, anisotropy: number): THREE.DataTexture {
  const data = new Uint8Array(map.data.buffer, map.data.byteOffset, map.data.byteLength);
  const tex = new THREE.DataTexture(data, map.width, map.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = map.colorSpace === 'srgb' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  // Row 0 is v ≈ 0 (model/raster.ts): read the rows as they are.
  tex.flipY = false;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  // Body maps wrap around the girth (v); everything else clamps.
  tex.wrapT = key.startsWith('body.') ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function geometryFrom(part: ModelPart, root: FishModel['rig']['pectoral']): THREE.BufferGeometry {
  const m = part.mesh;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
  if (m.tangents) g.setAttribute('tangent', new THREE.BufferAttribute(m.tangents, 4));
  g.setAttribute('axial', new THREE.BufferAttribute(m.axial, 1));
  g.setAttribute('fishFlap', new THREE.BufferAttribute(flapAttribute(part, root), 4));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  g.computeBoundingSphere();
  return g;
}

/** What a pectoral fin paddles about (xyz) and which way (w = ±1; 0: not a pectoral). */
function flapAttribute(part: ModelPart, root: FishModel['rig']['pectoral']): Float32Array {
  const n = part.mesh.positions.length / 3, out = new Float32Array(n * 4), side = part.mirrored ? -1 : 1;
  if (part.role === 'pectoral' && root) for (let i = 0; i < n; i++) out.set([root[0], root[1], side * root[2], side], i * 4);
  return out;
}

function gradientTexture(stops: [number, string][], vignette = 0): THREE.CanvasTexture {
  const canvas = Object.assign(document.createElement('canvas'), { width: 4, height: 256 });
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, 0, 0, 256);
  for (const [at, colour] of stops) gradient.addColorStop(at, colour);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 4, 256);
  if (vignette) { ctx.fillStyle = `rgba(0,0,0,${vignette})`; ctx.fillRect(0, 0, 4, 256); }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function paperTexture(base: string): THREE.CanvasTexture {
  const size = 512;
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);
  const image = ctx.getImageData(0, 0, size, size);
  // A fixed LCG: the paper is the same every time.
  let s = 1234567;
  const rand = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < image.data.length; i += 4) {
    const grain = (rand() - 0.5) * 10;
    image.data[i] += grain; image.data[i + 1] += grain; image.data[i + 2] += grain * 0.9;
  }
  ctx.putImageData(image, 0, 0);
  const vignette = ctx.createRadialGradient(size / 2, size / 2, size * 0.25, size / 2, size / 2, size * 0.75);
  vignette.addColorStop(0, 'rgba(120,90,50,0)');
  vignette.addColorStop(1, 'rgba(120,90,50,0.10)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class FishViewer {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(28, 1, 1, 10000);
  private controls: OrbitControls;
  private shared = sharedUniforms();
  private pivot = new THREE.Group();
  private fish = new THREE.Group();
  private ground: THREE.Mesh;
  private shadowMaterial = new THREE.ShadowMaterial({ opacity: 0.2 });
  private sandMaterial = new THREE.MeshStandardMaterial({ color: '#b9a888', roughness: 0.95 });
  private key = new THREE.DirectionalLight('#fff4e6', 2.6);
  private fill = new THREE.DirectionalLight('#dce8ff', 0.55);
  private rim = new THREE.DirectionalLight('#ffffff', 2.2);
  private hemi = new THREE.HemisphereLight('#ffffff', '#6b6152', 0.25);
  /** A soft dark pool on the floor right under the fish (ambient occlusion of the floor). */
  private contact = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
    color: '#16130f', transparent: true, opacity: 0.3, depthWrite: false, alphaMap: contactShadowTexture(),
  }));
  private depthMaterial = new THREE.MeshDepthMaterial();
  /** Underwater backdrop: a dome whose colour at the horizon is the fog colour, so the sand fades into it seamlessly. */
  private dome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
    vertexShader: 'varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uTop; uniform vec3 uHorizon; varying vec3 vDir;
      void main() { float h = smoothstep(-0.02, 0.6, vDir.y); gl_FragColor = vec4(mix(uHorizon, uTop, h), 1.0);
      #include <colorspace_fragment>
      }`,
    uniforms: { uTop: { value: new THREE.Color('#3f9bb5') }, uHorizon: { value: new THREE.Color(WATER) } },
    side: THREE.BackSide, depthWrite: false, fog: false,
  }));
  private backgrounds: Record<'studio' | 'underwater' | 'paper', THREE.Texture>;
  private environment: THREE.Texture;
  /** The same studio with a smaller softbox: the window in an eye must not fill the pupil. */
  private eyeEnvironment: THREE.Texture;
  private model: FishModel | null = null;
  private motion: MotionSpec | null = null;
  /** Seconds swum, and how far it is swimming (0 still … 1). */
  private time = 0;
  private swim = 0;
  private views: PartView[] = [];
  private textures = new Map<string, THREE.DataTexture>();
  private materials: THREE.Material[] = [];
  private settings: ViewerSettings = defaultSettings;
  private host: HTMLElement | null = null;
  private resize: ResizeObserver | null = null;
  private timer = new THREE.Timer();
  private dirty = true;
  private frameNext = true;
  private radius = 100;
  private viewDistance = 300;
  private recording: { start: number; seconds: number; angle: number } | null = null;
  /** Rendered frames since the last model change; ModelView waits for one. */
  private onFrame: (() => void) | null = null;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('role', 'img');
    this.canvas.id = 'fish-model';
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Khronos PBR Neutral: highlights roll off instead of clipping (wet
    // highlights and silver flanks keep their shape) while hues and saturation
    // stay true to the colour genes (AgX greys saturated palettes out).
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.environment = studioEnvironment(this.renderer);
    this.eyeEnvironment = studioEnvironment(this.renderer, 0.5);
    this.scene.environment = this.environment;
    this.scene.environmentIntensity = 0.75;

    this.backgrounds = {
      studio: backdropTexture(),
      underwater: gradientTexture([[0, '#2b7c95'], [0.45, '#13495f'], [1, '#061d2a']]),
      paper: paperTexture(PAPER),
    };

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI;
    this.controls.addEventListener('change', () => { this.dirty = true; });

    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.radius = 10;
    this.key.shadow.blurSamples = 16;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.6;
    for (const light of [this.key, this.fill, this.rim]) { this.scene.add(light, light.target); }
    this.scene.add(this.hemi);

    inject(this.depthMaterial, this.shared, { swim: true, caustics: false });
    inject(this.sandMaterial, this.shared, { swim: false, caustics: true });
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.shadowMaterial);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);
    this.contact.rotation.x = -Math.PI / 2;
    this.contact.renderOrder = 1;
    this.scene.add(this.contact);
    this.dome.visible = false;
    this.dome.renderOrder = -1;
    this.scene.add(this.dome);
    this.pivot.add(this.fish);
    this.scene.add(this.pivot);
  }

  attach(host: HTMLElement) {
    this.host = host;
    host.append(this.canvas);
    this.frameNext = true;
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(host);
    this.layout();
    this.timer.reset();
    this.renderer.setAnimationLoop(time => this.tick(time));
  }

  detach() {
    this.renderer.setAnimationLoop(null);
    this.resize?.disconnect();
    this.resize = null;
    this.canvas.remove();
    this.host = null;
  }

  setLabel(label: string) { this.canvas.setAttribute('aria-label', label); }

  /** Resolves after the next rendered frame. */
  rendered(): Promise<void> {
    return new Promise(resolve => {
      const previous = this.onFrame;
      this.onFrame = () => { previous?.(); resolve(); };
      this.dirty = true;
    });
  }

  setModel(model: FishModel) {
    if (model === this.model) return;
    this.clearModel();
    this.model = model;
    const anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    for (const [key, map] of Object.entries(model.textures)) this.textures.set(key, textureFrom(key, map, anisotropy));
    for (const part of model.parts) {
      const geometry = geometryFrom(part, model.rig.pectoral);
      const mesh = new THREE.Mesh(geometry);
      mesh.name = part.name;
      mesh.castShadow = part.material !== MATERIAL.cornea;
      mesh.customDepthMaterial = this.depthMaterial;
      this.fish.add(mesh);
      this.views.push({ part, geometry, mesh });
    }
    const { min, max } = model.bounds;
    const centre = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const size = new THREE.Vector3(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    this.fish.position.copy(centre).negate();
    this.radius = Math.max(size.length() / 2, 1);
    this.placeStage(size);
    this.applyMotion();
    this.applyLook();
    if (this.frameNext) { this.frame(size); this.frameNext = false; }
    this.dirty = true;
  }

  setSettings(settings: ViewerSettings) {
    const previous = this.settings;
    this.settings = settings;
    if (previous.look !== settings.look || previous.underwater !== settings.underwater) this.applyLook();
    // Base exposure for the studio's light levels.
    this.renderer.toneMappingExposure = settings.exposure * 1.05;
    this.applyMotion();
    this.dirty = true;
  }

  /** A PNG of the current view. Rendered and read in one task, so the drawing
   * buffer need not be preserved. */
  snapshot(): Promise<Blob | null> {
    this.render();
    return new Promise(resolve => this.canvas.toBlob(resolve, 'image/png'));
  }

  /** One full turntable revolution as WebM, recorded from the canvas. */
  async record(seconds = 8): Promise<Blob | null> {
    if (typeof MediaRecorder === 'undefined' || !this.canvas.captureStream) return null;
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
    if (!mimeType) return null;
    const stream = this.canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 10_000_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
    this.recording = { start: performance.now(), seconds, angle: this.pivot.rotation.y };
    recorder.start(250);
    await new Promise(resolve => setTimeout(resolve, seconds * 1000 + 100));
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    if (this.recording) this.pivot.rotation.y = this.recording.angle;
    this.recording = null;
    this.dirty = true;
    return new Blob(chunks, { type: 'video/webm' });
  }

  private clearModel() {
    for (const view of this.views) {
      view.geometry.dispose();
      view.mesh.removeFromParent();
      view.outline?.removeFromParent();
    }
    this.views = [];
    for (const material of this.materials) material.dispose();
    this.materials = [];
    for (const tex of this.textures.values()) tex.dispose();
    this.textures.clear();
  }

  private placeStage(size: THREE.Vector3) {
    const r = this.radius;
    const floor = -size.y / 2 - Math.max(size.y * 0.35, r * 0.12);
    this.ground.position.y = floor;
    this.ground.scale.setScalar(r * 40);
    // The contact pool follows the fish's footprint seen from above.
    this.contact.position.set(0, floor + 0.02 * r, 0);
    this.contact.scale.set(size.x * 1.05, Math.max(size.z * 2.4, size.y * 0.5), 1);
    this.dome.scale.setScalar(r * 30);
    // Studio lights: a warm key high in front on the drawn flank, a cool fill
    // from the other side, and a strong rim from behind to separate the silhouette.
    this.key.position.set(-0.55 * r, 2.2 * r, 1.25 * r);
    this.fill.position.set(1.4 * r, 0.35 * r, 0.9 * r);
    this.rim.position.set(0.6 * r, 1.1 * r, -1.8 * r);
    const cam = this.key.shadow.camera;
    cam.left = -r * 1.2; cam.right = r * 1.2; cam.top = r * 1.2; cam.bottom = -r * 1.2;
    cam.near = r * 0.2; cam.far = r * 6;
    cam.updateProjectionMatrix();
    this.shared.uLightDir.value.copy(this.key.position).normalize();
    this.shared.uCausticScale.value = 9 / r;
    this.controls.minDistance = r * 0.5;
    this.controls.maxDistance = r * 8;
  }

  /** A 3/4 view from the head end of the drawn (+Z) flank, close enough that
   * the fish fills the free part of the frame. */
  private frame(size: THREE.Vector3, dir = new THREE.Vector3(-0.38, 0.22, 1).normalize()) {
    dir = dir.clone();
    const { free, h } = this.freeArea();
    const vt = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const ht = vt * free / h;
    const forward = dir.clone().negate();
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, forward);
    let distance = 0;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const c = new THREE.Vector3(sx * size.x / 2, sy * size.y / 2, sz * size.z / 2);
      const toward = c.dot(dir);
      distance = Math.max(distance, Math.abs(c.dot(right)) / ht + toward, Math.abs(c.dot(up)) / vt + toward);
    }
    distance *= 1.02;
    this.viewDistance = distance;
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(dir.multiplyScalar(distance));
    this.camera.near = Math.max(distance / 100, 0.1);
    this.camera.far = distance * 40;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.dirty = true;
  }

  /** Debug/QA: look at the fish from a named direction ('threeQuarter' is the
   * default framing). Exposed as `window.__fishViewer` for screenshot scripts. */
  view(preset: 'threeQuarter' | 'side' | 'top' | 'front' | 'back' | 'below' | 'far', zoom = 1, focus = 0.5) {
    if (!this.model) return;
    const { min, max } = this.model.bounds;
    const size = new THREE.Vector3(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const dirs = {
      threeQuarter: [-0.38, 0.22, 1], side: [0, 0, 1], top: [0, 1, 0.0001], front: [-1, 0.05, 0.0001],
      back: [1, 0.15, 0.3], below: [0, -1, 0.3], far: [0, 0.1, -1],
    } as const;
    this.pivot.rotation.y = 0;
    this.frame(size, new THREE.Vector3(...dirs[preset]).normalize());
    if (zoom !== 1 || focus !== 0.5) {
      // Close-up: move toward a point `focus` (0 snout … 1 tail) along the body.
      const target = new THREE.Vector3((focus - 0.5) * size.x, 0, 0);
      const offset = this.camera.position.clone().sub(this.controls.target).divideScalar(zoom);
      this.controls.target.copy(target);
      this.camera.position.copy(target).add(offset);
      this.controls.update();
      this.dirty = true;
    }
  }

  /** On wide screens the panels cover the right edge: centre the fish in the rest. */
  private freeArea() {
    const w = Math.max(this.host?.clientWidth ?? 1, 1), h = Math.max(this.host?.clientHeight ?? 1, 1);
    const panel = w > 900 ? Math.min(340, w * 0.28) : 0;
    return { w, h, panel, free: w - panel };
  }

  private layout() {
    const { w, h, panel } = this.freeArea();
    this.renderer.setSize(w, h, false);
    this.camera.aspect = (w + panel) / h;
    if (panel) this.camera.setViewOffset(w + panel, h, panel, 0, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    const ratio = this.renderer.getPixelRatio();
    this.shared.uResolution.value.set(w * ratio, h * ratio);
    this.dirty = true;
  }

  private applyMotion() {
    const m = this.model?.motion, s = this.settings.motion;
    if (!m) return;
    this.motion = motionSpec(
      { 'motion.mode': s.mode, 'motion.speed': s.speed, 'motion.amplitude': s.amplitude },
      { xStart: m.axialOrigin, length: m.axialLength },
    );
    this.shared.uAxis.value.set(m.axialOrigin, m.axialLength);
    this.bend();
  }

  /** The body's pose now. */
  private bend() {
    if (!this.motion) return;
    const u = this.shared, m = this.motion, t = this.time;
    midline(m, t, this.swim, u.uMidline.value);
    u.uFlap.value = this.swim * m.pectoralFlap * Math.sin(2 * Math.PI * Math.max(m.frequency, 0.6) * t);
  }

  private applyLook() {
    for (const material of this.materials) material.dispose();
    this.materials = [];
    const { look, underwater } = this.settings;
    const realistic = look === 'realistic';
    const cache = new Map<string, THREE.Material>();
    for (const view of this.views) {
      view.outline?.removeFromParent();
      view.outline = undefined;
      const { part, mesh } = view;
      const def = this.model!.materials[part.material] ?? { key: part.material, maps: {}, params: { roughness: 0.5, metalness: 0, clearcoat: 0, transmission: 0, iridescence: 0, ior: 1.4, thickness: 0 } };
      const doubleSided = part.group === 'fin' || part.group === 'mouth';
      const cacheKey = `${look}:${def.key}:${doubleSided}`;
      let material = cache.get(cacheKey);
      if (!material) {
        material = realistic ? this.physical(def, doubleSided) : this.stylised(def, doubleSided, look);
        cache.set(cacheKey, material);
        this.materials.push(material);
      }
      mesh.material = material;
      mesh.receiveShadow = realistic;
      // The cornea is a refracting shell: only the PBR look can show through it.
      mesh.visible = realistic || part.material !== MATERIAL.cornea;
      if (!realistic && part.material !== MATERIAL.cornea && part.group !== 'mouth') {
        view.outline = new THREE.Mesh(view.geometry, this.outlineMaterial(look));
        view.outline.name = `${part.name}:outline`;
        this.fish.add(view.outline);
      }
    }
    const scene = this.scene;
    if (realistic) {
      scene.background = underwater ? this.backgrounds.underwater : this.backgrounds.studio;
      scene.environment = this.environment;
      scene.environmentIntensity = underwater ? 0.4 : 0.6;
      // Linear fog that starts behind the fish: the sand fades into the water, the fish stays clear.
      scene.fog = underwater ? new THREE.Fog(WATER, this.viewDistance * 1.05, this.viewDistance * 3.2) : null;
      this.dome.visible = underwater;
      this.ground.material = underwater ? this.sandMaterial : this.shadowMaterial;
      this.shadowMaterial.opacity = 0.16;
      this.contact.visible = !underwater;
      this.key.color.set(underwater ? '#cdefff' : '#fff4e6');
      this.key.intensity = underwater ? 2.4 : 3.6;
      this.fill.intensity = underwater ? 0.55 : 0.35;
      this.rim.intensity = underwater ? 2.2 : 0.7;
      this.hemi.intensity = underwater ? 0.25 : 0.12;
      this.fill.color.set(underwater ? '#4fa3c7' : '#dce8ff');
      this.rim.color.set(underwater ? '#8fe0ff' : '#ffffff');
      this.hemi.color.set(underwater ? '#7fd0ef' : '#ffffff');
      this.hemi.groundColor.set(underwater ? '#0b2a35' : '#6b6152');
      this.shared.uUnderwater.value = underwater ? 1 : 0;
    } else {
      scene.background = this.backgrounds.paper;
      this.dome.visible = false;
      scene.fog = null;
      this.ground.material = this.shadowMaterial;
      this.shadowMaterial.opacity = look === 'ink' ? 0 : 0.12;
      this.contact.visible = false;
      this.shared.uUnderwater.value = 0;
    }
    this.dirty = true;
  }

  private map(def: MaterialDef, slot: keyof MaterialDef['maps']) {
    const key = def.maps[slot];
    return key ? this.textures.get(key) ?? null : null;
  }

  /** Mean linear colour of a texture (fin membranes tint the light they pass). */
  private meanColour(key: string | undefined, fallback: string): THREE.Color {
    const map = key ? this.model?.textures[key] : undefined;
    if (!map) return new THREE.Color(fallback);
    const d = map.data;
    let r = 0, g = 0, b = 0, n = 0;
    const step = Math.max(4, Math.floor(d.length / 4 / 4096) * 4);
    for (let i = 0; i < d.length; i += step) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    return new THREE.Color().setRGB(r / n / 255, g / n / 255, b / n / 255, THREE.SRGBColorSpace);
  }

  private physical(def: MaterialDef, doubleSided: boolean): THREE.MeshPhysicalMaterial {
    const p = def.params;
    const key = def.key;
    const orm = this.map(def, 'orm');
    const iridescence = this.map(def, 'iridescence');
    const transmission = this.map(def, 'transmission');
    const cornea = key === MATERIAL.cornea, fin = key === MATERIAL.fin, skin = key === MATERIAL.body;
    const tooth = key === MATERIAL.tooth, mouth = key === MATERIAL.mouth, barbel = key === MATERIAL.barbel;
    const eye = key === MATERIAL.eye, pupil = key === MATERIAL.pupil;
    const material = new THREE.MeshPhysicalMaterial({
      name: key,
      color: new THREE.Color(p.color ?? '#ffffff'),
      map: this.map(def, 'albedo'),
      normalMap: this.map(def, 'normal'),
      aoMap: orm, roughnessMap: orm, metalnessMap: orm,
      roughness: p.roughness,
      metalness: p.metalness,
      clearcoat: p.clearcoat,
      clearcoatMap: this.map(def, 'coat'),
      clearcoatRoughness: p.clearcoatRoughness ?? 0.3,
      iridescence: p.iridescence,
      iridescenceIOR: 1.3,
      // model/paint's thin-film range (G channel 0..1 spans it).
      iridescenceThicknessMinimum: 120,
      iridescenceThicknessMaximum: 420,
      iridescenceMap: iridescence,
      iridescenceThicknessMap: iridescence,
      transmission: p.transmission,
      transmissionMap: transmission,
      thickness: p.thickness,
      ior: p.ior,
      side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    });
    let realism: Realism | undefined;
    if (skin) {
      // The film follows the scales but fills in their edges.
      material.clearcoatNormalMap = material.normalMap;
      material.clearcoatNormalScale.set(0.35, 0.35);
      realism = { wrap: 0.5, back: 0, toksvig: 1.2, tint: new THREE.Color(0.95, 0.5, 0.4).multiplyScalar(0.55) };
    } else if (fin) {
      // Thin membranes: transmissive, glowing in their own colour against the
      // light; rays (low in the transmission map) block it.
      const tint = this.meanColour(def.maps.albedo, p.color ?? '#ffffff');
      material.attenuationColor = tint.clone().lerp(new THREE.Color(1, 1, 1), 0.25);
      material.attenuationDistance = Math.max(p.thickness * 4, 0.4);
      realism = { wrap: 0.6, back: 1.1, toksvig: 0.6, tint: tint.clone().lerp(new THREE.Color(1, 0.9, 0.8), 0.3) };
    } else if (cornea) {
      material.envMap = this.eyeEnvironment;
      material.envMapIntensity = this.settings.underwater ? 0.4 : 0.6;
      material.clearcoat = 1;
      material.clearcoatRoughness = 0;
      material.roughness = 0;
      material.specularIntensity = 1;
      material.thickness = Math.max(p.thickness, 0.6);
    } else if (eye) {
      material.specularIntensity = 0.4;
      realism = { wrap: 0.25, back: 0, toksvig: 0, tint: new THREE.Color(0.4, 0.3, 0.25) };
    } else if (pupil) {
      // Dark and deep; the cornea over it carries the glint.
      material.color.setRGB(0.004, 0.005, 0.007);
    } else if (tooth) {
      // Enamel: ivory, glossy, a little translucent.
      material.color.set('#efe7d4');
      material.roughness = 0.24;
      material.clearcoat = 0.7;
      material.clearcoatRoughness = 0.08;
      material.sheen = 0.25;
      material.sheenColor = new THREE.Color(0.9, 0.88, 0.8);
      realism = { wrap: 0.6, back: 0.5, toksvig: 0, tint: new THREE.Color(0.9, 0.8, 0.6).multiplyScalar(0.5) };
    } else if (mouth) {
      // Soft, moist, dark pink tissue.
      material.roughness = 0.42;
      material.clearcoat = Math.max(0.5, p.clearcoat);
      material.clearcoatRoughness = 0.2;
      material.sheen = 0.4;
      material.sheenColor = new THREE.Color(0.5, 0.25, 0.28);
      realism = { wrap: 0.8, back: 0, toksvig: 0, tint: new THREE.Color(0.9, 0.3, 0.3).multiplyScalar(0.6) };
    } else if (barbel) {
      material.sheen = 0.3;
      material.sheenRoughness = 0.5;
      realism = { wrap: 0.6, back: 0.4, toksvig: 0, tint: new THREE.Color(0.9, 0.55, 0.45).multiplyScalar(0.5) };
    }
    if (p.transmission > 0 && !cornea && !fin) {
      material.attenuationColor = new THREE.Color(p.color ?? '#ffffff');
      material.attenuationDistance = Math.max(p.thickness * 6, 0.5);
    }
    inject(material, this.shared, { swim: true, caustics: true, realism });
    return material;
  }

  private stylised(def: MaterialDef, doubleSided: boolean, look: Look): THREE.ShaderMaterial {
    const albedo = this.map(def, 'albedo');
    const ink = this.map(def, 'ink');
    const shared = this.shared;
    return new THREE.ShaderMaterial({
      name: `${look}:${def.key}`,
      vertexShader: NPR_VERTEX,
      fragmentShader: look === 'ink' ? INK_FRAGMENT : WATERCOLOUR_FRAGMENT,
      uniforms: {
        ...shared,
        uOutline: { value: 0 },
        uColor: { value: new THREE.Color(def.params.color ?? '#ffffff') },
        uMap: { value: albedo },
        uHasMap: { value: albedo ? 1 : 0 },
        uInkMap: { value: ink },
        uHasInk: { value: ink ? 1 : 0 },
        uPaper: { value: new THREE.Color(PAPER) },
        uInk: { value: new THREE.Color(look === 'ink' ? INK : SEPIA) },
        uSpacing: { value: Math.max(this.radius / 48, 0.4) },
        uGrain: { value: 1 },
      },
      side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    });
  }

  private outlineMaterial(look: Look): THREE.ShaderMaterial {
    const material = new THREE.ShaderMaterial({
      name: `${look}:outline`,
      vertexShader: NPR_VERTEX,
      fragmentShader: OUTLINE_FRAGMENT,
      uniforms: {
        ...this.shared,
        uOutline: { value: (look === 'ink' ? 1.6 : 1.1) * this.renderer.getPixelRatio() },
        uInk: { value: new THREE.Color(look === 'ink' ? INK : SEPIA) },
      },
      side: THREE.BackSide,
    });
    this.materials.push(material);
    return material;
  }

  private tick(time: number) {
    this.timer.update(time);
    const dt = Math.min(this.timer.getDelta(), 0.1);
    const s = this.settings;
    const swimming = s.swim && !!this.model;
    // Ease the swim in and out rather than snapping the body straight.
    const target = swimming ? 1 : 0;
    const easing = this.swim !== target;
    this.swim += Math.sign(target - this.swim) * Math.min(Math.abs(target - this.swim), dt * 2);
    const caustics = s.underwater && s.look === 'realistic';
    if (swimming) this.time += dt;
    if (caustics) this.shared.uTime.value += dt;
    this.bend();
    if (this.recording) {
      const t = Math.min((performance.now() - this.recording.start) / (this.recording.seconds * 1000), 1);
      this.pivot.rotation.y = this.recording.angle + t * Math.PI * 2;
    } else if (s.turntable) {
      this.pivot.rotation.y += dt * Math.PI * 2 / TURNTABLE_SECONDS;
    }
    const moved = this.controls.update(dt);
    if (moved || this.dirty || swimming || easing || caustics || s.turntable || this.recording) this.render();
  }

  private render() {
    if (this.settings.look !== 'realistic') {
      // Stylised looks light the fish like a print: from the viewer's upper left.
      const e = this.camera.matrixWorld.elements;
      this.shared.uLightDir.value.set(
        -0.55 * e[0] + 0.8 * e[4] + 0.6 * e[8],
        -0.55 * e[1] + 0.8 * e[5] + 0.6 * e[9],
        -0.55 * e[2] + 0.8 * e[6] + 0.6 * e[10],
      ).normalize();
    }
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
    const done = this.onFrame;
    this.onFrame = null;
    done?.();
  }
}

let viewer: FishViewer | null = null;
/** The page's one viewer, created on first use. */
export function getViewer(): FishViewer {
  if (!viewer) {
    viewer = new FishViewer();
    (globalThis as { __fishViewer?: FishViewer }).__fishViewer = viewer;
  }
  return viewer;
}
/** The viewer if one exists (for exports), without creating it. */
export function currentViewer(): FishViewer | null { return viewer; }
