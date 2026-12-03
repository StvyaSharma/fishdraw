/** The skins (`scale_type`): what a scale looks like, how many there are, how
 * they overlap, how pigment sits in the skin, and how it shines. Sizes follow
 * real fishes: at `scale_scale` 1 a fish of perch proportions has about the
 * lateral-line count given. Numbers are the whole description; every skin uses
 * one generator. */
export interface Scale {
  /** Width of a row ÷ √(trunk length × flank height). */
  size: number;
  /** Distance between columns ÷ row width. A row's next scale is two columns on. */
  pitch: number;
  /** Scale width ÷ row width, and how far it reaches behind its centre ÷ pitch. */
  width: number;
  reach: number;
  /** The free edge: how far back it reaches (0..1) at t = |y| / half-width. */
  edge: (t: number) => number;
  /** Plates lying side by side (bevelled all round) rather than tilted tiles of a roof. */
  plate: boolean;
  /** Height of the free edge ÷ row width at `skin.relief` 1. */
  step: number;
  /** Longitudinal keels across one scale. */
  keels: number;
  /** How far scales run onto the head ÷ head length. */
  head: number;
}

/** How pigment and mucus lie in the skin: what is left to see from afar, where
 * relief is too fine for the eye. */
export interface Pigment {
  /** Melanin along each scale's free edge (or muscle block's seam). */
  rim: number;
  /** How much scales (or muscle blocks) differ in tone. */
  tone: number;
  /** Clouding of the skin's own colour and of its shine. */
  mottle: number;
  /** Melanophore freckles on bare skin, densest on the back. */
  freckle: number;
}

/** How the skin shines: on bare skin (head, orbit, naked fishes) and on scales,
 * and what the belly adds. Wetness moves it a little. */
export interface Finish {
  roughness: { skin: number; scale: number; belly: number };
  /** Mucus or enamel film, and its roughness. */
  coat: { skin: number; scale: number; belly: number };
  coatRoughness: number;
  /** Guanine mirrors under the skin (times the palette's own), and how much scale differs from scale. */
  guanine: number;
  sparkle: number;
  ior: number;
}

export interface SkinType {
  key: string;
  scale?: Scale;
  /** Depth of the muscle chevrons showing through naked skin. */
  myosepta?: number;
  pigment: Pigment;
  finish: Finish;
}

const round = (t: number) => Math.sqrt(1 - t * t);
const power = (p: number) => (t: number) => (1 - t ** p) ** (1 / p);
/** A blunt edge cut into a comb. */
const comb = (t: number) => power(3)(t) * (1 - 0.09 * (0.5 + 0.5 * Math.cos(t * Math.PI * 9)));

/** Indexed by `scale_type`. */
export const TEXTURES: readonly SkinType[] = [
  // Carp, tarpon (37–45): big deep tiles whose dark edges make a net.
  { key: 'layered', scale: { size: 0.075, pitch: 0.4, width: 1.5, reach: 1.25, edge: power(1.7), plate: false, step: 0.13, keels: 0, head: 0.04 },
    pigment: { rim: 0.75, tone: 0.16, mottle: 0.05, freckle: 0 },
    finish: { roughness: { skin: 0.42, scale: 0.34, belly: -0.02 }, coat: { skin: 0.35, scale: 0.18, belly: 0.1 }, coatRoughness: 0.36, guanine: 0.9, sparkle: 0.3, ior: 1.42 } },
  // Trout (120–155): a fine grain, each scale's pocket dark, freckled.
  { key: 'fine', scale: { size: 0.024, pitch: 0.48, width: 1.35, reach: 1.15, edge: round, plate: false, step: 0.12, keels: 0, head: 0.02 },
    pigment: { rim: 0.85, tone: 0.6, mottle: 0.12, freckle: 0.25 },
    finish: { roughness: { skin: 0.42, scale: 0.4, belly: -0.06 }, coat: { skin: 0.45, scale: 0.28, belly: 0.1 }, coatRoughness: 0.36, guanine: 0.7, sparkle: 0.8, ior: 1.38 } },
  // Herring, smelt (51–60): thin deciduous mirrors, diamonds with hardly any relief.
  { key: 'crosshatch', scale: { size: 0.062, pitch: 0.36, width: 1.6, reach: 1.35, edge: power(1.15), plate: false, step: 0.035, keels: 0, head: 0 },
    pigment: { rim: 0.4, tone: 0.2, mottle: 0.04, freckle: 0 },
    finish: { roughness: { skin: 0.34, scale: 0.24, belly: -0.04 }, coat: { skin: 0.25, scale: 0.1, belly: 0 }, coatRoughness: 0.3, guanine: 1.5, sparkle: 0.5, ior: 1.42 } },
  // Naked and thin: the muscle blocks show through (snailfish, larval eels).
  { key: 'veined', myosepta: 1, pigment: { rim: 0.35, tone: 0.35, mottle: 0.12, freckle: 0.15 },
    finish: { roughness: { skin: 0.5, scale: 0.46, belly: -0.06 }, coat: { skin: 0.25, scale: 0.25, belly: 0.1 }, coatRoughness: 0.5, guanine: 0.4, sparkle: 0.2, ior: 1.37 } },
  // Naked and slimy (catfish, moray, the bare flank of a tuna): clouded and freckled under the mucus.
  { key: 'smooth', myosepta: 0.4, pigment: { rim: 0.2, tone: 0.12, mottle: 0.28, freckle: 0.35 },
    finish: { roughness: { skin: 0.46, scale: 0.44, belly: -0.06 }, coat: { skin: 0.4, scale: 0.4, belly: -0.1 }, coatRoughness: 0.34, guanine: 0.6, sparkle: 0, ior: 1.37 } },
  // Wrasse (45–60): round, smooth and shingled.
  { key: 'cycloid', scale: { size: 0.048, pitch: 0.5, width: 1.32, reach: 1.15, edge: round, plate: false, step: 0.11, keels: 0, head: 0.35 },
    pigment: { rim: 0.5, tone: 0.16, mottle: 0.05, freckle: 0 },
    finish: { roughness: { skin: 0.4, scale: 0.36, belly: -0.03 }, coat: { skin: 0.35, scale: 0.18, belly: 0.1 }, coatRoughness: 0.4, guanine: 0.8, sparkle: 0.2, ior: 1.4 } },
  // Perch, grouper (60–75): blunt, combed, standing proud, running onto the cheek; rough to the hand.
  { key: 'ctenoid', scale: { size: 0.04, pitch: 0.52, width: 1.2, reach: 1.05, edge: comb, plate: false, step: 0.19, keels: 0, head: 0.75 },
    pigment: { rim: 0.65, tone: 0.25, mottle: 0.06, freckle: 0 },
    finish: { roughness: { skin: 0.5, scale: 0.6, belly: 0 }, coat: { skin: 0.2, scale: 0.03, belly: 0.05 }, coatRoughness: 0.45, guanine: 0.4, sparkle: 0.12, ior: 1.42 } },
  // Gar (54–64): enamelled rhombs edge to edge in oblique rows.
  { key: 'ganoid', scale: { size: 0.066, pitch: 0.52, width: 1, reach: 1, edge: t => 1 - t, plate: true, step: 0.04, keels: 0, head: 0.08 },
    pigment: { rim: 0.7, tone: 0.2, mottle: 0.05, freckle: 0 },
    finish: { roughness: { skin: 0.44, scale: 0.36, belly: 0.04 }, coat: { skin: 0.2, scale: 0.18, belly: -0.05 }, coatRoughness: 0.45, guanine: 0.1, sparkle: 0.1, ior: 1.55 } },
  // Shark: keeled teeth, dry and matte, over the head too; a sandpaper grain.
  { key: 'denticles', scale: { size: 0.026, pitch: 0.55, width: 1, reach: 1.3, edge: t => (1 - t) ** 0.8, plate: false, step: 0.3, keels: 3, head: 1.2 },
    pigment: { rim: 0.6, tone: 0.6, mottle: 0.15, freckle: 0 },
    finish: { roughness: { skin: 0.7, scale: 0.8, belly: -0.04 }, coat: { skin: 0, scale: 0, belly: 0 }, coatRoughness: 0.6, guanine: 0, sparkle: 0, ior: 1.4 } },
  // Sturgeon: leathery skin with scattered bony grains, between the rows of scutes.
  { key: 'scutes', scale: { size: 0.02, pitch: 0.8, width: 0.6, reach: 0.4, edge: power(1.3), plate: true, step: 0.16, keels: 0, head: 0.2 },
    pigment: { rim: 0, tone: 0.45, mottle: 0.25, freckle: 0.3 },
    finish: { roughness: { skin: 0.58, scale: 0.62, belly: -0.1 }, coat: { skin: 0.12, scale: 0.05, belly: 0.1 }, coatRoughness: 0.45, guanine: 0.05, sparkle: 0, ior: 1.4 } },
];

export const skinType = (scaleType: number): SkinType => TEXTURES[Math.round(scaleType)] ?? TEXTURES[4];
