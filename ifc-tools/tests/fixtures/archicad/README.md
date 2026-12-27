# Archicad fixture

`schependomlaan-extract.ifc` is a reduced extract (about 300 KB, 4184 of 714485 records) of an IFC file written by Archicad.

## Source and licence

- Source: `Design model IFC/IFC Schependomlaan.ifc` in <https://github.com/openBIMstandards/Archive-DataSetSchependomlaan>, commit `e6971d897b60f04ea28b4e3f2acf80d05f269197`
- Source SHA-256: `2c3565ca1904f2aa61adab92024cf3755b2c5b21a498144d3094d7cb58cebec7` (49286967 bytes)
- Licence, from `LICENSE.MD` in that repository: "(C) original owners. This work is licensed under the Creative Commons Attribution 4.0 International License." (<https://creativecommons.org/licenses/by/4.0/>). This file is under that licence, not the licence of the rest of this repository.
- Attribution: Schependomlaan dataset. Design model made in Archicad by ROOT bv for Hendriks Bouw en Ontwikkeling; dataset gathered in the master's thesis project of Stijn van Schaijk (TU Eindhoven), with TNO and RAAMAC.
- The dataset's older `README-old.md` also says: "All data owners have given permission to use the data for scientific and academic purposes."
- Changes made: this is an extract. Records not needed by the chosen elements were removed, and the object lists of relationships and presentation layers were cut down to the objects kept. The folder path in the header's `FILE_NAME` was removed because it held a person's name (the command below keeps it, so remove it again after a rebuild). All other records are unchanged.

## Command

From `ifc-tools/`, with `$SOURCE` the path of the downloaded file:

```sh
uv run python -I scripts/extract_ifc.py "$SOURCE" tests/fixtures/archicad/schependomlaan-extract.ifc \
  '148inggZz0fAp_L7YGDBl6' '0WtDl5Fx1CGO$F0RJCi8b$' '3bi7XzqxrAgvdZxFnRwTdg' '1xjGgwmzP23uthLfXurB67' \
  '3YDoxP1AL2yOJ5bNO5Jiuq' '21dR9W9x91fvuQePLPaWmj' '3n$0aQqvnCVgLMGYDxwc9U' '3THh6wol9DE9p0sKC2_JQR' \
  '1a49H1hof5wg_s62YvIj$u' '03akWG6jD5YvV25Iim327M' '2sMqdqIU5BOBeQp_S3Hjru' '3Oq7ICsmHFn98g7mMSnGid' \
  '3j45ziZgFw_jLZCfiTufdg'
```

## Contents

IFC2X3, `ArchiCAD-64` 18.0.0, Dutch add-on, millimetres.

| Covered | In the extract |
|---|---|
| Walls (`IfcWallStandardCase`, material layer set usage) | 4, one with two layers |
| Opening with window, opening with door | 1 of each |
| Slabs | 2: one extruded with a two-layer set, one faceted B-rep |
| Beam, column | 1 extruded foundation beam, 1 steel column (mapped representation) |
| `IfcBuildingElementProxy` | 2 (one unclassified marker, one letterbox) |
| Part with no `Name` | 1 `IfcBuildingElementPart`, with its aggregating `IfcCovering` |
| Presentation layers | 11, Dutch NL/SfB-style names |
| Classifications | 12 NL/SfB references, each with its own `IfcClassification` record |
| Property sets | `ArchiCADProperties` (13), `AC_Pset_*`, `Pset_*`, quantities, a Dutch custom set |
| Types, styles | `IfcRelDefinesByType`, `IfcStyledItem` |

## Not covered

- **`Element ID` property.** This file has none: its `ArchiCADProperties` sets hold the element ID in a property named `ID`, and `Tag` holds a GUID. No product here needs the Element ID fallback for an empty `Name`.
- **Archicad versions after 18**, IFC4 and IFC4x3, and other language versions of Archicad.
- **Proxies to be reclassified**: neither proxy is a mis-exported wall, slab or similar.
- Curtain walls, roofs, stairs, railings, spaces, zones, grids, assemblies, boolean clippings, curved geometry.
- Composite walls exported as building element parts, and multi-layer external wall build-ups (the source models cavity wall leaves as separate walls).
- Space boundaries and wall connection relationships: the script drops them.

## Tests

`tests/test_archicad_real_346.py` imports the extract with both importers and checks that they give the same elements, types, descriptions, properties, classifications and geometry (#346).

The same test runs on any other Archicad file placed in `tests/fixtures/unlicensed/archicad/` (in `.gitignore`; `$OEBF_IFC_SAMPLES/archicad/` when that is set). Use it for project files, which must never be committed. Symbolic links work. Files over 8 MB run only with `OEBF_SLOW=1`.
