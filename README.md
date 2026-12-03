# fishdraw

Procedurally generated fish drawings, with a TypeScript drawing engine, a Bun CLI, and a live [DialKit](https://github.com/joshpuckett/dialkit) editor. Based on [Lingdong Huang’s fishdraw](https://github.com/LingDong-/fishdraw).

![](samples/000020.svg)

## Requirements

[Bun](https://bun.com/) 1.3 or newer. This project uses Bun for installation, development, builds, and tests. Node.js is not required.

```sh
bun install
bun run dev
```

Open the address printed in the terminal (by default `http://127.0.0.1:3000`). The editor is a [Vite](https://vite.dev/) app with [TanStack Router](https://tanstack.com/router): the specimen lives in the URL, so every fish is a shareable link such as `/?seed=Salmo+salar&inspiration=pike&view=engraved`. Set `PORT` to change the port.

## Live editor

Use the native DialKit panel to enter a seed and click Draw, or click Random. DialKit controls adjust its body, scales, pattern, fins, tail, eyes, jaw, teeth, and barbels. Reset restores that seed’s starting parameters. A new seed starts with its own parameters.

The editor **paints** each fish in watercolour with [p5.brush](https://github.com/acamposuribe/p5.brush). Use **View** to switch to **Engraved colour**, the same colouring as plotter-ready hatching with one pen per pigment, or to the plain **Line drawing**. Every seed carries its own colour genes: one of eight palette families, countershading, a lateral sheen, a pigment pattern grown by a pigment-cell simulation (spots, stripes, bars, labyrinths, a reticulated net) or soft mottling, fin tints and margins, an eye bar, speckle, and how wet and granular the paint is. The **Colour** panel shows every gene, grouped by effect; Reset colour restores the seed's own. Each inspiration fixes the colouring it is known for, so the lionfish is red and barred and the butterflyfish yellow with an eye bar. See [the colour notes](docs/colour.md) for the biology behind each effect and how to add your own.

Choose an **Inspiration** and click **Apply Inspiration** (or Draw). There are eight researched starting points: bluefin tuna, foureye butterflyfish, reticulated moray, northern pike, Atlantic sturgeon, red lionfish, channel catfish, and Florida gar. These are artistic interpretations with simplified anatomy, not species identification drawings. Their sources and limitations are recorded in [the morphology research](docs/fish-morphology.md).

**Explore all traits** makes reproducible combinations from the entire catalog. **Original procedural fish** preserves the original seeded drawings. Random generates a new name using the selected inspiration. Each named inspiration keeps its anatomical family while the seed varies body proportions, fin lengths and placement, head proportions, and texture density. You can freely mix and edit every starting point, and Reset restores it.

Click **Randomise traits** to immediately pick a new combination from the full catalog. It generates a new seed, selects Explore all traits, and updates the anatomy controls to match. You can edit the result, reset to that combination, or reproduce it using its seed.

The expanded catalog includes six body profiles, ten surface treatments, eleven marking styles, and nine tail shapes. Smooth-edged and comb-edged scales, diamond armor, denticle-inspired ticks, and scute rows are separate from pigment markings. Combine longitudinal stripes, chevrons, reticulation, ringed spots, an ocellus, and dark-back hatching with any surface. Additional controls cover complete or incomplete lateral lines, individual fin visibility, dorsal/anal placement, two dorsals with finlets, adipose fins, a continuous eel margin, snout proportions, terminal/subterminal mouths, and chin or under-snout barbels.

Download a PNG of the current view, or SVG, animated SVG (SMIL), JSON, CSV, or PostScript. In the coloured views the vector formats carry the engraved colour: SVG has one path per pen, PostScript switches pens with `setrgbcolor`, and JSON and CSV give each stroke its colour. The Export folder contains the format, animation speed, and Download action. Generation runs locally in your browser; drawings are not uploaded.

The editor uses React, DialKit, Motion, and p5.brush (its standalone WebGL2 build, so p5.js isn't required). The drawing engine and the colour planner have no runtime dependencies.

## CLI

```sh
bun run generate > output.svg
bun run generate --seed "Biggus fishus" --format smil --speed 2 > animated.svg
bun run generate --seed "Salmo salar" --format json > fish.json
bun run generate --seed "River specimen" --preset sturgeon > sturgeon.svg
bun run generate --seed "Reef specimen" --preset butterflyfish --texture smooth --pattern chevrons > reef.svg
bun run generate --seed "Invented specimen" --preset explorer > invented.svg
bun run generate --seed "Pterois rex" --preset lionfish --colour > lionfish-colour.svg
bun cli.ts --list-presets
bun cli.ts --list-traits
bun cli.ts --help
```

- `--seed`: a string used to generate the fish and its caption. If omitted, a pseudo-Latin name is generated.
- `--format`: `svg` (default), `smil`, `json`, `csv`, or `ps`; or a 3D model as `glb`, `stl`, or `obj` (see [3D specimens](#3d-specimens)).
- `--speed`: a positive multiplier for SMIL drawing speed; `2` draws twice as fast.
- `--preset`: `procedural` (default), `explorer`, or a named inspiration ID from `--list-presets`.
- `--shape`, `--texture`, `--pattern`, `--tail`: independent overrides using stable keys from `--list-traits`.

Invalid arguments produce an error on stderr and a nonzero exit status.

## 3D specimens

Every fish the engine draws also exists as a 3D model. The model includes everything a side view can't show: the girth and cross-section, head width and snout shape, eyes on both flanks, fin splay, and swimming. In the editor, switch **View** to the 3D model (`/?seed=…&view=model`) to orbit the specimen and watch it swim. The **Form** panel exposes the form genes (cross-section, head, eyes, fins, skin, motion), and the model can be downloaded as GLB, STL or OBJ. Each inspiration fixes researched form values: the tuna gets peduncle keels and thunniform swimming, the butterflyfish a knife-thin disc, the catfish a broad flat head with upward-looking eyes. Sources and caveats are in [the 3D morphology notes](docs/3d-morphology.md); the architecture is in [the 3D plan](docs/3d-plan.md).

```sh
bun cli.ts --seed "Thunnus rex" --preset tuna --format glb > tuna.glb
bun cli.ts --seed "River specimen" --preset sturgeon --format stl > sturgeon.stl
bun cli.ts --seed "Reef specimen" --preset butterflyfish --format obj --mtl reef.mtl > reef.obj
bun cli.ts --preset catfish --format glb --detail preview --form section.compression=1.2 --form motion.mode=anguilliform > odd.glb
bun cli.ts --list-form
```

- `--format glb`: binary glTF 2.0. Each part (body, eyes, fins, teeth, barbels, …) is its own mesh, grouped under `fish → group → part` nodes. Materials are PBR metallic-roughness with embedded PNG base colour, normal and occlusion-roughness-metal textures. Wet skin, guanine sheen and translucent fins use `KHR_materials_clearcoat`, `KHR_materials_iridescence`, `KHR_materials_transmission`, `KHR_materials_volume` and `KHR_materials_ior`; these are only declared when used. The swim axis is the custom `_AXIAL` attribute. The root node scales model units to metres (1 unit = 1 mm).
- `--format stl`: binary STL of every part merged, Z up, 1 unit = 1 mm. The body is closed and the fins are thickened shells, but the parts overlap without being unioned. Most slicers handle this; CAD tools may need a mesh repair first.
- `--format obj`: OBJ text on stdout. Add `--mtl path` to also write the materials and their PNG textures next to that path.
- `--detail preview|full` (default `full`) picks the mesh and texture resolution.
- `--form key=value` overrides one form gene. Repeat it for several. Values are checked against the gene ranges from `--list-form`, and `motion.mode` also accepts a name. It combines with `--preset` and the trait overrides.

In code:

```ts
import { build, form_for_preset } from './model/index.ts';
import { exportGLB, exportSTL, exportOBJ } from './model/export/index.ts';
import { colour_for_preset, parameters_for_preset } from './presets.ts';

const seed = 'Thunnus rex';
const model = build({
  seed,
  params: parameters_for_preset(seed, 'tuna'),
  genes: colour_for_preset(seed, 'tuna'),
  form: { ...form_for_preset(seed, 'tuna'), 'section.compression': 0.7 },
}, { detail: 'full' });
await Bun.write('tuna.glb', await exportGLB(model));   // Promise<Uint8Array>
await Bun.write('tuna.stl', exportSTL(model));          // Uint8Array
const { obj, mtl } = exportOBJ(model);                  // strings
```

`build` is a pure function of the seed, line-work parameters, colour genes and form genes. The same inputs give byte-identical buffers, textures and exports. A `FishModel` holds plain typed arrays (`parts[].mesh`), RGBA texture buffers, material definitions, bounds and a `motion` description for the swim. `model/` and `model/export/` import no 3D library and run in Bun, the browser and the editor's worker; the PNG encoder uses `Bun.deflateSync` or `CompressionStream`.

## TypeScript library

```ts
import { generate, main, draw_svg, type Drawing } from './fishdraw.ts';

const drawing: Drawing = main('Biggus fishus');
await Bun.write('fish.svg', draw_svg(drawing));

const custom = generate('Biggus fishus', {
  body_height: 120,
  tail_length: 100,
});
console.log(custom.params, custom.polylines);
```

`parameters_for_seed(seed)` returns reproducible starting parameters. `generate(seed, overrides)` produces a captioned, framed drawing with optional parameter overrides. The same seed and parameters produce the same result across repeated calls.

```ts
import { generate_preset, parameters_for_preset } from './presets.ts';
import { fishTraits } from './traits/index.ts';

const moray = generate_preset('Reef specimen', 'moray');
const customGar = generate_preset('River specimen', 'gar', { pattern_type: 9 });
const startingParams = parameters_for_preset('Exploration', 'explorer');
console.log(fishTraits.textures.map(t => ({ id: t.id, key: t.key, label: t.label })));
```

Trait IDs retain their original meanings. New variants are opt-in, so the original regression drawings stay unchanged. Rendering is deterministic within a JavaScript runtime; different engines can choose slightly different collinear points during simplification.

For new renderers or presets, see [Extending fishdraw](docs/extending-fishdraw.md). Applications can pass local trait extensions to `generate(seed, overrides, extensions)` without changing global state. The package exposes `fishdraw/traits` and `fishdraw/presets` alongside the original entry point.

The original lower-level functions remain available as typed ES module exports: `fish`, `generate_params`, `default_params`, `reframe`, `cleanup`, `binomen`, and `str_to_seed`. Renderers include `draw_svg`, `draw_svg_anim`, and `draw_ps`. `reframe` and `cleanup` mutate their input. For reproducible generation, prefer `generate` or `main` over the lower-level functions, which share random state.

`fishdraw.js` has been replaced by `fishdraw.ts`; CommonJS consumers should migrate to the ES module imports above. The CLI entry point is now `cli.ts`.

## Build and verify

```sh
bun run typecheck
bun test
bun run build
bunx --bun playwright install chromium
bun run test:e2e
# All checks together (after installing Chromium):
bun run check
```

`bun run build` creates a standalone static editor in `dist/` with Vite, suitable for static hosting. `bun run start` builds it and serves `dist/` with a small Bun server that caches hashed assets and falls back to the page for shared links. Fish generation and colour planning run in a Web Worker, so dragging controls never blocks the page, and p5.brush loads only when a painting is first shown. DialKit is explicitly enabled in production because the controls are part of the editor.

Colour tests cover gene ranges and independence, palettes, contour tracing, plan validity and determinism, every pigment pattern, effect isolation and extension, and the inspirations' colour hints. A browser test paints a fish, checks the repaint is identical, changes the palette, and exports PNG. Tests cover original-output regression fixtures, deterministic seeds, parameter variants and range extremes, finite coordinates, exports, and CLI validation. Browser tests cover desktop and mobile DialKit controls and downloads against the production Bun server.

The expanded tests also cover every registered trait, all eight inspiration presets at extreme body sizes, extension isolation, sensory details, fin visibility, preset switching/reset, and equality between customized browser previews and downloads.

The migration also fixes existing bugs exposed by TypeScript: leaked `lip1s` state, noise reused across seeds, incorrect short-stroke cleanup coordinates, missing-caption handling, and stray markup / inconsistent coordinates in animated SVG. The regression fixtures account for the cleanup fix; eight seeded drawings otherwise match the original output.

## gallery

![](samples/000000.svg)
![](samples/000001.svg)
![](samples/000002.svg)
![](samples/000003.svg)
![](samples/000004.svg)
![](samples/000005.svg)
![](samples/000006.svg)
![](samples/000007.svg)
![](samples/000008.svg)
![](samples/000009.svg)
![](samples/000010.svg)
![](samples/000011.svg)
![](samples/000012.svg)
![](samples/000013.svg)
![](samples/000014.svg)
![](samples/000015.svg)
![](samples/000016.svg)
![](samples/000017.svg)
![](samples/000018.svg)
![](samples/000019.svg)
![](samples/000021.svg)
![](samples/000022.svg)
![](samples/000023.svg)
![](samples/000024.svg)
![](samples/000025.svg)
![](samples/000026.svg)
![](samples/000027.svg)
![](samples/000028.svg)
![](samples/000029.svg)
![](samples/000030.svg)
![](samples/000031.svg)
![](samples/000032.svg)
