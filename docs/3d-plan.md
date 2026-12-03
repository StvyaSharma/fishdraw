# fishdraw 3D — architecture and implementation plan

Goal: every fish the 2D engine can draw also exists as a **realistic 3D specimen**,
with all of the 2D version's diversity — 6 body shapes, 10 surface textures,
11 markings, 9 tails, every fin arrangement and fin texture, heads, jaws, teeth,
barbels, eyes, the 8 inspirations, and every colour gene — plus the things a side
view cannot show: girth, cross-section, fin splay, eyes on both sides, swimming.

This file is the contract every implementer works from. When a decision here
turns out wrong, change this file in the same edit as the code.

---

## 0. Non-negotiable rules

1. **The 2D engine's output must not change.** `tests/original-output.json` and every
   existing test must pass byte-for-byte. Any change inside `fishdraw.ts` or
   `traits/` must not add, remove or reorder a call to `rand()` / `random()`, and must
   not call `noise()` before the 2D engine first does (perlin initialises lazily from `rand()`).
2. **One source of truth.** A 3D fish is a pure function of
   `(seed, FishParams, colour Genes, form Genes)`. Same inputs → byte-identical
   buffers and textures. The 3D layer uses its own seeded streams
   (`colour/random.ts` → `stream(seed, '3d:<channel>')`, `valueNoise`), never the 2D globals.
3. **No 3D library in the model.** `model/` is plain TypeScript producing typed arrays
   and texture pixel buffers; it runs in Bun (tests, CLI) and in the web worker.
   Only `web/viewer/` imports `three`.
4. Deterministic, finite, valid geometry for **every** combination of preset × shape ×
   texture × marking × tail × finlet arrangement × fin texture × head option.
5. Use Context7 (`resolve-library-id` → `query-docs`) for Three.js / Vite / glTF API
   questions instead of guessing.

---

## 1. Coordinate systems

* **Construction space (2D)** — the engine's pre-frame coordinates: `x` grows head → tail,
  `y` grows downward, the fish is centred near (225, 150). All `FishSpec` data is in this space.
* **World space (3D)** — right-handed, Y up:
  `X = x − 225`, `Y = −(y − 150)`, `Z` = lateral. **+Z is the drawn flank** (the side the
  2D drawing shows); −Z is the far flank. 1 world unit = 1 construction unit.
* **Body surface parameters** — `s ∈ [0,1]` along the axis from snout tip (0) to the caudal
  peduncle end (1); `θ ∈ [0, 2π)` around the girth: `θ = 0` dorsal midline, `π/2` the +Z
  flank, `π` ventral midline, `3π/2` the −Z flank. (Implemented: `s` is uniform in the side
  outline's arc length; `θ` is uniform in girth arc length on each half, so the widest point
  sits at `Body3D.shoulderTheta(s)`, near but not exactly `π/2` — see §16.)
* **Body UV** — `u = s`, `v = θ / 2π`. Texture generators must work in *world-metric*
  units via `Body3D.metric(s, θ)` (local length/girth scale) so scales stay isotropic.
* **Side mapping** — `Body3D.fromSide(x, y, flank)` → `{ s, θ }` and
  `Body3D.toSide(s, θ)` → `{ x, y, flank, facing }` where `facing = |n·Z|` (1 = faces the
  viewer of the side view, 0 = grazing). This bridges every 2D raster (markings,
  the colour plan's regions) onto the 3D surface.

---

## 2. Data flow

```
seed ─┬─ parameters_for_preset ──► FishParams ─┐
      ├─ colour_for_preset ──────► Genes ───────┤
      └─ form_for_preset ────────► FormGenes ───┤
                                                ▼
          fishdraw.generate(...)  ─► { polylines, anatomy, spec: FishSpec }
                                                ▼
          model/build.ts  build(input, { detail }) ─► FishModel
             ├ frame3d.ts   Body3D (profile, cross-section, mapping)
             ├ body.ts      trunk + head loft mesh, operculum, sockets, mouth cavity
             ├ head.ts      eyes, jaws, lips, teeth, barbels, nostrils
             ├ fins.ts      every fin as membrane + rays
             ├ surface/     relief: scales, plates, scutes, lateral line, head bone
             └ paint/       albedo, iridescence, translucency, roughness from colour genes + markings
                                                ▼
          worker ─(transferable buffers)─► web/viewer (three.js)  /  model/export (glb, stl, obj)
```

---

## 3. `FishSpec` — what the 2D engine must expose (foundation)

`fish_parts` returns an extra `spec` recorded *while* it draws (no extra randomness):

```ts
interface FinSpec {
  kind: 'dorsal' | 'dorsal2' | 'pectoral' | 'pelvic' | 'anal' | 'tail' | 'adipose'
      | 'finlet' | 'ribbon';
  attach: 'dorsal' | 'ventral' | 'flank' | 'caudal';   // where the base sits on the body
  texture: 'soft' | 'spiny' | 'finlet' | 'adipose' | 'trait';  // fin_a | fin_b | finlet | fin_adipose | trait tail/ribbon
  base: Polyline;          // the resampled base curve, construction space
  rays: Polyline[];        // full ray polylines base → tip, *before* random trimming (fin_a: p; fin_b: base→tip)
  margin: Polyline;        // outer edge (tip outline)
  outline: Polyline;       // closed outline the 2D engine uses for clipping/colour
  webs?: Polyline[];       // fin_b: the scalloped membrane curves between ray tips
  side?: 'both';           // paired fins are mirrored to −Z
}
interface FishSpec {
  body: { top: Polyline; bottom: Polyline };           // 32 points each
  head: {
    top: Polyline; bottom: Polyline; gill: Polyline;   // fish_head curve0, curve1, curve2
    corners: [Point, Point, Point];                    // (x0,y0) snout, (x1,y1), (x2,y2)
    mouthTip: Point; jawHinge: Point; jawTip: Point;   // curve1[mouth_tip], jaw_pt0, jaw_pt1
    upperLip: Polyline; lowerLip: Polyline;
    teeth: { upper: [Point, Point] | null; lower: [Point, Point] | null; length: number; spacing: number };
    eye: { x: number; y: number; r: number; type: 0 | 1 };
    barbels: { kind: 'moustache' | 'chin' | 'snout'; centerline: Polyline; width: number }[];
  };
  fins: FinSpec[];
  ocellus?: { center: Point; radius: number; aspect: number };
  lateralLine?: Polyline;
  toFrame: { scale: number; dx: number; dy: number };   // construction → framed 2D (anatomy/colour space)
}
```

Capturing barbel centrelines, `fin_a` full rays and trait-tail roots/tips requires small
refactors of `barbel`, `fin_a`, `fin_b`, `finlet`, `fin_adipose`, `ribbonFin`, `tail()` —
returning extra data alongside their existing results, never changing random call order.
A test asserts the spec is deterministic and that `original-output.json` still passes.

---

## 4. Form genes — the morphology a side view cannot express

Declared with the colour system's `GeneSpec` shape (`colour/types.ts`) in `model/genes.ts`,
so DialKit panels, randomisation, presets and validation share one spec.
Sampled from `stream(seed, '3d:form')`; inspirations overlay researched values
(`FishPreset.form`). Defaults are also *derived* from FishParams where it is meaningful
(e.g. `body_curve_type` eel → round section; discoid → strongly compressed).

| key | range | meaning |
|---|---|---|
| `section.compression` | 0.15–1.6 | max half-width ÷ max half-height (butterflyfish ≈0.25, tuna ≈0.75, eel ≈0.9, catfish head >1) |
| `section.widthPeak` | 0.15–0.6 | where along `s` the body is widest |
| `section.shoulder` | 0.3–0.65 | height of maximum width within the section (0 top, 1 bottom) |
| `section.dorsalRidge` | 0–1 | sharpness of the back (0 rounded → 1 knife-edged) |
| `section.ventralKeel` | 0–1 | sharpness of the belly (keeled herring-like) |
| `section.bellyFlat` | 0–1 | flattened belly (catfish, sturgeon) |
| `section.peduncleKeel` | 0–1 | lateral caudal keels (tuna) |
| `head.width` | 0.5–1.6 | head width relative to body width at the gill line |
| `head.snoutWidth` | 0.2–1.5 | width of the snout tip relative to its height |
| `head.snoutFlatten` | 0–1 | dorso-ventral flattening of the snout (pike duck-bill, catfish) |
| `head.operculum` | 0–1 | gill-cover bulge and groove depth |
| `eye.bulge` | 0–1 | how far the eye protrudes |
| `eye.elevation` | −0.5–1 | eye orientation: 0 lateral, 1 dorsal-facing (bottom dwellers) |
| `fins.pectoralSplay` | 0–80° | abduction of pectoral fins from the flank |
| `fins.pelvicSplay` | 0–70° | abduction of the pelvic fins |
| `fins.fold` | 0–1 | accordion pleating of membranes between rays |
| `fins.curl` | 0–1 | lateral bend of fin tips and caudal cupping |
| `fins.thickness` | 0.2–2 | membrane/ray thickness multiplier |
| `skin.relief` | 0–1 | depth of scale/plate relief |
| `skin.wetness` | 0–1 | mucus clear-coat strength |
| `skin.asymmetry` | 0–1 | how much the far flank's pattern differs from the drawn flank |
| `motion.mode` | anguilliform / subcarangiform / carangiform / thunniform / labriform | swimming style; derived from shape, overridable |
| `motion.speed` | 0–2 | tail-beat frequency multiplier |
| `motion.amplitude` | 0–2 | undulation amplitude multiplier |

---

## 5. Body (`model/frame3d.ts`, `model/body.ts`)

**Profile.** Merge the head outline (`spec.head.top/bottom`, snout → gill line) and the trunk
curves (`spec.body.top/bottom`) into one sagittal profile from snout tip to peduncle; resample
to `S` stations by arc length (detail: preview 96, full 256). Per station: centre
`c(s) = (top+bottom)/2`, half-height `h(s)`. Eel bends come through `c(s)` automatically.

**Width.** `w(s) = compression · H · envelope(s)` blended with `h(s)` so thin peduncles stay
thin: `w = min(h·kmax, compression·mix(h, H·envelope(s), 0.6))`, where `H = max h`, the
envelope peaks at `widthPeak`, tapers to the snout according to `head.width/snoutWidth`, and
to the peduncle. The blend across the gill line is C¹ smooth.

**Cross-section.** Two half-superellipses joined at the shoulder:
`Y = c + h·sgn(cosθ)|cosθ|^(eTop|eBot)` offset so the widest point sits at `shoulder`,
`Z = w·sgn(sinθ)|sinθ|^eSide`; exponents from `dorsalRidge`, `ventralKeel`, `bellyFlat`
(flat belly: eBot < 1 squares the lower half), plus `peduncleKeel` as a lateral ridge near
`s → 1`, and `snoutFlatten` near `s → 0`. Must be smooth and non-self-intersecting for all
gene values.

**Head features baked into the loft**: the opercular groove along `spec.head.gill` (a
displacement dip, depth `head.operculum`), the opercle plate bulge, eye sockets (recess around
the eye position on both flanks), nostril pits, and the **mouth**: the loft is split along the
mouth line (`mouthTip`/`jawHinge`) so the lower jaw (owned by head.ts) can open by `jaw_open`;
a dark mouth-cavity mesh closes the gap. Subterminal mouths (`mouth_position = 1`) sit under
the snout.

**Mesh**: structured grid (S × 128 around, full detail), shared vertices, smooth normals
computed from the parametric surface (not face averages), tangents for normal mapping,
watertight with closed snout tip and a peduncle seam that the tail fin overlaps.

`Body3D` API (foundation): `point(s,θ)`, `normal(s,θ)`, `frame(s,θ)` (tangent, bitangent,
normal), `metric(s,θ)`, `fromSide`, `toSide`, `attach(x, y, flank)` → surface point + frame,
`midline(x, 'dorsal'|'ventral')`, `halfWidth(s)`, `halfHeight(s)`, `center(s)`, `sAtX(x)`.

---

## 6. Head parts (`model/head.ts`)

* **Eyes**: eyeball sphere at `spec.head.eye` lifted onto both flanks (`attach`), radius `r`,
  protruding by `eye.bulge`, oriented by `eye.elevation`. Separate parts: sclera/iris
  (iris colour from the colour genes' eye effect), pupil (dark disc, slightly oval), cornea
  (transparent clear-coated shell). `eye_type` 1 adds the 2D version's concentric ring band
  and highlight notch as iris texture detail.
* **Jaws**: lower jaw as its own lofted part hinged at `jawHinge`, rotated by `jaw_open`,
  length `jaw_size`; upper and lower **lips** as soft rims following `upperLip/lowerLip`.
* **Teeth**, where the drawing shows them: conical, back-curved, along both jaw rims inside the lips, count from
  `teeth_space`, length `teeth_length`, both sides of the mouth, instanced.
* **Barbels**: tapered tubes along the spec centrelines, lifted into 3D: moustache barbels
  from the maxilla on both sides sweeping back and out; chin barbels in pairs; sturgeon's four
  under-snout barbels (`barbel_type = 1`) in a row across the snout's underside. Gentle droop.
* **Nostrils**: paired pits/rims ahead of the eyes.
* **Head texture** (`head_texture_amount`): bony ridges and pores in the relief map (surface/).

---

## 7. Fins (`model/fins.ts`)

Every `FinSpec` becomes a **membrane surface** (structured grid: rays × samples along ray)
plus **ray geometry**, both with thickness (two faces + rim, so they render from both sides and
export watertight for printing).

* **Rays** come from `spec.rays` (the exact 2D ray curves incl. softness noise and curvature).
  Soft fins (`fin_a`): thin, segmented, branching toward the tip (normal-map joints, ray splits
  in the outer third). Spiny fins (`fin_b`): stiff tapered spines that extend past the membrane;
  membrane between tips follows `webs` (the 2D scalloped curves) — lionfish dorsals and
  pectorals must read as separate spines with web.
* **Median fins** (dorsal, second dorsal, anal, tail, adipose, finlets, ribbon) sit on the
  midline (`Body3D.midline`) in the Z = 0 plane; their base is fused into the body surface (a
  short fillet so there is no visible seam). Membranes pleat in ±Z between rays by `fins.fold`
  and tips curl by `fins.curl`. The caudal fin attaches over the peduncle seam; forked, lunate,
  heterocercal, pointed, truncate, ruffled, rounded, emarginate, swept tails all come from the
  spec outline/rays — never re-invented.
* **Paired fins**: pectoral base is a short vertical line on the flank at `f1_pt` → attached on
  both flanks via `Body3D.attach`; the fin plane is rotated by `pectoralSplay` around the base
  line. Pelvic fins attach just off the ventral midline
  on both sides, splayed by `pelvicSplay`. Mirrored for −Z.
* **Adipose**: fleshy, thicker, no rays. **Finlets**: small individual triangular fins with a
  single ray each (tuna trains). **Ribbon** (eel): continuous dorsal–caudal–anal margin.
* Visibility flags (`has_dorsal`, `has_pectoral`, …) are respected; fins clipped in 2D by
  the head mask simply sit behind the head in 3D (depth does what clipping did).
* Fin UVs: u along the base, v base → tip, so paint can do margins, ray tinting and tip fading.

---

## 8. Surface relief (`model/surface/`)

Native generators in body-UV space with world-metric spacing (`scale_scale` → scale size),
producing a **height field** (→ normal map), an **occlusion/cavity field**, a **roughness
modulation**, and a **scale-edge mask** for paint. One generator per texture trait, matching
the 2D semantics:

| id | trait | 3D treatment |
|---|---|---|
| 0 | layered | large deep-edged tiles (carp, tarpon), dark net |
| 1 | fine | small dense scales, low relief, fading toward the belly |
| 2 | crosshatch | deciduous silver: thin diamond mirrors, hardly any relief |
| 3 | veined | naked skin with muscle chevrons showing |
| 4 | smooth | naked, slick (catfish, moray) |
| 5 | cycloid | smooth-edged round scales |
| 6 | ctenoid | blunt comb-edged scales standing proud, onto the cheek, matte |
| 7 | ganoid | rhombic interlocking enamel plates, high gloss (roughness ↓), peg-and-socket rows |
| 8 | denticles | placoid micro-teeth oriented tailward (sandpaper relief, anisotropic) |
| 9 | scutes | **real geometry**: bony plates in 5 rows — dorsal midline, two lateral, two ventrolateral (the 2D rows −0.9/−0.12/0.74 lifted and mirrored), each a keeled, pointed plate |

Plus: **lateral line** (`lateral_line_type` 1 complete, 2 high-arch incomplete) as a row of
pored scales / canal groove; **head bone texture** (`head_texture_amount`) as ridges and pores
on the head region; scale coverage thinning toward the belly as in the 2D engine; relief
strength `skin.relief`; deterministic per-scale jitter. Scale grid must not collapse on the
narrow peduncle or snout (the 2D code's note about UV collapse applies: use metric spacing
and drop/merge rows where girth shrinks).

---

## 9. Paint (`model/paint/`)

Colour genes become PBR maps in body-UV and fin-UV space:

* **albedo** — `ground` → scene/paper backdrop; `countershade` as a true dorsal→ventral
  gradient by θ with its boundary gene; `blush` ventral warm wash; `pigment` re-runs the
  pigment-cell automaton (`colour/pigment.ts` rules) **natively on the UV grid** at metric aspect
  so spots/stripes/bars/labyrinth/network/mottled wrap around the body seamlessly, with fade
  toward belly, dark cores; `eyeBar` as a band through the eye in 3D (distance to a plane
  through the eye, both sides); `speckle`; fin tints, margins, pattern-on-fins; the eye effect's
  iris colour.
* **markings traits** (stripes, chevrons, reticulation, rings, ocellus, dark back, …) render as
  pigment: evaluate the 2D marking in side space and map via `fromSide/toSide`, rasterised as
  soft pigment density; far flank uses the mirror with `skin.asymmetry` warp so it is not a
  perfect copy. The ocellus is placed on both flanks.
* **iridescence / metalness** — `sheen` → lateral silver band: iridescence + metalness map
  (guanine reflectors), strongest on silver/azure palettes.
* **roughness / clear-coat** — scale-edge cavities rougher, ganoid plates glossy, `skin.wetness`.
* **fin translucency** — transmission/thickness maps; rays more opaque than membrane.
* **ink look** (optional style) — the 2D ink strokes rasterised into a line map for the
  engraved NPR style (see viewer).

All maps are `Uint8ClampedArray` RGBA buffers at configurable resolution
(preview 512×256, full 2048×1024 body; fins 1024² atlas), generated in the worker.

---

## 10. Model output (`model/types.ts`)

```ts
interface MeshData { positions: Float32Array; normals: Float32Array; uvs: Float32Array;
  tangents?: Float32Array; indices: Uint32Array; /** 0..1 position along the body axis for swim deformation */ axial: Float32Array }
interface ModelPart { name: string; group: 'body'|'head'|'eye'|'fin'|'tooth'|'barbel'|'scute'|'mouth';
  mesh: MeshData; material: MaterialRef; mirrored?: boolean }
interface TextureMap { width: number; height: number; data: Uint8ClampedArray; colorSpace: 'srgb'|'linear' }
interface MaterialDef { key: string; maps: Partial<Record<'albedo'|'normal'|'orm'|'iridescence'|'transmission'|'ink', string>>;
  params: { roughness: number; metalness: number; clearcoat: number; transmission: number; iridescence: number; ior: number; thickness: number; color?: string } }
interface FishModel { seed: string; parts: ModelPart[]; textures: Record<string, TextureMap>;
  materials: Record<string, MaterialDef>; bounds: { min: Vec3; max: Vec3 }; motion: MotionSpec; form: FormGenes }
```

`build(input, { detail: 'preview' | 'full' })`. Preview must be fast enough for live dial edits
(< ~150 ms typical in the worker); full detail is computed after edits settle.

---

## 11. Viewer (`web/viewer/`, `web/` integration)

* `View` gains `'model'`; URL `/?seed=…&view=model`. The worker builds `FishModel` and posts it
  with transferable buffers. The viewer component lazy-loads `three`.
* `MeshPhysicalMaterial`: albedo, normal, ORM, clear-coat (wetness), iridescence (sheen),
  transmission+thickness for fins, `side: DoubleSide` for membranes. Eyes: cornea transmission.
* Lighting: soft studio key/fill/rim + a procedural softbox environment (PMREM, `web/viewer/studio.ts`); optional underwater
  mode (fog, caustic light cookie). Shadow catcher on a ground plane.
* **Swimming**: vertex-shader (`onBeforeCompile`) lateral wave on Z driven by `axial`:
  `z += A(s)·sin(k·s − ωt)` with envelopes per `motion.mode` (anguilliform whole body,
  thunniform tail only, labriform almost rigid body + pectoral flapping). Fins, eyes, teeth and
  barbels deform with the body because they follow `axial` (§17). Pectoral flap.
  Pause/turntable controls.
* Looks: **Realistic** (PBR), **Ink** (engraved NPR: hatching by light + ink outlines via
  inverted hull + the ink line map), **Watercolour** (stylised shading, paper texture, edge
  darkening, granulation from the style genes).
* Panels: Anatomy and Colour as today, plus **Form** (form genes) and **Motion**; Reset per
  panel. Export: GLB, STL, OBJ, PNG still, turntable WebM.
* Accessibility: canvas has role/label like the painting; reduced-motion stops swimming.

---

## 12. Exports and CLI (`model/export/`, `cli.ts`, `formats.ts`)

* **GLB** written by our own minimal glTF 2.0 writer (works in Bun without WebGL), PBR
  materials incl. `KHR_materials_clearcoat`, `KHR_materials_iridescence`,
  `KHR_materials_transmission`, `KHR_materials_volume`; textures embedded as PNG via a minimal
  encoder (`Bun.deflateSync` / `CompressionStream`).
* **STL** (binary) — watertight print mesh: body + thickened fins merged.
* **OBJ + MTL**.
* CLI: `bun cli.ts --seed X --preset tuna --format glb > tuna.glb` (also `stl`, `obj`),
  `--detail preview|full`, `--form key=value` overrides.

---

## 13. Presets — researched form values

Each inspiration gets a `form` overlay with values from cited sources, recorded in
`docs/3d-morphology.md` (cross-section shape, width/height ratio, eye orientation, fin splay,
swimming mode): tuna (thunniform, round-ish section, peduncle keels), foureye butterflyfish
(extremely compressed, labriform), reticulated moray (anguilliform, near-round), northern pike
(subcarangiform, duck-bill snout), Atlantic sturgeon (5 scute rows, flat belly, subterminal),
red lionfish (spiny fins, compressed), channel catfish (depressed broad head, flat belly,
dorsal-ish eyes), Florida gar (cylindrical, ganoid, long narrow snout).

---

## 14. Tests

* 2D regression unchanged (`tests/original-output.json`).
* `FishSpec` determinism; spec rays end at the 2D margin.
* Every combination (preset × shape × texture × marking × tail × finlet × fin texture ×
  barbel/teeth flags) builds; all buffers finite; indices in range; no zero-area triangle
  ratio above a threshold; normals unit length; body mesh watertight.
* Fin bases lie within ε of the body surface; eyes sit on the head surface on both flanks.
* Same inputs → same hash of all buffers and textures; different seeds differ.
* `fromSide(toSide(s,θ)) ≈ (s,θ)` on the flanks.
* GLB parses (structure check: header, JSON chunk, accessors in bounds); STL triangle count.
* CLI formats.
* e2e: `view=model` renders a non-blank canvas, dial change re-renders, GLB download works.

---

## 15. Work breakdown (agents)

| phase | owner | files |
|---|---|---|
| A foundation | 1 agent | `fishdraw.ts`/`traits/*` spec capture, `model/types.ts`, `model/genes.ts`, `model/frame3d.ts`, `model/raster.ts`, `model/build.ts` with stubs, `three` dependency, base tests |
| B1 body & head | agent | `model/body.ts`, `model/head.ts` |
| B2 fins | agent | `model/fins.ts` |
| B3 relief | agent | `model/surface/**` |
| B4 paint | agent | `model/paint/**` |
| B5 viewer | agent | `web/viewer/**`, `web/view.ts`, `web/editor.tsx`, `web/artwork*.ts`, `web/routes/*`, `web/*Controls.ts` |
| B6 export/CLI/presets/docs | agent | `model/export/**`, `cli.ts`, `formats.ts`, `presets.ts` (`form`), `docs/3d-morphology.md`, README |
| C integration & visual QA | agent | anything |
| D independent review | agent | review, then fixes |

Phase B agents work in parallel in the same worktree and must stay inside their files. If an
interface in `model/types.ts` or `model/build.ts` must change, make the smallest additive change
and note it in §16 below.

## 16. Change log of interface decisions

### Phase A (foundation)

**FishSpec (fishdraw.ts, exported `FishSpec`, `FinSpec`, `HeadSpec`, `BarbelSpec`)** — as §3 with
these precisions:
* `head.top` is `fish_head` curve0 (snout → gill top); `head.bottom` is curve1 **reversed**
  (snout → gill bottom), so both start at the same snout point. `head.gill` is curve2 with its
  end points added (gill top → gill bottom).
* `barbels[].width` is the full width at the root (3); it tapers linearly to 0 at the tip.
  Centrelines run root → tip; chin barbels include the same random offset the drawing applies.
* Fin `rays`: fin_a — every ray polyline `p` after softness noise and curvature, before the
  random slice (`rays[i][0] === base[i]`); fin_b — `[base[i], tip[i]]` and `webs` = the `o`
  curves, `margin[i] === tip[i]`; finlet — `[base, tip]` for each spike (every third base point);
  adipose — no rays; trait tails (6–8) — `path(22, ray)` for the full s ∈ [0,1] of each ray,
  `base = [top, ...roots, bottom]`, `margin` = the un-inked edge; ribbon — every root → margin
  ray including the ones the drawing randomly skips, `base` = upper roots + tail end + lower roots.
  fin_a `margin` = first ray tip + resampled noisy tip outline + last ray tip.
* Visibility follows the drawing exactly. Quirk preserved: `finlet_type` 1 draws only the
  ventral finlet train when it exists (the dorsal one is overwritten), so the spec does too.
  `finlet_type` 3's second dorsal is drawn regardless of `has_dorsal`, so it is recorded regardless.
* `toFrame`: framed = construction · scale + (dx, dy). `fish_parts` returns scale 1 / 0 / 0;
  `generate` fills the real numbers. `generate()` returns `{ ..., spec }` (additive).
* `traits/types.ts` gained `FinGeometry` and `TailTrait` results may carry `fin?: FinGeometry`;
  `ribbonFin` returns `fin`; `traits/markings.ts` gained `ocellusSpot` and `lateralLineParts`
  (`lateralLine` unchanged). No rand()/random()/noise() calls were added or reordered:
  `tests/model/2d-output.json` (280 preset × variant hashes produced from the pre-change tree)
  guards this alongside `tests/original-output.json`.

**Body3D (`model/frame3d.ts`)**, `new Body3D(spec, form)`:
* Inputs named `x, y` are construction space; outputs are world space.
* Profile: head outline + trunk behind the gill line (nearest trunk index to `head.corners[1|2]`),
  forced strictly X-increasing from the snout, 512 internal stations uniform in outline arc
  length (independent of build detail), Gaussian-smoothed (σ = 2 stations) and Catmull-Rom
  interpolated (C¹). Sections are **vertical** (constant X): `fromSide`/`toSide` are exact
  inverses (tested to 1e-6).
* Width: §5 formula plus head factor (`head.width` before the gill line), snout blend to
  `snoutWidth · h`, +60 % `snoutFlatten` widening near the snout, +30 % `peduncleKeel` near
  s → 1; clamped to [0.05 h, 3 h].
* Section: two half-superellipse quarters per side joined at the shoulder,
  `Y = ys ± a·cos(φ)^eY`, `Z = w·sin(φ)^eZ`; exponents clamped to [0.35, 1.9] so the implicit
  normal is always defined: eZt ← dorsalRidge (and snoutFlatten), eZb ← ventralKeel, bellyFlat,
  snoutFlatten; eYt/eYb ← peduncleKeel near the tail, eYb ← bellyFlat. θ is reparameterised by
  girth arc length per half (32 nodes a quarter), so `metric(s,θ).dtheta = girth/2π` is constant
  around a section.
* Normals: `cross(∂P/∂θ, ∂P/∂s)` with ∂P/∂θ from the analytic implicit section normal and ∂P/∂s
  by central differences (δ = 1e-4) on the C¹ tables.
* API: `point(s,θ)`, `normal(s,θ)`, `frame(s,θ) → {tangent (+s), bitangent (+θ) = cross(t,n), normal}`,
  `metric(s,θ) → {ds, dtheta}` (world length per unit s / per radian), `girth(s)`,
  `shoulderTheta(s)`, `axisTangent(s)`, `fromSide(x,y,flank) → {s, theta, inside}`,
  `toSide(s,θ) → {x, y, flank, facing}`, `attach(x,y,flank) → {s, theta, point, tangent, bitangent, normal}`,
  `midline(x,'dorsal'|'ventral')` (same shape), `halfWidth(s)`, `halfHeight(s)`, `center(s)`,
  `sAtX(x)`, `sAtWorldX(X)`, `axial(X)`, fields `xStart`, `xEnd`, `length`, `maxHalfHeight`, `sGill`.
* Sections are cached per exact `s` (LRU 24): loop `s` outer, `θ` inner (texture code: iterate
  columns of constant u).

**Mesh conventions (`model/types.ts`, `model/mesh.ts`)**: CCW outward winding; tangents xyzw with
`bitangent = w · cross(normal, tangent)` pointing along +v (the body loft uses w = −1).
`axial = Body3D.axial(X)` = (X − xStart)/(xEnd − xStart), **unclamped** (barbels < 0, caudal fin
> 1); `MotionSpec` gives the envelope as a function of clamped axial.
Body loft layout (`loftBody`): S rings × (N+1) (seam duplicated), N snout-tip vertices, peduncle
cap (centre + N+1, flat +X normal). Preview 96 × 64, full 256 × 128.

**Textures (`model/raster.ts`)**: row 0 is v ≈ 0 (three.js DataTexture `flipY = false` reads it
directly; the glTF exporter must flip v or the images). Fields wrap in v, clamp in u.
`heightToNormal` is metric-aware (use `metricGrid(fn)` for big maps). Colours are composited in
linear light (`ColorField`) and sRGB-encoded by `colorFieldToTexture`.

**Form genes (`model/genes.ts`)**: keys `group.gene` exactly as §4; `motion.mode` is a choice id
into `motionModes` (0 anguilliform … 4 labriform). `formGenes(seed, params)` consumes one
sample per gene from `stream(seed,'3d:form')` in declaration order, then derived values from
FishParams centre range genes (`centre + (sample − mid)·0.35`) or fix choice genes.
`normalizeForm(form, fallback)` fills and clamps (unknown keys dropped). `form_for_preset`
overlays the optional `FishPreset.form` (field added, values left to B6).

**BuildContext (`model/types.ts`, implemented in `model/context.ts`)** — the contract that lets
body/head/fins/surface/paint be written in parallel:

```ts
interface BuildContext {
  readonly input: BuildInput; readonly options: BuildOptions; readonly detail: DetailSettings;
  readonly seed: string; readonly params: FishParams; readonly genes: Genes; readonly form: FormGenes;
  readonly spec: FishSpec; readonly fish: GeneratedFish; readonly body: Body3D;
  readonly finAtlas: readonly FinAtlasEntry[];
  random(channel: string): Random;   // stream(seed, '3d:' + channel), memoised per channel
  noise(channel: string): Noise;     // valueNoise per channel
  readonly parts: ModelPart[]; readonly textures: Record<string, TextureMap>;
  readonly materials: Record<string, MaterialDef>; readonly shared: SharedOutputs;
  addPart(part: ModelPart): void;
  addTexture(key: string, map: TextureMap): void;          // throws on duplicate key / bad size
  material(key: MaterialRef): MaterialDef;                 // creates with defaults if missing
  setMap(material: MaterialRef, slot: MapSlot, textureKey: string, map?: TextureMap): void;
}
```
* Stage order (`buildStages`): body → head → fins → surface → paint. Each stage is
  `(ctx) => void` in its own file; replace the stub, keep the export name.
* Channel names: prefix with the module (`'fins:rays'`, `'paint:pigment'`).
* `DETAIL` (context.ts): preview — stations 96, around 64, body texture 512×256 *(Phase C: 384×192)*, fin atlas 512 *(Phase C: 256)*,
  ray samples 12, tube segments 6, sphere 16; full — 256, 128, 2048×1024, 1024, 32, 12, 40.
* `finAtlas` is allocated by build before any stage (equal grid cells in `spec.fins` order, 1/64
  gutter); fin UV = rect.u0 + u·(u1−u0), rect.v0 + v·(v1−v0), local u along the base, v base → tip.
* Well-known keys: `MATERIAL` (body, fin, eye, pupil, cornea, tooth, mouth, barbel — created
  with neutral defaults; clearcoat from `skin.wetness`) and `TEXTURE` (body.albedo, body.normal,
  body.orm, body.iridescence, body.ink, fin.albedo, fin.normal, fin.orm, fin.transmission, eye.iris).
  paint/ owns material params; surface/ owns `body.normal`/`fin.normal`; paint/ writes ORM using
  surface's fields when present.
* `shared.surface.body|fins: SurfaceFields { height, cavity, roughness, scaleEdge }` (surface → paint);
  `shared.extra` for anything else (key by module, log the key here).
* Iris UV convention (head ↔ paint): (0.5, 0.5) pupil centre, radius 0.5 the iris edge.
* `build` validates every part (lengths, index range, finiteness) and every material map
  reference, throwing with the part name — run `bun test tests/model` after changing a stage.
* `BuildInput.form` is `Partial<FormGenes>`; missing keys come from `formGenes(seed, params)`.
  `BuildInput.fish` (a `generate(seed, params)` result) skips regenerating the 2D fish: the
  Phase A preview build takes 5–15 ms given `fish`, while `generate` itself takes ~90 ms.

### Phase B6 (export, CLI, presets)

* **UV correction to the textures note above:** no flip is needed for glTF. glTF puts texcoord
  (0,0) at the image's first (top) row, and model textures store row 0 at v ≈ 0, so GLB writes
  UVs and PNG rows unchanged. This matches what three.js does with `flipY = false` for both
  DataTexture and GLTFLoader. OBJ is the format that needs a flip: `vt = (u, 1 − v)`.
* `model/export`: `exportGLB(model, {unitScale?}) → Promise<Uint8Array>` (browser-safe,
  `CompressionStream`), `exportGLBSync` (Bun), `exportSTL(model, {scale?, excludeGroups?}) →
  Uint8Array` (Z up), `exportOBJ(model, {mtlName?, textureFiles?}) → {obj, mtl}`,
  `encodePNG`/`encodePNGSync`. GLB root node scale is 0.001 by default (1 unit = 1 mm). Fin
  materials are `doubleSided` and use thin-walled transmission (no `KHR_materials_volume`, which
  the validator flags on double-sided materials); other transmissive materials (cornea) get
  volume. Albedo alpha < 255 means `BLEND` for fins and `MASK` (cutoff 0.5) otherwise.
  `params.color` is always written as `baseColorFactor` (the tint), and the `ink` map is not
  exported. Scene `extras` carry `seed`, `motion` and `form`.
* CLI: `execute(args) → string | Uint8Array` is the entry point; `run(args)` is text-only and
  throws on glb/stl. `formats` stays 2D-only; `modelFormats` lists glb/stl/obj.
  `cliForm(seed, preset, params, overrides)` = `formGenes(seed, params with trait overrides)`
  + `preset.form` + `--form` overrides.
* Preset `form` values and their sources are in `docs/3d-morphology.md`.

### Phase B4 (paint)

No shared files were changed; everything lives in `model/paint/**`.

* **Maps** (RGBA8, row 0 = v ≈ 0, alpha always 255):
  * `body.albedo` (sRGB), body UV at `detail.bodyTexture`.
  * `body.orm` (linear): R = occlusion (from `surface.body.cavity` when present, else 1),
    G = roughness, B = metalness. This is the glTF ORM layout.
  * `body.iridescence` (linear): R = intensity (three.js `iridescenceMap`), G = thin-film thickness
    0..1 (three.js `iridescenceThicknessMap`). The range is in `extra['paint.info'].iridescenceThicknessRange`,
    currently [120, 420] nm.
  * `body.ink` (linear, grey): the 2D line work read onto the body, for the engraved look. It
    contains scale texture, head, face and marking strokes. It leaves out shade hatching, strokes of
    the paired fins, and lines within ~1.5 units of the silhouette.
  * `fin.albedo` (sRGB), `fin.orm`, `fin.transmission` (linear: R = transmission, G = thickness 0..1
    × `params.thickness`) and **`fin.ink`** (extra key, exported as `FIN_INK`), all in the fin atlas.
    Gutters are filled with plain membrane colour.
  * `eye.iris` (sRGB, 128² preview / 256² full) on MATERIAL.eye `albedo`, using the iris UV
    convention. Pupil radius is 0.457 of the iris, as in the 2D eye.
* **Material params.** Paint sets every MATERIAL key. When a map holds a quantity, the param is the
  **glTF factor 1** and the map holds the absolute value:
  * body: roughness 1, metalness 1, iridescence 1 (0 when nothing is iridescent), color `#ffffff`.
  * fin: roughness 1, metalness 1, transmission 1.
  * Clearcoat comes from `skin.wetness` (body 0.15 + 0.85·wet, +0.15 for ganoid scales).
  * fin `thickness` = 0.6 × `fins.thickness` world units.
  * cornea: transmission 1, ior 1.376.
  * pupil, tooth, mouth and barbel get colours and roughness derived from the palette.
* **`extra['paint.info']`** (`PaintInfo`): `{ iridescenceThicknessRange, ink: { body, fin }, ms }`.
* **Fin atlas coordinates.** Paint matches fins.ts's layout: u is the arc fraction of the ray roots
  along the base, and v runs root → edge along each ray.
* **Markings.** For ids ≥ 5, paint finds the strokes in the drawing itself, so the 2D engine needed
  no extra hooks. The marking group is the `ink` run after the last `texture` run of
  `generate().tags`, with lateral-line and ocellus strokes recognised by their spec. If
  `fish_parts` reorders its stroke groups, update `paint/strokes.ts`.
  * The ocellus is drawn analytically from `spec.ocellus`, on both flanks.
  * Legacy ids 1–4 hide their pattern inside the scale strokes, so they are re-grown natively with
    the same rules (blotchy dots, mottling, period-30 bars, stipple).
  * The far flank is a mirror, warped by `skin.asymmetry`. The warp is zero at the midlines.
* **Pigment.** The automaton re-runs on a surface "reduced grid": columns of equal flank length,
  each holding girth / cell cells around, with rows wrapping. The cell size does not depend on
  detail, so preview and full show the same pattern.
* Paint does not consume 2D randomness. Its channels are `paint:*` (ctx.random and ctx.noise).

### Phase B2 (fins)

Files: `model/fins.ts` (stage), `model/fins/layout.ts` (FinSpec → 2D columns), `model/fins/place.ts`
(lift into 3D), `model/fins/geometry.ts` (shell + tubes), `tests/model/fins.test.ts`. No shared file changed.
* **Parts** (all `group: 'fin'`, `MATERIAL.fin`): `fin.<kind>` membrane and `fin.<kind>.rays`
  (soft rays / spines); paired fins add `.far` copies (`mirrorZ`, `mirrored: true`). A kind that occurs
  twice gets `.<attach>` (`fin.finlet.dorsal`, `fin.finlet.ventral`). Every part is a set of closed,
  outward-wound shells (welds watertight; positive volume): membranes are front face + back face + rim
  around a rays × samples grid; rays are capped tapered tubes (spines close to a point). Rays and
  membrane intersect (separate shells), so an STL union is self-intersecting but closed.
* **Layout from the spec, never re-invented.** Columns follow `spec.rays` (bent so their ends land on
  `spec.margin`), with extra columns between rays that blend the two neighbours (more where a long
  stretch of margin lies between two tips). Spiny fins: straight spines; the membrane ends where the
  `webs` meet each spine and between spines follows the web, **dipped toward the base by up to
  0.45 × the spine gap** (the 2D web dips 2 units) so lionfish read as spines joined by a web. Finlet
  trains: one small triangular fin per spike (base point before → after, ray up the middle). Adipose:
  thick fleshy rayless lobe base → margin. Trait tails: `base = [top, roots…, bottom]` with `rays[i]` at
  `base[i+1]`. Ribbon: split back into upper / 17-point join / lower; the join fans from the
  peduncle end's height. Repairs where the 2D data cannot make a surface: columns pointing into the
  body (the 2D softness noise pushes zero-height edge rays down) become short stubs; columns that
  cross are blended toward a Coons patch, and where the spec's rays (so its outline) truly cross, the
  folded stretch is bridged from the columns either side (roots never move).
* **Placement.** Median roots are moved onto `Body3D.midline` (in 2D, fading out by 60 % of each
  column, then re-untangled) and buried along the column's backward direction bent inward
  (`depth ≈ 1.5 × fillet`), with a fillet (half-width ≤ 0.055 H and ≤ 0.45 × local half-width, ≤ 0.3 ×
  column length, tapered to 15 % at the base ends) fading over ~2.5 fillets. Caudal roots wrap the
  peduncle: in front of `xEnd` the tail is as thick as the body there and tapers over 2.5 × the end
  half-width behind it, so the cap/seam is covered. **Pectoral:** rest plane through `attach(base
  to `attach()`; points that would sink into the body are pushed out (ellipse approximation of the
  section). **Pelvic:** origin `body.point(s, π − PELVIC_OFFSET)` (0.24 rad off the ventral midline),
  rest plane = XY, rotated about the base line by `pelvicSplay` (down → +Z).
* `fins.fold`: pleat amplitude `0.3 × fold × ray spacing × t`, alternating sign per ray (rays on the
  crests and troughs), zero at the base. `fins.curl`: median tips bend ±Z (seeded sign, one draw per
  fin from `fins:curl`), caudal lobes cup (stronger toward both lobes), paired fins cup toward the
  body. `fins.thickness` scales membrane (0.0038 H), rays (0.008 H) and spines (0.022 H, ≤ 5 % of the
  spine length) where H = `Body3D.maxHalfHeight`.
* **UVs** use paint's convention (see the Phase B4 note): u = arc fraction of the spec ray roots,
  interpolated between rays by arc along the base and clamped outside the first/last ray; v = arc
  length ÷ the spec ray's length (v = 1 at the tip; spiny membranes end below 1, spines reach 1;
  buried roots v = 0). Rayless fins use the base fraction / column length. Mirrored copies share UVs.
* **`ctx.shared.extra['fins.layout']`** (`FIN_LAYOUT_KEY`, type `FinPaintLayout[]` in `model/fins.ts`):
  per built fin `{ index, kind, texture, parts, rays: { u, kind: 'soft' | 'spine', branch }[] }` —
  ray positions in atlas u (soft rays branch from v ≈ 0.62).
* Random channel: `fins:curl`. Preview fins take ~6–18 ms, full ~20–45 ms.

### Phase B5 (viewer)

* **Worker protocol** (`web/artwork.worker.ts`): in `{ id, request: ArtworkRequest }`, out
  `{ id, result?: Artwork, error?: string }` (`ArtworkReply`). `ArtworkRequest` gained
  `form?: Partial<FormGenes>`; `Artwork` gained `{ kind: 'model', model: FishModel, detail }`.
  A `view: 'model'` request is answered twice with the same id: the preview model at once, then
  the full model if no newer request arrived within 400 ms. Every mesh/texture buffer is
  transferred (deduplicated by `ArrayBuffer`). The worker reuses the cached `generate()` result
  (`fishFor`) as `BuildInput.fish`. A failed full build keeps the preview on screen.
* The Motion panel's genes (`motion.*`) are **not** sent to the worker: the viewer recomputes the
  `MotionSpec` live with `motionSpec(form, { xStart: motion.axialOrigin, length: motion.axialLength })`,
  so speed/amplitude/mode never rebuild the model. Shape genes (every other group) do.
* Viewer reads maps per glTF semantics: params are factors, maps multiply them (paint writes
  factor 1 where a map holds absolute values); `params.color` multiplies the albedo map.
  ORM → `aoMap`/`roughnessMap`/`metalnessMap`; iridescence R → intensity, G → thickness over
  120–420 nm; transmission R → `transmissionMap`; `ink` R = line density (white = ink).
  Body maps wrap in v (`RepeatWrapping`), everything else clamps. Part groups `fin` and `mouth`
  render double-sided; `MATERIAL.cornea` is visible only in the PBR look.
* Swim deformation (all looks, shadows included) uses `axial` + MotionSpec in the vertex shader
  and turns each section with the midline slope.

### Phase D (realism)

Goal: the Realistic look reads as specimen photography; Ink and Watercolour stay stylised.
Visual QA in the real viewer (default 3/4 camera, side, rotations, close-ups) for the 8
inspirations, 8 procedural and 8 explorer seeds against `view=lines`.

Interface changes (all additive):
* `SkinFields` gained `scaleId` (random 0..1 per scale/plate, 0.5 off the scales) and `pocket`
  (0..1 band along each scale's exposed margin and plate borders). surface/ publishes them as
  `ctx.shared.extra['surface.scaleId']` (`SCALE_ID`) and `['surface.scalePocket']` (`SCALE_POCKET`),
  both body-UV `Field`s at `detail.bodyTexture`.
* `markingRaster(params, spec, strokes, cell, noise?)` returns `{ dark, pale }` (`MarkingFields`)
  instead of one `SideRaster`; new `occlusionRaster(spec, cell) → { ao, slit }`.
  `SideRaster` gained `distance(level)` (chamfer distance transform), `at(i)` and an optional
  `radiusY` for `blur`.
* `LayoutOptions.bodyDepth?` (fins.ts passes 2·maxHalfHeight).
* `fin.albedo` alpha is no longer always 255: the frayed margin between rays is cut back by
  alpha (GLB fins were already `BLEND` when alpha < 255; the viewer uses alpha-to-coverage).
* `raster.blur`'s vertical pass runs row-major (same sums, cache-friendly).

Changes by area:
* **Markings are pigment fields, never pen lines** (paint/markings.ts). Stripes/chevrons: the
  parallel passes are fused by a closing (blur → threshold → soften) into filled bands.
  Reticulation: a distance field of the cell edges becomes a continuous dark net (width ≈ ¼ of
  the cell spacing, noise-modulated) around paler polygonal cells. Ringed spots: filled dark core,
  pale halo, faint diffuse rosette. Ocellus: solid black core, crisp pale ring, soft dusky outer
  shadow. Dark back: anisotropic blur (along > across). Pigment pattern `network` is a filled net
  around pale cells (was a line around each cell). Pattern and marking edges shift scale by scale
  (`scaleId`), so they follow scale boundaries; the lateral line is fainter.
* **Silhouette fairing** (frame3d.ts `fairProfile`/`fairSeries`, 3D only): variable-window
  Gaussian on depth (σ 3.2 % of the length), centre (1.2 %) and width (4.5 %), window capped at
  ~0.35 of the local half-depth (depth/centre), zero ahead of the jaw hinge and ramping in by
  ~20 % of the length, eased at the peduncle; then a curvature-limited Laplacian pass. No global
  rescale (it moved the lips). Eel bends survive (centre window is short and depth-capped).
* **Visible scales** (surface/skin.ts): relief amplitude `(1 + 0.95·relief)·amp` (was
  `relief·amp`) so low-relief genes still show scales; per-scale tilt ×3 (glints), domed scales
  rising to the exposed margin, larger position/size jitter, ~5 % regenerated scales (flatter,
  odd tilt, no circuli, off-tone), stronger circuli and ctenii. Smooth skin: microtexture floor,
  mucus pores, myomere shading ×2.5. Measured mean |n.xy| of the body normal map at full detail:
  pike 0.036 → 0.14, butterflyfish 0.040 → 0.11, gar 0.09 → 0.19.
* **Paint follows the scales** (paint/body.ts): albedo darkens along each scale's exposed margin
  (`pocket`), per-scale tone (±8 %), roughness and guanine reflectance per scale, per-skin finish
  (ganoid glossy, cycloid/layered satin, ctenoid rougher, denticles matte with a weak coat,
  smooth skin slick, scutes dull bone). Baked occlusion in albedo and ORM: fin–body joints, gill
  slit (dark below, fading to the nape), throat, orbit. Body paint runs in two passes at full
  detail: soft pigment/markings on a 2× coarser grid, everything scale-bound per texel.
* **Fins**: membranes more transmissive, frayed margins (alpha) between rays, thinning toward the
  edge, visible ray lines, AO at the base. Spiny fins are incised by spine length against body
  depth: the web meets a spine at `clamp(0.98 − 0.95·len/depth, 0.5, 0.9)` of it and dips deeper
  between spines — lionfish dorsal spines stand free over their outer half, its pectoral rays read
  as separate feathery rays; perch-like spiny dorsals keep a notched web.
* **Eyes**: iris with radial striae, guanine flecks, melanin spots, darker upper half and dark
  limbus; the 2D ring band only as faint growth zones; orbit shadow ring in the skin.
* **Viewer** (web/viewer/scene.ts, new studio.ts): procedural softbox environment via PMREM
  (cyclorama, key box, two rim strips, fill card, floor bounce, kicker), seamless backdrop with a
  light pool, soft contact-shadow pool under the fish, 2048² key shadow; Khronos Neutral tone
  mapping (AgX was tried; it greys saturated palettes), exposure ×1.05; MSAA as before. Physical
  materials per part: skin clear coat with `clearcoatNormalMap` = the body normal map (a coat over
  the geometric normal hid the scales), sheen, `normalScale` 1.7; a realism shader patch
  (`Realism`): wrapped, tinted diffuse (subsurface feel), back-lit transmission for thin parts
  (fins glow against the light) and Toksvig roughness from the mip-filtered normal length.
  Fins alpha-to-coverage; cornea clear, env-reflective; dark glassy pupil; enamel teeth; soft
  dark-pink mouth; barbels with sheen. Tuna `head.operculum` 0.35 → 0.20.

Tests changed (intended behaviour): paint.test uses `markingRaster(...).dark`; the butterflyfish
eye-bar contrast bound is ×0.3 of the flank (flank mean now includes scale pockets); the surface
normal-map seam test compares with rows beside the seam rather than the (relief-faded) belly.

Timings (10 preset seeds, Bun, this laptop): preview mean 139 ms (body 17, fins 10, surface 23,
paint 86); full mean ≈ 1.8 s (surface ≈ 1.0 s, paint ≈ 0.7 s; paint was ≈ 1.0 s before the
two-pass split). `bodySkin` at 2048×1024 swings between ~0.3 and ~1.3 s for the same input from
run to run (JIT tier changes in one very large function); splitting its per-mode texel loops into
small functions is the next performance step.

Remaining gaps vs photorealism (for a later phase): the tuna's gill line still reads as a full-depth
dark seam where the 2D drawing has one; eyes are still a sphere in a socket (no eyelid-like skin
fold or refracting lens depth); fins have no real thickness variation or fin-ray segmentation in
geometry; no screen-space AO (only baked) and no depth of field; fin translucency is a single
transmission layer (no scattering inside the membrane); markings come from 2D strokes, so a few
very sparse stroke sets still give thin bands rather than broad patches.

---

### Phase F (geometry: one anatomy, one form)

* `body.anatomy` (`model/anatomy.ts`) holds the gill line, eye (with pupil outline and iris),
  preopercle, mouth and head size; `Body3D.spec.fins` is the drawn fins with the pectoral moved
  rigidly behind the gill, so `ctx.spec` is always `body.spec`. Only ink reads `ctx.fish.spec`
  (its strokes are still where the drawing put them).
* `body.relief` (`model/relief.ts`) moves the skin in Z only, as a function of the side view. So
  the silhouette, `fromSide`/`toSide` and every side raster stay exact, and no triangle's
  side-view winding can turn over.
* `body.ts` adds mesh edges along the gill, orbit and mouth lines by splitting triangles; the two
  flanks mirror exactly. Parts: `body` + `mouth` are one closed solid, `jaw` + `jaw.inner`
  another. `lip.*` and `mouth.cavity` are gone: lips are relief.
* The jaw's turn is full at the cut and eases to nothing at the throat, so the throat never opens
  (§17 says the half is simply turned: turned rigidly it overlaps the throat's skin).
  Opening = half the drawn angle (0–22°).
* Width tapers as 1 − u² over the last 18 % to zero; cap, caudal sleeve and its paint are deleted.
* Form genes `pupil.size/stretch/point/lid/iris` are sampled last (older genes keep their values).
* Adipose base reaches half way under the drawn overhang. Pectoral webs keep the incision but not
  the deepened scallop.

### Phase F (skin: one scalar, one generator)

* `surface/types.ts` is the skins as data: outline, count, overlap, step, pigment (rim, tone, mottle,
  freckle: what is left to see when relief mips away) and finish (roughness and coat of skin, scale
  and belly; guanine; IOR). Counts are near real lateral-line counts; size goes with
  √(trunk length × flank height). "Smooth" on a crescent tail is a tuna: minute scales.
* `surface/cover.ts` is the one scalar (gill × orbit × fin-root distance × belly). `scales.ts` spreads a
  fixed number of rows and columns so their spacing is in proportion to it, and each scale is drawn
  in its own lattice cell: spacing and size are one quantity, and scales never part.
* Drawn hindmost first into the maps; lattice search, head ridges, veins, cross-fade, circuli, noise
  and amplitude floors are gone. Heights are proportional to `skin.relief`. `head_texture_amount` is
  the opercle's growth rings and the head pores' size.
* `SurfaceFields.roughness`/`coat` (body) are absolute; new map slot `coat` (`body.coat`, R), also
  KHR clearcoatTexture. `MaterialParams.clearcoatRoughness`. Wetness moves both a little.
* The gill opening is geometry only; fin membranes are opaque in alpha to the edge; speckles and
  stipple are freckles of varied size; a ringed spot is one closed outer ring, filled.

---

## 17. One anatomy, one form (Phase F)

The constraint: a fish's parts are not independent drawings. The gill cover overlaps the
pectoral root, the skin closes around the eye, the jaws are two halves of one head, the trunk
tapers into the tail. 2D got this from clipping; the 3D port dropped the clipping and placed each
part from raw pen geometry. The model that meets the constraint:

1. **One anatomy** (`model/anatomy.ts`, small): eye, gill line, preopercle, mouth tip and corner,
   pectoral root, plus two distances, `behindGill(x, y)` and `fromOrbit(x, y)`. Each fact is
   defined here once; geometry, surface and paint read it. No other file reads
   `spec.head.gill` / `spec.head.eye` or adds its own gill offset.
   - Eye: r and centre limited so the orbit stays inside the head outline.
   - Pectoral root: the fin moves rigidly tailward until its root is behind the gill line.
2. **One form**: the skin is the smooth loft plus a single relief function over the whole body.
   Anything the mesh can resolve is geometry (orbit closing around the eyeball, gill cover
   overlapping the trunk, muscle masses split at the midline, swelling under each fin root);
   anything finer (scales, pores) is the normal map. Nothing is drawn in both.
3. **Jaws are the two halves of the head**, divided by one straight cut in side view from mouth tip
   to mouth corner, the lower half turned about the corner. Works at any mouth slope. The 2D
   opening sets how open, within a range a fish at rest would show.
4. **The trunk tapers** in width into the tail; there is no cap and no sleeve.
5. **Skin reads the same two distances**: scale size falls to the orbit, gill edge and fin roots.
   Types differ by scale shape, count and finish, not by detail below the texture's resolution.
   Finish follows the skin type; wetness is a small modifier. Pores lie on the anatomy's lines.

Rules added after the second review (they override earlier sections):

* **Swimming** (`model/motion.ts`): one midline, integrated from its heading, so the body bends
  without stretching and the caudal fin follows the peduncle. A vertex moves rigidly with the
  section named by its `axial`; paired fins and barbels take their root's. The pectorals paddle
  about `rig.pectoral`. There is no jaw breathing, and no `lowerJaw` role or `jawPivot`.
* **Paired fins** keep their drawn side view and lean out from the root by their splay. There is
  no `fins.pectoralSweep`. Spiny fins use the drawn webs as they are.
* **Scutes** are skin: the drawing's rows, full length, skipping fin roots, on the relief, painted
  with the body's maps. There is no scute material or `scute.normal`.
* **Eyes**: the cornea is a spherical dome; iris rings are painted only.
* **Skin type** is `scale_type` alone.
* **Outline hollows** tighter than the body is deep are filled by a bounded amount before fairing
  (`fillHollows`); bumps and the tail stay as drawn.
* **Teeth** stand only where the drawing shows them (`spec.head.teeth` is null otherwise). **Rays**
  taper into their split; joints are in the normal map only. **Scutes** stand on bare skin.
