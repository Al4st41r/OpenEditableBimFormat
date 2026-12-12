# CI/SfB codes

**Checked:** 2026-12-12 (#168)

The `sfb` tag on a material, layer or region holds a CI/SfB Table 1 (Elements) code in brackets, for example `(21)`. A whole group takes a dash, for example `(5-)`. The detail review's SfB overlay colours by the first digit.

## Source

The codes were checked against CI/SfB Table 1, 1976 edition, as transcribed on Wikipedia's [CI/SfB](https://en.wikipedia.org/wiki/CI/SfB) page (revision of 28 May 2026). The table is in `viewer/src/detail-review/sfbTable.js` (`SFB_TABLE_1`, `sfbTitle`). A test, `sfbTable.test.js`, fails if an NMB material carries a code with no Table 1 title.

The source is a secondary transcription, not the printed RIBA *Construction indexing manual*. The group titles and the codes used here agree with it. A check against the printed manual would confirm the titles; it would not change which element each material belongs to.

## What changed

The first pass (#119) tagged the 59 NMB materials by judgement from their names. This check changed 17 of them:

- Codes that are not Table 1 codes: `(5)` and `(6)` were used as group codes. `(5)` becomes a specific code or the group code `(5-)`. `(6)` (services, mainly electrical) was used for a duct, which is `(57)` ventilation.
- The ground-bearing slab and its layers were `(16)` foundations. They are `(13)` floor beds.
- Balcony parts were all `(29)`, which is "parts of elements (21) to (28)", not balconies. The frame is `(28)`, the deck `(23)`; the connection and its thermal break stay `(29)`.
- Some materials were coded by name, not by use. EPDM is used only at windows and doors, so it is `(31)`, not `(47)` roof finishes. Fire board only encases columns, so it is `(48)` other finishes to structure.

The overlay group labels now use the Table 1 group titles. The old labels "(5-) Services, pipework" and "(6-) Services, ductwork" were wrong: (6-) is mainly electrical services.

## Material-level codes

A code on a material is a default. CLT is used in walls, floors and roofs, so the material keeps `(28)` building frames, other primary elements. A layer or region can override it with `tags.sfb`, for example `(21)` on an external wall build-up.

## All 59 NMB materials

| Material | Name | Before | After (Table 1 title) | Reason |
|---|---|---|---|---|
| `mat-nmb-clt` | CLT panel (wall, floor and roof) | (28) | (28) Building frames, other primary elements | Agrees with Table 1. |
| `mat-nmb-glulam` | Glulam column / beam | (28) | (28) Building frames, other primary elements | Agrees with Table 1. |
| `mat-nmb-wall-lining-board` | Wall lining board (fire board) | (42) | (42) Wall finishes, internal | Agrees with Table 1. |
| `mat-nmb-skim` | Skim and paint | (42) | (42) Wall finishes, internal | Agrees with Table 1. |
| `mat-nmb-wall-lining-system` | Wall lining system (318) with insulation between studs (317) | (42) | (42) Wall finishes, internal | Agrees with Table 1. |
| `mat-nmb-lsf` | Light steel framing system (321) with insulation (322) | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-rainscreen-insulation` | Rainscreen insulation | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-breather-membrane` | Breather membrane | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-vapour-barrier` | Vapour barrier (AVCL) | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-sheathing-board` | Sheathing board | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-fixing-system` | Cladding fixing system / ventilated cavity | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-cladding` | Cladding | (41) | (41) Wall finishes, external | Agrees with Table 1. |
| `mat-nmb-floor-finish` | Internal floor finish allowance | (43) | (43) Floor finishes | Agrees with Table 1. |
| `mat-nmb-screedboard` | Screedboard | (43) | (43) Floor finishes | Agrees with Table 1. |
| `mat-nmb-ufh-insulation` | Rigid insulation with underfloor heating | (43) | (43) Floor finishes | Agrees with Table 1. |
| `mat-nmb-acoustic-matting` | Acoustic matting | (43) | (43) Floor finishes | Agrees with Table 1. |
| `mat-nmb-screed` | Screed (bonded) | (43) | (43) Floor finishes | Agrees with Table 1. |
| `mat-nmb-concrete` | Reinforced concrete (in-situ) | (16) | (13) Floor beds | Used for the ground-bearing slab (`slab-gf-rc`), a floor bed, not a foundation. |
| `mat-nmb-ground-insulation` | Rigid closed cell insulation | (16) | (13) Floor beds | Insulation under the ground-bearing slab; part of the floor bed. |
| `mat-nmb-roof-buildup` | BROOF (t4) roof build up | (47) | (47) Roof finishes | Agrees with Table 1. |
| `mat-nmb-steel-bracket` | Steel bracket | (21) | (29) Parts of elements (21) to (28) | Brackets join the frame to the slab: parts of primary elements, not external walls. |
| `mat-nmb-gap-sealer` | Fire resistant gap sealer | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-cavity-closer` | Cavity closer | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-firestop-wrap` | Intumescent firestop wrap | (5) | (59) Parts of elements (51) to (58) | (5) is not a code. Wraps go round service penetrations: parts of the services elements. |
| `mat-nmb-firestop-collar` | Intumescent firestop collar | (5) | (59) Parts of elements (51) to (58) | (5) is not a code. Collars go round service pipes: parts of the services elements. |
| `mat-nmb-fire-rated-duct` | Fire rated duct | (6) | (57) Air conditioning, ventilation | (6) is services, mainly electrical. A duct is ventilation. |
| `mat-nmb-shaft-lining-system` | Shaft lining system | (22) | (22) Internal walls, partitions | Agrees with Table 1. |
| `mat-nmb-shaft-lining-board` | Shaft lining board | (22) | (22) Internal walls, partitions | Agrees with Table 1. |
| `mat-nmb-full-fill-insulation` | Full fill insulation | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-balcony-connection` | Balcony connection | (29) | (29) Parts of elements (21) to (28) | Agrees with Table 1. |
| `mat-nmb-closed-cell-insulation` | Closed cell perimeter insulation | (16) | (13) Floor beds | Perimeter insulation at the slab edge; part of the floor bed. |
| `mat-nmb-linear-firestop` | Linear firestop | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-cavity-barrier-horizontal` | Horizontal cavity barrier | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-cavity-barrier-vertical` | Vertical cavity barrier | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-cavity-barrier-window` | Cavity barrier to windows | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-ablative-batt` | Ablative coated batt | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-fire-board` | Fire board | (21) | (48) Other finishes to structure | Used only to encase columns: a finish to the structure. |
| `mat-nmb-roof-structure` | Lightweight timber roof structure | (27) | (27) Roofs | Agrees with Table 1. |
| `mat-nmb-roof-sheeting` | Non-combustible roof sheeting | (27) | (27) Roofs | Agrees with Table 1. |
| `mat-nmb-waterproofing` | Robust waterproofing layer | (43) | (43) Floor finishes | Agrees with Table 1. |
| `mat-nmb-tanking-membrane` | Self adhesive waterproofing membrane | (43) | (43) Floor finishes | Agrees with Table 1. |
| `mat-nmb-bathroom-finish` | Bathroom wall finish (tiles) | (42) | (42) Wall finishes, internal | Agrees with Table 1. |
| `mat-nmb-service-void` | Servicing void | (5) | (5-) Services, mainly piped and ducted | (5) is not a code. A void serves several services, so it takes the group code. |
| `mat-nmb-dpc` | DPC membrane | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-dpm` | DPM waterproofing membrane | (16) | (13) Floor beds | Membrane under the ground-bearing slab; part of the floor bed. |
| `mat-nmb-acoustic-strip` | Acoustic flanking strip | (23) | (23) Floors, galleries | Agrees with Table 1. |
| `mat-nmb-upstand-masonry` | Masonry upstand | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-cavity-tray` | Non-combustible cavity tray | (21) | (21) Walls, external walls | Agrees with Table 1. |
| `mat-nmb-epdm` | EPDM seal | (47) | (31) Secondary elements to external walls; external doors, windows | Used only at windows and balcony doors, not on the roof. |
| `mat-nmb-window-frame` | Window frame and glazing | (31) | (31) Secondary elements to external walls; external doors, windows | Agrees with Table 1. |
| `mat-nmb-roof-green` | Green roof substrate and vegetation | (47) | (47) Roof finishes | Agrees with Table 1. |
| `mat-nmb-roof-gravel` | Gravel upstand guard | (47) | (47) Roof finishes | Agrees with Table 1. |
| `mat-nmb-coping` | Parapet coping | (27) | (27) Roofs | Agrees with Table 1. |
| `mat-nmb-balcony-frame` | Non-combustible balcony support frame | (29) | (28) Building frames, other primary elements | (29) is parts of elements. A support frame is a primary element. |
| `mat-nmb-thermal-break` | Balcony thermal break | (21) | (29) Parts of elements (21) to (28) | Part of the balcony connection, so the same code as the connection. |
| `mat-nmb-pipe` | Pipe or non-fire rated duct | (5) | (52) Waste disposal, drainage | (5) is not a code. The pipes in the details are rainwater and soil and vent pipes: drainage. |
| `mat-nmb-end-grain-sealer` | End grain sealer | (28) | (48) Other finishes to structure | A sealer applied to timber ends: a finish to the structure. |
| `mat-nmb-balcony-deck` | Non-combustible balcony deck | (29) | (23) Floors, galleries | (29) is parts of elements. A balcony deck is a floor (floors, galleries). |
| `mat-nmb-sub-base` | Sub-base and blinding | (11) | (13) Floor beds | Sub-base and blinding under the slab are floor-bed work; (11) Ground is the ground itself. |
