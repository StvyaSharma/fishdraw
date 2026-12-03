import { MIDLINE } from '../../model/motion.ts';

/** GLSL shared by every look. The body bends along `midline` (model/motion.ts):
 * each vertex moves rigidly with the section of the body it belongs to (its
 * `axial`), normals and tangents too. */
export const SWIM_VERTEX_HEAD = /* glsl */ `
attribute float axial;
attribute vec4 fishFlap; // a pectoral fin's root xyz; w = ±1 (0: not a pectoral)
uniform vec3 uMidline[${MIDLINE}]; // X, Z, heading at equal steps snout → peduncle
uniform vec2 uAxis; // X of the snout, body length
uniform float uFlap; // pectoral angle (rad)

vec3 fishMidline(float a) {
  float f = clamp(a, 0.0, 1.0) * ${MIDLINE - 1}.0;
  int i = min(int(f), ${MIDLINE - 2});
  return mix(uMidline[i], uMidline[i + 1], f - float(i));
}

// Pectoral fins paddle about a vertical axis through their root.
vec3 fishPaddle(vec3 d) {
  float ang = fishFlap.w * uFlap, c = cos(ang), s = sin(ang);
  return vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
}

vec3 fishSwimPoint(vec3 p) {
  p = fishPaddle(p - fishFlap.xyz) + fishFlap.xyz;
  vec3 m = fishMidline(axial);
  float c = cos(m.z), s = sin(m.z), d = p.x - uAxis.x - clamp(axial, 0.0, 1.0) * uAxis.y;
  return vec3(m.x + d * c - p.z * s, p.y, m.y + d * s + p.z * c);
}

vec3 fishSwimDir(vec3 n) {
  n = fishPaddle(n);
  float h = fishMidline(axial).z, c = cos(h), s = sin(h);
  return vec3(n.x * c - n.z * s, n.y, n.x * s + n.z * c);
}
`;

/** Dave Hoskins-style tileable water caustic, cheap enough per fragment. */
export const CAUSTIC_GLSL = /* glsl */ `
float fishCaustic(vec2 p, float t) {
  p = mod(p, 6.28318) - 250.0;
  vec2 i = p;
  float c = 1.0;
  for (int n = 0; n < 4; n++) {
    float tt = t * (1.0 - 3.5 / float(n + 1));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / 0.005), p.y / (cos(i.y + tt) / 0.005)));
  }
  c /= 4.0;
  c = 1.17 - pow(c, 1.4);
  return clamp(pow(abs(c), 8.0), 0.0, 4.0);
}
`;

/** Vertex shader for the stylised looks (ink, watercolour) and their outlines. */
export const NPR_VERTEX = /* glsl */ `
${SWIM_VERTEX_HEAD}
uniform float uOutline;     // > 0: inverted hull, offset in pixels
uniform vec2 uResolution;
varying vec3 vNormalW;
varying vec3 vWorld;
varying vec3 vObject;
varying vec3 vViewDir;
varying vec2 vUv;

void main() {
  vec3 p = fishSwimPoint(position);
  vec3 n = normalize(fishSwimDir(normal));
  vec4 world = modelMatrix * vec4(p, 1.0);
  vWorld = world.xyz;
  vNormalW = normalize(mat3(modelMatrix) * n);
  vObject = position;
  vUv = uv;
  vViewDir = cameraPosition - world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
  if (uOutline > 0.0) {
    vec4 clipN = projectionMatrix * viewMatrix * vec4(vNormalW, 0.0);
    vec2 dir = normalize(clipN.xy + 1e-6);
    gl_Position.xy += dir * uOutline * 2.0 / uResolution * gl_Position.w;
  }
}
`;

export const OUTLINE_FRAGMENT = /* glsl */ `
uniform vec3 uInk;
void main() {
  gl_FragColor = vec4(uInk, 1.0);
  #include <colorspace_fragment>
}
`;

const NPR_FRAGMENT_HEAD = /* glsl */ `
uniform vec3 uColor;
uniform sampler2D uMap;
uniform float uHasMap;
uniform vec3 uLightDir;
uniform vec3 uPaper;
uniform vec3 uInk;
varying vec3 vNormalW;
varying vec3 vWorld;
varying vec3 vObject;
varying vec3 vViewDir;
varying vec2 vUv;

float fishHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fishNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(fishHash(i), fishHash(i + vec2(1, 0)), u.x), mix(fishHash(i + vec2(0, 1)), fishHash(i + vec2(1, 1)), u.x), u.y);
}
vec3 fishAlbedo() {
  vec3 c = uColor;
  if (uHasMap > 0.5) c *= texture2D(uMap, vUv).rgb;
  return c;
}
vec3 fishNormal() {
  vec3 n = normalize(vNormalW);
  return gl_FrontFacing ? n : -n;
}
`;

/** Engraving: tone from the key light and the pigment's value, rendered as
 * object-space line families that thicken and cross as the tone darkens, so
 * the hatching stays on the fish while it swims. */
export const INK_FRAGMENT = /* glsl */ `
${NPR_FRAGMENT_HEAD}
uniform sampler2D uInkMap;
uniform float uHasInk;
uniform float uSpacing;

float hatch(float coord, float darkness) {
  float d = abs(fract(coord) - 0.5) * 2.0;     // 0 on the line, 1 between lines
  float w = clamp(darkness, 0.0, 1.0);
  float aa = fwidth(coord) * 1.5;
  return 1.0 - smoothstep(w - aa, w + aa, d);
}

void main() {
  vec3 n = fishNormal();
  vec3 v = normalize(vViewDir);
  vec3 albedo = fishAlbedo();
  float lum = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  float diffuse = clamp(dot(n, normalize(uLightDir)) * 0.72 + 0.28, 0.0, 1.0);
  float tone = clamp(diffuse * mix(0.78, 1.12, sqrt(lum)), 0.0, 1.0);
  float dark = 1.0 - tone;
  vec3 o = vObject / uSpacing;
  // Three line families: cross-contour strokes, then a crossing set, then a fine third in the deepest shade.
  float ink = hatch(o.x * 0.96 + o.y * 0.28, smoothstep(0.22, 1.0, dark) * 0.75);
  ink = max(ink, hatch(o.x * 0.38 - o.y * 0.92, smoothstep(0.55, 1.0, dark) * 0.65));
  ink = max(ink, hatch((o.x * 0.7 + o.y * 0.7) * 1.6, smoothstep(0.8, 1.0, dark) * 0.55));
  // Contour shading: the silhouette's grazing band reads as a heavier line.
  float rim = 1.0 - abs(dot(n, v));
  ink = max(ink, smoothstep(0.82, 0.97, rim) * 0.85);
  if (uHasInk > 0.5) {
    // model/paint's ink map: grey line density, white = ink.
    ink = max(ink, smoothstep(0.08, 0.6, texture2D(uInkMap, vUv).r));
  }
  vec3 paper = mix(uPaper, uPaper * mix(vec3(1.0), albedo / max(lum, 0.05) * 0.5 + 0.5, 0.35), 0.8);
  vec3 colour = mix(paper, uInk, clamp(ink, 0.0, 1.0));
  gl_FragColor = vec4(colour, 1.0);
  #include <colorspace_fragment>
}
`;

/** Watercolour: pigment over paper as transmittance (paper · T^density, so
 * hues stay clean as they deepen), two soft value bands (light wash, shadow
 * glaze), granulation that sticks to the fish, paper grain, and pigment
 * pooling at the silhouette. */
export const WATERCOLOUR_FRAGMENT = /* glsl */ `
${NPR_FRAGMENT_HEAD}
uniform float uGrain;

void main() {
  vec3 n = fishNormal();
  vec3 v = normalize(vViewDir);
  vec3 albedo = fishAlbedo();
  float l = dot(n, normalize(uLightDir)) * 0.5 + 0.5;
  float band = smoothstep(0.42, 0.5, l) * 0.55 + smoothstep(0.72, 0.8, l) * 0.45;
  float gran = fishNoise(vObject.xy * 0.45) * 0.6 + fishNoise(vObject.yz * 1.3) * 0.4;
  float paper = fishNoise(gl_FragCoord.xy * 0.35) * 0.5 + fishNoise(gl_FragCoord.xy * 0.09) * 0.5;
  float rim = 1.0 - abs(dot(n, v));
  float density = mix(1.45, 0.72, band);
  density *= 1.0 + (gran - 0.5) * 0.45 * uGrain - (paper - 0.5) * 0.3;
  density += smoothstep(0.62, 0.95, rim) * 0.55;
  vec3 transmit = clamp(albedo / uPaper, 0.002, 1.0);
  vec3 colour = uPaper * pow(transmit, vec3(density));
  gl_FragColor = vec4(colour, 1.0);
  #include <colorspace_fragment>
}
`;
