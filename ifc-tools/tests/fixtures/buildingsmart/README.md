# buildingSMART Simple-Scene test files

Nine IFC files used to test `oebf ifc-import` and its import report (#298).

## Source and licence

- Source: https://github.com/buildingSMART/Certification-datasets
- Commit: `5030f652e85d3e679b392fcb38bfa3328d6d9f79`
- Attribution: (C) buildingSMART International Ltd
- Licence: CC BY 4.0, https://creativecommons.org/licenses/by/4.0/
- The files are unmodified copies of the originals. Only the file names differ.

| Original path | Local name |
|---|---|
| `IFC 2.3.0.1 (IFC 2x3 TC1)/Simple-Scene/Building-Architecture.ifc` | `ifc2x3-Building-Architecture.ifc` |
| `IFC 2.3.0.1 (IFC 2x3 TC1)/Simple-Scene/Building-Structural.ifc` | `ifc2x3-Building-Structural.ifc` |
| `IFC 2.3.0.1 (IFC 2x3 TC1)/Simple-Scene/Building-Hvac.ifc` | `ifc2x3-Building-Hvac.ifc` |
| `IFC 4.0.2.1 (IFC 4 ADD2 TC1)/Simple-Scene/Building-Architecture.ifc` | `ifc4-Building-Architecture.ifc` |
| `IFC 4.0.2.1 (IFC 4 ADD2 TC1)/Simple-Scene/Building-Structural.ifc` | `ifc4-Building-Structural.ifc` |
| `IFC 4.0.2.1 (IFC 4 ADD2 TC1)/Simple-Scene/Building-Hvac.ifc` | `ifc4-Building-Hvac.ifc` |
| `IFC 4.3.2.0 (IFC 4.3 ADD2)/Simple-Scene/Building-Architecture.ifc` | `ifc4x3-Building-Architecture.ifc` |
| `IFC 4.3.2.0 (IFC 4.3 ADD2)/Simple-Scene/Building-Structural.ifc` | `ifc4x3-Building-Structural.ifc` |
| `IFC 4.3.2.0 (IFC 4.3 ADD2)/Simple-Scene/Building-Hvac.ifc` | `ifc4x3-Building-Hvac.ifc` |

The tests are in `ifc-tools/tests/test_ifc_import_report_298.py`.

## buildingSMART import-certification criteria addressed

From the buildingSMART IFC import certification minimal test set:

- "Object type, occurrence and their properties ... Check that each object retains its original unique identifier (GUID) from the IFC source file." Met for the GUID: every imported entity carries `provenance.global_id` and `provenance.ifc_class`. The tests check this for every imported product.
- "Spatial breakdown": "Confirm the correct hierarchy for spatial containers (for example, in the Simple-Scene example data: Project > Site > Building > Storey)." Met in full (#326): every IfcSite, IfcBuilding, IfcFacility and IfcFacilityPart is kept as a node of the `model.json` hierarchy with its name, IFC class and GlobalId, nested as in the file (here Project > Site "environment - site" > Site "house - site" > Building "Single-family house" > Storey "00 groundfloor"; the IFC2X3 files have no house site). The storey survives with its name and elevation as a storey group and holds the elements it contains. Products these files place directly in a site (the roof, the geo-reference proxies) go in that site's container group, not the default storey `storey-imported`. Both exporters write the nodes back with their names and GlobalIds. Tests: `test_ifc_storeys_299.py` and `test_ifc_spatial_326.py`.
- "Spaces: Ensure spatial elements like IfcSpace are imported and correctly placed in the model structure." Met for IfcSpace (#302): each becomes a Space on the storey that aggregates it, with its name, number and a seed point inside its footprint; its boundary is derived from the walls, not stored. IfcSpatialZone is still reported as skipped (#300).
- "Colours": Met from the surface styles. The files carry them on the products' body items, not on the materials. A material takes the colour of its own IfcMaterialDefinitionRepresentation if it has one, else the colour most of the products that use it are drawn in (a product with no material of its own uses its type's; a body coloured through a mapped item, a clipping's first operand or its type's representation map counts). A transparent style gives the material an `opacity`. A conflict is listed in the import report (`material_colours`, and a warning line); a material with no colour stays `#888888`. Each file gets at least five distinct colours. Rule: `ifc-tools/src/oebf/ifc_colours.py`; tests: `test_ifc_import_colours.py`.
- "Models import" and "General visual geometry check": Partial. Products are now imported rather than dropped, but many become a box of their plan bounding box. Stairs, ramps, railings and furniture become free-standing Objects (#316): a box Symbol of their size, placed and turned as the product is.

## What each class became on import

Generated from the import report (`oebf ifc-import FILE -o OUT --json`). "Folded" means the product has no body of its own and is held by what was imported (or by the bundle's spatial structure): here only the storey, which becomes a storey group (#299). "Spatial node" means a site or building kept as a node of the `model.json` hierarchy (#326). "Group" for IfcRoof means an assembly kept as a group of its parts (#324). IFC groups and systems such as IfcZone are not products; they are counted apart (#325).

### ifc2x3-Building-Architecture.ifc

19 products: 17 imported, 1 folded, 1 skipped; 1 group (not products) imported.

| IFC class | Found | Result |
|---|---|---|
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 5 | 4 element, 1 skipped (it has no body shape) |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcFurnishingElement | 1 | 1 object |
| IfcRoof | 1 | 1 group |
| IfcSite | 1 | 1 spatial node |
| IfcSlab | 3 | 3 element |
| IfcSpace | 2 | 2 space |
| IfcWall | 4 | 4 element |

### ifc2x3-Building-Hvac.ifc

9 products: 7 imported, 1 folded, 1 skipped; 1 group (not products) imported.

| IFC class | Found | Result |
|---|---|---|
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 3 | 2 element, 1 skipped (it has no body shape) |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcFlowSegment | 1 | 1 element |
| IfcFlowTerminal | 2 | 2 element |
| IfcSite | 1 | 1 spatial node |

### ifc2x3-Building-Structural.ifc

20 products: 19 imported, 1 folded, 0 skipped.

| IFC class | Found | Result |
|---|---|---|
| IfcBeam | 6 | 6 element |
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 5 | 5 element |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcFooting | 1 | 1 element |
| IfcRoof | 1 | 1 group |
| IfcSite | 1 | 1 spatial node |
| IfcWall | 4 | 4 element |

### ifc4-Building-Architecture.ifc

20 products: 17 imported, 1 folded, 2 skipped; 1 group (not products) imported.

| IFC class | Found | Result |
|---|---|---|
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 3 | 3 element |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcChimney | 1 | 1 skipped (it has no body shape) |
| IfcFurniture | 1 | 1 object |
| IfcRoof | 1 | 1 group |
| IfcSite | 2 | 2 spatial node |
| IfcSlab | 3 | 3 element |
| IfcSpace | 2 | 2 space |
| IfcSpatialZone | 1 | 1 skipped (OEBF has no zone entity yet (#300); spaces are imported (#302)) |
| IfcWall | 4 | 4 element |

### ifc4-Building-Hvac.ifc

10 products: 8 imported, 1 folded, 1 skipped; 1 group (not products) imported.

| IFC class | Found | Result |
|---|---|---|
| IfcAirTerminal | 2 | 2 element |
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 2 | 2 element |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcChimney | 1 | 1 skipped (it has no body shape) |
| IfcDuctSegment | 1 | 1 element |
| IfcSite | 2 | 2 spatial node |

### ifc4-Building-Structural.ifc

21 products: 20 imported, 1 folded, 0 skipped.

| IFC class | Found | Result |
|---|---|---|
| IfcBeam | 6 | 6 element |
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 2 | 2 element |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcChimney | 1 | 1 element |
| IfcDiscreteAccessory | 2 | 2 element |
| IfcFooting | 1 | 1 element |
| IfcRoof | 1 | 1 group |
| IfcSite | 2 | 2 spatial node |
| IfcWall | 4 | 4 element |

### ifc4x3-Building-Architecture.ifc

20 products: 17 imported, 1 folded, 2 skipped; 1 group (not products) imported.

| IFC class | Found | Result |
|---|---|---|
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 2 | 2 element |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcChimney | 1 | 1 skipped (it has no body shape) |
| IfcEarthworksFill | 1 | 1 element |
| IfcFurniture | 1 | 1 object |
| IfcRoof | 1 | 1 group |
| IfcSite | 2 | 2 spatial node |
| IfcSlab | 3 | 3 element |
| IfcSpace | 2 | 2 space |
| IfcSpatialZone | 1 | 1 skipped (OEBF has no zone entity yet (#300); spaces are imported (#302)) |
| IfcWall | 4 | 4 element |

### ifc4x3-Building-Hvac.ifc

10 products: 8 imported, 1 folded, 1 skipped; 1 group (not products) imported.

| IFC class | Found | Result |
|---|---|---|
| IfcAirTerminal | 2 | 2 element |
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 2 | 2 element |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcChimney | 1 | 1 skipped (it has no body shape) |
| IfcDuctSegment | 1 | 1 element |
| IfcSite | 2 | 2 spatial node |

### ifc4x3-Building-Structural.ifc

21 products: 20 imported, 1 folded, 0 skipped.

| IFC class | Found | Result |
|---|---|---|
| IfcBeam | 6 | 6 element |
| IfcBuilding | 1 | 1 spatial node |
| IfcBuildingElementProxy | 2 | 2 element |
| IfcBuildingStorey | 1 | 1 folded: a storey group of its own (#299) |
| IfcChimney | 1 | 1 element |
| IfcDiscreteAccessory | 2 | 2 element |
| IfcFooting | 1 | 1 element |
| IfcRoof | 1 | 1 group |
| IfcSite | 2 | 2 spatial node |
| IfcWall | 4 | 4 element |

## Shared outcome fixture

`outcomes.json` holds what the Python importer's import report gives per IFC class for each of the nine files (found, imported per OEBF kind, folded, skipped and reasons). It is the shared fixture both importers are checked against (#317): `tests/test_import_outcomes.py` for the Python importer and `viewer/src/ifc/importOutcomes.test.js` for the browser importer. `colours.json` is the same kind of fixture for the material colours: for each file, the `colour_hex` (and `opacity`), source, vote count and losing colours of every material that got one (`tests/test_ifc_import_colours.py` and `viewer/src/ifc/importColours.test.js`). `fixtures/ifc/colours.json`, written by hand, does the same for the two synthetic colour files. The same script writes both generated files. After a change that moves an outcome, regenerate it with `cd ifc-tools && uv run python scripts/build_import_outcomes.py` (`--check` reports a difference without writing).

`slabs.json` holds the slabs, and the slabs and roofs kept as mesh objects, of the three architecture files (#330): outline, thickness, top elevation and material, checked against the IFC's world geometry. Its values are taken from a Python import and it has no build script; `tests/test_ifc_slab_bodies_330.py` and `viewer/src/ifc/ifcSlabBodies330.test.js` check both importers against it.

## Local-only test files

The tests also use four files from https://github.com/youshengCode/IfcSampleFiles at commit `7e6927982d7e57b29409bb631ef93d6770ef0665`. That repository has no licence, so the files must not be committed. The folder `ifc-tools/tests/fixtures/unlicensed/` is in `.gitignore`. Tests that need these files are skipped when they are absent. Set `OEBF_IFC_SAMPLES` to use another folder.

```sh
mkdir -p ifc-tools/tests/fixtures/unlicensed && cd ifc-tools/tests/fixtures/unlicensed
base=https://raw.githubusercontent.com/youshengCode/IfcSampleFiles/7e6927982d7e57b29409bb631ef93d6770ef0665
for f in Ifc2x3_Duplex_Architecture.ifc Ifc4_SampleHouse.ifc Ifc4_Revit_ARC.ifc Ifc4_Revit_STR.ifc; do
  curl -LO "$base/$f"
done
```

If a file is not at the repository root at that commit, find its path in the repository and adjust the URL.

`Ifc4_Revit_ARC.ifc` (13 MB) and `Ifc4_Revit_STR.ifc` (11 MB) need about 1 GB of memory and one to two minutes each. Their tests run only with `OEBF_SLOW=1`.

## Import certification gap analysis

All ten Simple-Scene models in the three schema versions (these nine files and 21 more, not committed) were measured against the full criteria list in `docs/research/2026-12-14-ifc-import-certification-gaps.md`, with issues #319 to #331. The space entity is #302 (#331); spaces are now imported, and only IfcSpatialZone is skipped (#300).
