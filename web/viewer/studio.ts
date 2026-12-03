/** The realistic look's photographic studio (Phase D): a procedurally built
 * softbox environment for image-based lighting, the seamless backdrop, and a
 * soft contact shadow texture. Everything is generated at start-up (no assets).
 *
 * The environment is a small scene rendered once through PMREM: a dim warm-grey
 * cyclorama, a large overhead-front softbox (the key's reflection: a long soft
 * highlight along the back and a crisp window in the eye), two tall strip boxes
 * behind the fish for rim highlights along the dorsal and ventral outlines, a
 * weak fill card opposite the key, and a white floor bounce that lifts the
 * belly. Emissive values above 1 are kept (PMREM renders in half float), so
 * the boxes read as light sources in reflections, not grey panels. */
import * as THREE from 'three';

function box(width: number, height: number, intensity: number, colour: string) {
  const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(colour).multiplyScalar(intensity), side: THREE.DoubleSide, toneMapped: false });
  return new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
}

/** Softbox panels face the origin from `position`. */
function place(mesh: THREE.Mesh, position: [number, number, number]) {
  mesh.position.set(...position);
  mesh.lookAt(0, 0, 0);
  return mesh;
}

export function studioEnvironment(renderer: THREE.WebGLRenderer, softbox = 1): THREE.Texture {
  const scene = new THREE.Scene();
  // Cyclorama: a sphere whose shade runs from a brighter ceiling to a dark floor.
  const sphere = new THREE.SphereGeometry(50, 48, 24);
  const colours: number[] = [];
  const p = sphere.attributes.position;
  const top = new THREE.Color('#6a665f'), horizon = new THREE.Color('#3a3733'), floor = new THREE.Color('#161513');
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) / 50;
    const c = y > 0 ? horizon.clone().lerp(top, Math.pow(y, 0.8)) : horizon.clone().lerp(floor, Math.pow(-y, 0.6));
    colours.push(c.r, c.g, c.b);
  }
  sphere.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  scene.add(new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, toneMapped: false })));

  // Key softbox: big, above and in front on the drawn flank (matches the key light).
  scene.add(place(box(34 * softbox, 20 * softbox, 4 / softbox, '#fff6ea'), [-12, 30, 22]));
  // Rim strips behind, left and right, tall and thin.
  scene.add(place(box(5, 34, 7, '#ffffff'), [-30, 8, -26]));
  scene.add(place(box(5, 34, 6, '#f2f6ff'), [30, 10, -24]));
  // Fill card opposite the key, low and wide.
  scene.add(place(box(24, 14, 1.1, '#e8eef8'), [34, 2, 20]));
  // Floor bounce: a white sheet under the front of the fish.
  scene.add(place(box(40, 30, 0.9, '#f4efe6'), [0, -30, 14]));
  // A small kicker high behind for a crisp eye/cornea glint from the back.
  scene.add(place(box(6, 6, 9, '#ffffff'), [8, 36, -10]));

  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(scene, 0.02, 0.1, 200).texture;
  pmrem.dispose();
  scene.traverse(object => {
    if (object instanceof THREE.Mesh) { object.geometry.dispose(); (object.material as THREE.Material).dispose(); }
  });
  return texture;
}

/** Seamless backdrop: a neutral warm grey with a soft pool of light behind the
 * subject and darker corners, as a lit paper sweep photographs. */
export function backdropTexture(): THREE.CanvasTexture {
  const w = 512, h = 512;
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d')!;
  const sweep = ctx.createLinearGradient(0, 0, 0, h);
  sweep.addColorStop(0, '#d9d5cf');
  sweep.addColorStop(0.55, '#cbc6bf');
  sweep.addColorStop(1, '#a9a49c');
  ctx.fillStyle = sweep;
  ctx.fillRect(0, 0, w, h);
  const pool = ctx.createRadialGradient(w * 0.46, h * 0.42, w * 0.05, w * 0.46, h * 0.45, w * 0.72);
  pool.addColorStop(0, 'rgba(255,252,246,0.55)');
  pool.addColorStop(0.5, 'rgba(255,252,246,0.12)');
  pool.addColorStop(1, 'rgba(40,36,30,0.28)');
  ctx.fillStyle = pool;
  ctx.fillRect(0, 0, w, h);
  // A little grain so the gradient does not band.
  const image = ctx.getImageData(0, 0, w, h);
  let s = 7654321;
  const rand = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < image.data.length; i += 4) {
    const g = (rand() - 0.5) * 3;
    image.data[i] += g; image.data[i + 1] += g; image.data[i + 2] += g;
  }
  ctx.putImageData(image, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** A soft elliptical contact shadow (white = shadow strength) for a plane under
 * the fish: dense under the body, fading over a wide penumbra. */
export function contactShadowTexture(): THREE.CanvasTexture {
  // Used as an alpha map (green channel): white = full shadow.
  const size = 256;
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgb(255,255,255)');
  g.addColorStop(0.28, 'rgb(190,190,190)');
  g.addColorStop(0.6, 'rgb(70,70,70)');
  g.addColorStop(1, 'rgb(0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}
