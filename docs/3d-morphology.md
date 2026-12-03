# 3D morphology of the eight inspirations

Written 2026-12. This document records the **form genes** (`model/genes.ts`, plan §4) each
inspiration in `presets.ts` sets for the 3D model, and why. The 2D research in
[fish-morphology.md](fish-morphology.md) covers the side view. A side view can't show
cross-section, head width, eye orientation, fin splay or swimming style, so those come from here.

**Honesty note.** None of these numbers were measured from specimens for this project. They are
**estimates** in the units of fishdraw's genes, read from species accounts, standard ichthyology
references and photographs, then checked by building the models. Where the literature gives a
quantity, for example the swimming mode, the value follows it. Where it only describes a shape
("compressed", "depressed head", "duck-bill snout"), the number is a judgement. Treat the presets
as *inspired by* the species, as the 2D presets are.

## What each gene means physically

| gene | physical meaning | how it was judged |
|---|---|---|
| `section.compression` | max half-width ÷ max half-height of the trunk section (1 = round, < 1 laterally compressed, > 1 depressed) | descriptions ("strongly compressed", "nearly cylindrical") and dorsal/ventral photographs; one value per fish, although real fish change along the body (see Weaknesses) |
| `section.widthPeak` | where along the snout → peduncle axis the body is widest | dorsal views; usually around the pectoral girdle or first dorsal |
| `section.shoulder` | height of the widest point in the section (0 top, 1 bottom) | flat-bellied bottom fishes are widest low |
| `section.dorsalRidge` / `ventralKeel` | sharpness of back / belly | sharp in deep-bodied compressed reef fishes; scute rows make a sturgeon's back ridged |
| `section.bellyFlat` | flattened ventral surface | benthic fishes (catfish, sturgeon) |
| `section.peduncleKeel` | lateral keels on the caudal peduncle | scombrids have a strong median keel and two small keels on each side |
| `head.width` | head width relative to body width at the gill line | depressed heads (ictalurids) > 1 |
| `head.snoutWidth` / `snoutFlatten` | snout tip width ÷ height; dorsoventral flattening | pike and gar have broad, flattened snouts; butterflyfish a short pointed one |
| `head.operculum` | gill-cover bulge and groove | morays have no free opercular flap, only a small round gill opening |
| `eye.elevation` | 0 lateral → 1 dorsal-facing | bottom fishes and ambush predators look up and forward |
| `eye.bulge` | protrusion | tunas' eyes sit flush (fatty eyelid, streamlining); lionfish eyes bulge |
| `pupil.size` / `stretch` / `point` / `lid` / `iris` | pupil ÷ iris; tall ↔ wide; forward gap ahead of the lens; lid pressing the top flat or crescent; iris ÷ eye | pike and gar have a forward aphakic gap, morays a tall oval, sturgeon a small wide pupil; tuna, lionfish and channel catfish near round |
| `fins.pectoralSplay` / `pelvicSplay` | abduction from the flank | tunas fold fins into grooves; lionfish spread pectoral fans; catfish lock pectoral spines out |
| `motion.mode` | Breder (1926) / Lindsey (1978) swimming mode | taken from the literature where given |

## Values per inspiration

| gene | tuna | butterflyfish | moray | pike | sturgeon | lionfish | catfish | gar |
|---|---|---|---|---|---|---|---|---|
| section.compression | 0.78 | 0.28 | 0.80 | 0.70 | 0.85 | 0.50 | 0.90 | 0.85 |
| section.widthPeak | 0.40 | 0.30 | 0.22 | 0.30 | 0.28 | 0.30 | 0.18 | 0.40 |
| section.shoulder | 0.47 | 0.45 | 0.50 | 0.50 | 0.56 | 0.42 | 0.55 | 0.50 |
| section.dorsalRidge | 0.05 | 0.55 | 0.20 | 0.10 | 0.50 | 0.35 | 0.05 | 0.10 |
| section.ventralKeel | 0.05 | 0.45 | 0.15 | 0.05 | 0 | 0.20 | 0 | 0.05 |
| section.bellyFlat | 0.05 | 0 | 0 | 0.15 | 0.75 | 0.05 | 0.60 | 0.20 |
| section.peduncleKeel | 0.90 | 0 | 0 | 0.05 | 0.20 | 0 | 0 | 0 |
| head.width | 0.95 | 0.90 | 1.00 | 0.95 | 1.05 | 1.10 | 1.35 | 0.90 |
| head.snoutWidth | 0.60 | 0.35 | 0.55 | 1.10 | 0.80 | 0.55 | 1.30 | 1.00 |
| head.snoutFlatten | 0.05 | 0 | 0.10 | 0.75 | 0.60 | 0.10 | 0.75 | 0.60 |
| head.operculum | 0.20 | 0.40 | 0.05 | 0.55 | 0.45 | 0.60 | 0.40 | 0.50 |
| eye.bulge | 0.10 | 0.35 | 0.30 | 0.35 | 0.15 | 0.55 | 0.20 | 0.25 |
| eye.elevation | 0 | 0 | 0.15 | 0.25 | 0.35 | 0.15 | 0.45 | 0.20 |
| pupil.size | 0.5 | 0.52 | 0.42 | 0.4 | 0.36 | 0.5 | 0.45 | 0.4 |
| pupil.stretch | 0.05 | 0.1 | -0.3 | 0.15 | 0.45 | 0.1 | -0.05 | 0.2 |
| pupil.point | 0.1 | 0.35 | 0.15 | 0.75 | 0 | 0.15 | 0 | 0.5 |
| pupil.lid | 0 | 0 | 0 | 0 | 0.25 | 0.1 | 0.15 | 0 |
| pupil.iris | 0.95 | 0.95 | 0.9 | 0.94 | 0.86 | 0.95 | 0.88 | 0.93 |
| fins.pectoralSplay ° | 20 | 35 | 0 (absent) | 30 | 55 | 50 | 45 | 30 |
| fins.pelvicSplay ° | 15 | 25 | 0 (absent) | 25 | 40 | 30 | 35 | 25 |
| fins.fold | 0.10 | 0.35 | 0.25 | 0.20 | 0.15 | 0.50 | 0.20 | 0.15 |
| fins.curl | 0.05 | 0.10 | 0.10 | 0.10 | 0.15 | 0.20 | 0.15 | 0.05 |
| fins.thickness | 1.30 | 0.80 | 1.40 | 1.00 | 1.30 | 0.70 | 1.20 | 1.10 |
| skin.relief | 0.15 | 0.50 | 0.05 | 0.30 | 0.60 | 0.40 | 0.05 | 0.70 |
| skin.wetness | 0.60 | 0.50 | 0.90 | 0.75 | 0.50 | 0.45 | 0.85 | 0.35 |
| skin.asymmetry | 0.10 | 0.05 | 0.30 | 0.35 | 0.20 | 0.10 | 0.30 | 0.25 |
| motion.mode | thunniform | labriform | anguilliform | subcarangiform | subcarangiform | labriform | subcarangiform | subcarangiform |
| motion.speed | 1.4 | 1.0 | 0.7 | 0.9 | 0.6 | 0.6 | 0.8 | 0.5 |
| motion.amplitude | 0.8 | 0.6 | 1.2 | 1.2 | 0.9 | 0.5 | 1.0 | 0.7 |

Each overlay replaces the seeded value for those genes (`form_for_preset`), so every seed of an
inspiration shares this form. The line-work parameters still vary per seed.

## Notes and sources per inspiration

**Bluefin tuna (*Thunnus thynnus*).** Fusiform, with a rounded-oval section that is only slightly
narrower than deep, thickest around the first dorsal. The caudal peduncle is very slender, with a
strong median lateral keel flanked by two small keels. Pectoral, pelvic and first dorsal fins fold
into grooves and depressions, and the eyes sit flush. Thunniform swimming confines the undulation
to the peduncle and the stiff lunate tail. Sources: Florida Museum species profile (bluefin tuna);
Collette & Nauen (1983), *FAO Species Catalogue* vol. 2, Scombrids; Magnuson (1978), "Locomotion by
scombrid fishes", in *Fish Physiology* VII; Graham & Dickson (2004), *J. Exp. Biol.* 207:4015–4024;
Lindsey (1978).

**Foureye butterflyfish (*Chaetodon capistratus*).** A deep, extremely compressed disc with a
short, pointed snout. Butterflyfishes cruise with their pectoral fins (labriform) and keep the body
nearly rigid. Their reef habitat favours manoeuvring over speed, the "maneuverer" body type of
Webb (1984). Sources: Smithsonian STRI *Shorefishes of the Greater Caribbean* (species 3842);
Webb (1984), *Am. Zool.* 24:107–120; Sfakiotakis, Lane & Davies (1999), *IEEE J. Oceanic Eng.*
24:237–252.

**Reticulated moray (Muraenidae).** An elongate trunk, near-round in front and compressed toward
the tail. There are no pectoral or pelvic fins, and the gill opening is a small round hole
without a free opercular flap. The skin is thick, scaleless and mucous, and the eyes sit high
over the long jaw. The moray is the textbook anguilliform swimmer. Sources: Museums Victoria /
OzFishNet *Fishes of Australia*, family Muraenidae; Breder (1926), *Zoologica* 4:159–297;
Lindsey (1978).

**Northern pike (*Esox lucius*).** Elongate and subcylindrical, slightly compressed, with a
broad, dorsoventrally flattened "duck-bill" snout. The eyes are set high and look forward, which
suits striking at prey. Pike are classed as subcarangiform cruisers and specialise in fast-start
acceleration from rest. Sources: Washington Dept. of Fish & Wildlife species page; Webb (1984);
Webb & Skadsen (1980), *Can. J. Zool.* 58:1462–1469; Domenici & Blake (1997), *J. Exp. Biol.*
200:1165–1178.

**Atlantic sturgeon (*Acipenser oxyrinchus*).** The body is subcylindrical, and five scute rows
(one dorsal, two lateral, two ventrolateral) make the section bluntly pentagonal: ridged above,
widest low, flat below. The long snout is conical and depressed, and the eyes look up and out.
The broad pectorals are held out from the flank. Wilga & Lauder (1999) found sturgeon pectorals
are *not* lift-producing hydrofoils in steady swimming, so read the splay as posture only.
Sources: Smithsonian STRI (species 2760); Wilga & Lauder (1999), *J. Exp. Biol.* 202:2413–2432;
Lindsey (1978).

**Red lionfish (*Pterois volitans*).** A moderately compressed body under a large, spiny, bony
head with bulging eyes. When hunting, the fan-like pectorals spread wide to corner prey. Lionfish
hover and stalk using pectoral and soft median fin strokes, not body waves. Labriform is the
nearest of the five modes the viewer offers. Sources: Australian Museum; Florida Museum species
profile (red lionfish); Albins & Lyons (2012), *Mar. Ecol. Prog. Ser.* 448:1–5.

**Channel catfish (*Ictalurus punctatus*).** A broad, depressed head and a round fore-body,
compressed toward the tail, with a flattened belly. The small eyes are dorsolateral, and the
pectoral spines can lock in abduction. The skin is smooth, scaleless and mucous. Sources: Florida
Museum species profile; Arizona Game & Fish; Fine et al. (1997), *Copeia* 1997(4):777–790
(pectoral spine locking).

**Florida gar (*Lepisosteus platyrhincus*).** A near-cylindrical body under interlocking ganoid
armour. The snout is long and broad ("platyrhincus" means flat snout), shorter and wider than in
the longnose gar. The eyes are slightly elevated. The scale armour stiffens the body and limits
undulation, and gars spend much of their time ambushing or hovering. Sources: Florida Museum
species profile; Long, Hale, McHenry & Westneat (1996), *J. Exp. Biol.* 199:2139–2151 (skin
stiffness in longnose gar, used here by analogy).

## Weaknesses and approximations

* **One compression value per fish.** Moray and catfish are round in front and compressed
  behind. The gene gives the average, and `widthPeak` only moves the widest point.
* **Swimming modes are categorical.** Real fish lie on a continuum and change gait with speed.
  The lionfish and sturgeon are approximations: lionfish swim mostly with their median and
  pectoral fins, and sturgeon are between subcarangiform and anguilliform. Gar armour is
  represented only as lower speed and amplitude.
* **Fin angles are resting postures** from photographs, not measured abduction ranges. Fin
  angles change constantly in life.
* **Eye elevation, bulge and skin genes are visual judgements.**
* No juvenile or sexual dimorphism is modelled. The values describe adults.

## References

* Albins, M. A. & Lyons, P. J. (2012). Invasive red lionfish *Pterois volitans* blow directed jets of water at prey fish. *Marine Ecology Progress Series* 448: 1–5.
* Breder, C. M. (1926). The locomotion of fishes. *Zoologica* 4: 159–297.
* Collette, B. B. & Nauen, C. E. (1983). *FAO Species Catalogue* Vol. 2. Scombrids of the World. FAO Fisheries Synopsis 125.
* Domenici, P. & Blake, R. W. (1997). The kinematics and performance of fish fast-start swimming. *Journal of Experimental Biology* 200: 1165–1178.
* Fine, M. L. et al. (1997). Pectoral spine locking and sound production in the channel catfish *Ictalurus punctatus*. *Copeia* 1997(4): 777–790.
* Graham, J. B. & Dickson, K. A. (2004). Tuna comparative physiology. *Journal of Experimental Biology* 207: 4015–4024.
* Lindsey, C. C. (1978). Form, function and locomotory habits in fish. In Hoar & Randall (eds.), *Fish Physiology* VII: 1–100. Academic Press.
* Long, J. H., Hale, M. E., McHenry, M. J. & Westneat, M. W. (1996). Functions of fish skin: flexural stiffness and steady swimming of longnose gar. *Journal of Experimental Biology* 199: 2139–2151.
* Magnuson, J. J. (1978). Locomotion by scombrid fishes. In *Fish Physiology* VII: 239–313.
* Sfakiotakis, M., Lane, D. M. & Davies, J. B. C. (1999). Review of fish swimming modes for aquatic locomotion. *IEEE Journal of Oceanic Engineering* 24(2): 237–252.
* Webb, P. W. (1984). Body form, locomotion and foraging in aquatic vertebrates. *American Zoologist* 24: 107–120.
* Webb, P. W. & Skadsen, J. M. (1980). Strike tactics of *Esox*. *Canadian Journal of Zoology* 58: 1462–1469.
* Wilga, C. D. & Lauder, G. V. (1999). Locomotion in sturgeon: function of the pectoral fins. *Journal of Experimental Biology* 202: 2413–2432.
* Species pages: [Florida Museum, bluefin tuna](https://www.floridamuseum.ufl.edu/discover-fish/species-profiles/bluefin-tuna/), [channel catfish](https://www.floridamuseum.ufl.edu/discover-fish/species-profiles/channel-catfish/), [Florida gar](https://www.floridamuseum.ufl.edu/discover-fish/species-profiles/florida-gar/), [red lionfish](https://www.floridamuseum.ufl.edu/discover-fish/species-profiles/red-lionfish/); [Smithsonian STRI foureye butterflyfish](https://biogeodb.stri.si.edu/caribbean/en/thefishes/species/3842), [Atlantic sturgeon](https://biogeodb.stri.si.edu/caribbean/en/thefishes/species/2760); [Fishes of Australia, Muraenidae](https://fishesofaustralia.net.au/Home/family/44); [Australian Museum, common lionfish](https://australian.museum/learn/animals/fishes/common-lionfish-pterois-volitans/); [WDFW, northern pike](https://wdfw.wa.gov/species-habitats/invasive/esox-lucius).

The journal references are cited from the standard literature, not re-read for this document. Check
page numbers before quoting them elsewhere.
