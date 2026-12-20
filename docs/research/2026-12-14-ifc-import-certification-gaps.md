# IFC Import Against the buildingSMART Import Certification Test Set

**Date:** 2026-12-14
**OEBF version:** commit `de82ea2` (after #298 and #299); `ifc-tools` 0.1.0, viewer 0.2.207.
**Test set:** buildingSMART Certification-datasets, commit `5030f65`: `import-certification.md` and the ten Simple-Scene models (Building-Architecture, -Hvac, -Landscaping, -Structural; Infra-Bridge, -Electrical, -Landscaping, -Plumbing, -Rail, -Road) in IFC2X3, IFC4 and IFC4.3, 30 files in all. Licence CC BY 4.0, (C) buildingSMART International Ltd.
**Method:** each file was imported, one at a time, on the Raspberry Pi 5 (4 GB):

- With `oebf ifc-import FILE -o OUT --json` (Python importer, `ifc-tools`).
- With `importIfcText` from `viewer/src/ifc/ifcImporter.js` (browser importer) in Node, into an in-memory adapter, the result written out as a bundle directory.

Each source file was read with IfcOpenShell to count what it holds against each criterion (styles, materials, property and quantity sets, classifications, aggregations, groups, spaces, georeferencing, spatial structure). Each bundle was read back and compared, product by GlobalId. The ten IFC4 files were also imported in turn into one browser bundle. The scripts were kept outside the repository; the nine Building files are in `ifc-tools/tests/fixtures/buildingsmart/` (#298), the other 21 were downloaded to a temporary folder.

**Issues filed:** #319 to #331; one comment on #317.

Statements marked **Inference** are this review's judgement, not measured fact.

---

## 1. Summary

- **Both importers open all 30 files without an error.** Every Python bundle passes `oebf validate`. This is a reading test only: OEBF is not a certified IFC application and this note does not claim that it could be certified.
- **Neither importer would be eligible today.** Certification needs Pass or Partial Pass on every criterion. Of the 15 criteria, 13 are scored here (spaces are deferred to #302; road markings do not apply). The Python importer passes one, partly passes five and fails seven; the browser importer passes one, partly passes three and fails nine.
- **What already works (Python):** 1,037 of the 1,177 elements in the files are imported, each with its GlobalId and IFC class in `provenance` (#287), and every product is accounted for in the import report (#298). The storey survives with its name and elevation (#299). Materials are associated correctly: 1,013 imported entities have their IFC material, and the 24 on the placeholder have none in the source.
- **What is lost in both importers:** colours (every material is `#888888`), georeferencing, quantity sets, classification URIs, IFC attributes other than Name, assemblies, groups and systems, and site and building names.
- **Geometry is approximate throughout.** All Simple-Scene bodies are faceted meshes. Every one of the 1,037 products the Python importer writes carries a warning: 521 became a box of their plan bounding box, 516 an extrusion of their base outline. None is reproduced exactly.
- **The browser importer is much further behind:** 187 entities against 1,037, and six of the ten models import nothing in any schema. This is already #317; the measurements are added there.
- **Two bugs were found:** the browser importer writes 88 slabs with 0.2 m thickness, no material and no elevation, without a warning (#330); and the import report cites #300 for spaces where it means #302 (#331).

---

## 2. What Each Import Kept

### 2.1 Per File

Elements in file: IfcProduct instances that are not spatial elements, openings, ports, annotations, grids or alignments, so aggregates such as IfcRoof and IfcElementAssembly are counted. Python imported, folded and skipped are from the import report, which also counts spatial elements and annotations. Box and base outline: the Python warnings for bodies read as their plan bounding box or as an extrusion of the outline of their base. Browser warnings are all of the same two kinds.

| File | Schema | Elements in file | Python imported / folded / skipped | Python box / base outline | Browser elements / slabs | Browser warnings |
|---|---|---|---|---|---|---|
| Building-Architecture | IFC2X3 | 14 | 12 / 4 / 3 | 6 / 6 | 4 / 4 | 4 |
| Building-Hvac | IFC2X3 | 6 | 5 / 3 / 1 | 4 / 1 | 0 / 0 | 0 |
| Building-Landscaping | IFC2X3 | 6 | 6 / 1 / 0 | 5 / 1 | 0 / 0 | 0 |
| Building-Structural | IFC2X3 | 17 | 16 / 4 / 0 | 9 / 7 | 10 / 1 | 10 |
| Infra-Bridge | IFC2X3 | 68 | 48 / 22 / 2 | 13 / 35 | 19 / 3 | 19 |
| Infra-Electrical | IFC2X3 | 6 | 4 / 9 / 2 | 2 / 2 | 0 / 0 | 0 |
| Infra-Landscaping | IFC2X3 | 111 | 101 / 11 / 0 | 77 / 24 | 0 / 0 | 0 |
| Infra-Plumbing | IFC2X3 | 29 | 27 / 4 / 2 | 25 / 2 | 0 / 0 | 0 |
| Infra-Rail | IFC2X3 | 77 | 73 / 5 / 2 | 1 / 72 | 0 / 0 | 0 |
| Infra-Road | IFC2X3 | 61 | 45 / 20 / 22 | 19 / 26 | 0 / 32 | 0 |
| Building-Architecture | IFC4 | 13 | 11 / 5 / 4 | 6 / 5 | 4 / 4 | 4 |
| Building-Hvac | IFC4 | 6 | 5 / 4 / 1 | 4 / 1 | 0 / 0 | 0 |
| Building-Landscaping | IFC4 | 6 | 6 / 2 / 0 | 5 / 1 | 0 / 0 | 0 |
| Building-Structural | IFC4 | 17 | 16 / 5 / 0 | 9 / 7 | 10 / 1 | 10 |
| Infra-Bridge | IFC4 | 68 | 48 / 27 / 2 | 13 / 35 | 19 / 3 | 19 |
| Infra-Electrical | IFC4 | 6 | 4 / 14 / 2 | 2 / 2 | 0 / 0 | 0 |
| Infra-Landscaping | IFC4 | 111 | 101 / 18 / 0 | 77 / 24 | 0 / 0 | 0 |
| Infra-Plumbing | IFC4 | 29 | 27 / 9 / 2 | 25 / 2 | 0 / 0 | 0 |
| Infra-Rail | IFC4 | 77 | 73 / 10 / 2 | 1 / 72 | 0 / 0 | 0 |
| Infra-Road | IFC4 | 81 | 65 / 25 / 2 | 39 / 26 | 0 / 32 | 0 |
| Building-Architecture | IFC4.3 | 13 | 11 / 5 / 4 | 6 / 5 | 4 / 4 | 4 |
| Building-Hvac | IFC4.3 | 6 | 5 / 4 / 1 | 4 / 1 | 0 / 0 | 0 |
| Building-Landscaping | IFC4.3 | 6 | 6 / 2 / 0 | 5 / 1 | 0 / 0 | 0 |
| Building-Structural | IFC4.3 | 17 | 16 / 5 / 0 | 9 / 7 | 10 / 1 | 10 |
| Infra-Bridge | IFC4.3 | 50 | 48 / 27 / 2 | 13 / 35 | 19 / 3 | 19 |
| Infra-Electrical | IFC4.3 | 6 | 4 / 14 / 2 | 2 / 2 | 0 / 0 | 0 |
| Infra-Landscaping | IFC4.3 | 111 | 101 / 18 / 0 | 77 / 24 | 0 / 0 | 0 |
| Infra-Plumbing | IFC4.3 | 29 | 27 / 9 / 2 | 25 / 2 | 0 / 0 | 0 |
| Infra-Rail | IFC4.3 | 75 | 73 / 10 / 2 | 1 / 72 | 0 / 0 | 0 |
| Infra-Road | IFC4.3 | 55 | 53 / 37 / 2 | 37 / 16 | 0 / 0 | 0 |


The results are the same in the three schema versions, except where the files differ: the IFC4.3 Bridge, Rail and Road use IfcBridge, IfcRailway, IfcRoad and their parts in place of IfcBuilding, IfcCourse and IfcEarthworksFill in place of IfcSlab, and drop most assemblies; the IFC2X3 Road writes its 20 line markings as IfcAnnotation, which the Python importer skips by design.

### 2.2 Per IFC Class, Python Importer

Totals over the 30 files, from the import reports (found, imported, folded, skipped):

- Imported in full: IfcWall 36, IfcSlab 82, IfcBeam 42, IfcColumn 21, IfcMember 54, IfcFooting 27, IfcBuildingElementProxy 321 of 323, IfcGeographicElement 160, IfcTrackElement 66, IfcPipeSegment 48, IfcSurfaceFeature 40, IfcFlowSegment 25, IfcEarthworksFill 21, IfcCourse 18, IfcSign 14, IfcRailing 6 and 10 smaller classes.
- Folded into the bundle's building or a storey: IfcSite 102, IfcBuilding 51, IfcBridge 9, IfcBridgePart 18, IfcRoad 10, IfcRoadPart 26, IfcRailway 2, IfcRailwayPart 2, IfcBuildingStorey 9.
- Folded into their parts: IfcRoof 6, IfcElementAssembly 98.
- Skipped: IfcAnnotation 20 (IFC2X3 road markings), IfcElementAssembly 24 and IfcDistributionChamberElement 6 and IfcChimney 4 with no body of their own, IfcSpace 6, IfcSpatialZone 2, IfcBuildingElementProxy 2.

### 2.3 Browser Importer

The browser importer reads walls, slabs, roofs, beams, columns, membrane coverings, doors and windows only. It wrote 99 elements and 88 slabs, and nothing for Building-Hvac, Building-Landscaping, Infra-Electrical, Infra-Landscaping, Infra-Plumbing, Infra-Rail (all schemas) or the IFC4.3 Infra-Road. None of the dropped products is reported. It imports IfcRoof as a slab even when the roof is an aggregate of slabs with no body of its own. All 88 slabs take the fallback for a body that is not an extrusion: 0.2 m thick, at z 0, with an empty `material_id` (#330).

### 2.4 Ten Models in One Bundle

The ten IFC4 files imported in turn into one browser bundle give 73 entities. Building-Structural overwrites Building-Architecture's roof slab without a warning, because IfcRoof `2iPwJwpPDCSgMheXwk9cBT` is in both files. The Python importer has no way to import several files into one bundle.

---

## 3. Verdict per Criterion

Verdicts: Pass, Partial, Fail, or N/A (does not apply to OEBF).

| # | Criterion | Python importer | Browser importer | Issue |
|---|---|---|---|---|
| 0 | Models import | Partial | Fail | #327, #317 |
| 1 | Software version number | Fail | Pass | #329 |
| 2 | General visual geometry check | Partial | Fail | #328, #330, #317 |
| 3 | Geographic positioning | Fail | Fail | #320 |
| 4 | Georeferencing information (CRS) | Fail | Fail | #320 |
| 5 | Spatial breakdown | Partial | Partial | #326 (storeys: #299) |
| 6 | Material assignment | Pass | Partial | #330, #317 |
| 7 | Colours | Pass (2026-12-18) | Pass (2026-12-18) | #319 (fixed) |
| 8 | Object type, occurrence and properties | Partial (fixed in #323) | Partial (fixed in #323) | #323, #317 |
| 9 | Quantities and quantity sets | Fail (fixed in #321) | Fail (fixed in #321) | #321 |
| 10 | Classification references | Partial (fixed in #322) | Fail (fixed in #322) | #322 |
| 11 | Assemblies | Fail (fixed in #324) | Fail (fixed in #324) | #324 |
| 12 | Groups and systems | Fail (fixed in #325) | Fail (fixed in #325) | #325 |
| 13 | Spaces | Deferred to #302 | Deferred to #302 | #302, #331 |
| 14 | Road surface and markings (IFC 4.3 only) | N/A | N/A | none |

Counted over criteria 0 to 12: Python 1 Pass (material assignment), 5 Partial, 7 Fail; browser 1 Pass (software version), 3 Partial, 9 Fail.

### 3.1 Models Import

"Ensure all 10 IFC models can be opened and visualised together in one viewer."

- **Python: Partial.** All 30 files import and validate. Each import is a separate bundle, and the viewer shows one bundle at a time, so the ten models cannot be seen together (#327).
- **Browser: Fail.** All 30 files are read without an error, but six of the ten models give no entities (#317). Imported in turn into one bundle, a product shared by two models is overwritten silently (#327).
- **Inference:** the Infra models are outside what OEBF aims to author, but the criterion is about opening them. A building model is usually coordinated with site, road and drainage models, so seeing them together is in scope even if they are not edited.

### 3.2 Software Version Number

- **Python: Fail.** `oebf --version` fails with "No such option"; the version is not shown in the CLI output or the `--json` report.
- **Browser: Pass.** The editor shows the build version (`v0.2.207`) in the scene tree footer.
- Neither importer records its version in the bundle (#329).

### 3.3 General Visual Geometry Check

- **Python: Partial.** Every product with a body is imported in the right place and at the right size in plan, but as an approximation: 521 plan bounding boxes and 516 base-outline extrusions out of 1,037 (100%). Apple trees, the river bed, roof slabs, line markings and pipes become boxes or prisms. None of the 82 IfcSlab becomes an OEBF Slab; all become swept elements.
- **Browser: Fail.** The same approximation on 99 elements; 88 slabs are 0.2 m thick at z 0 without a warning (#330); six models are missing (#317).
- **Inference:** OEBF is path-and-profile first, so a faceted body can never become exact editable geometry. A mesh kept as a non-editable body (#328, extending the mesh symbol mentioned in #316) would pass the visual check without changing that design.

### 3.4 Geographic Positioning and Georeferencing (CRS)

- 20 of 30 files (IFC4 and IFC4.3) hold IfcMapConversion and IfcProjectedCRS `EPSG:32760` (WGS 84). The IFC2X3 files have none.
- The Building models are placed at eastings 729013.349, northings 9063992.685, height 1.3 m, rotated 60°; the Infra models at 729011.226, 9063960.608, 0 m, unrotated. They line up only once both are applied: the house is about 32 m and 60° from where a model in local coordinates would put it.
- **Both importers: Fail.** Neither reads the map conversion, the CRS or the site's latitude and longitude, and OEBF has no field for them (#320).
- **Inference:** a building format does not need to reproject coordinates, but it should keep the georeference it was given, so that an export or a federated view is placed correctly. Storing it is cheap and does not change the local, Z-up metre coordinates.

### 3.5 Spatial Breakdown

- **Python: Partial.** The storey is kept with its name and elevation (#299). The sites and buildings are folded into one `site-main` and `building-main` with no names: Building-Architecture's Project > environment - site > house - site > Single-family house > 00 groundfloor becomes Project > site-main > building-main > 00 groundfloor. Across the 30 files, 102 sites, 51 buildings and 67 facilities and facility parts (IfcBridge, IfcRoad, IfcRailway and their parts) are folded into the one building of each bundle, and the Infra models' elements all go into `storey-imported` (#326).
- **Browser: Partial.** The storey group is kept; there is no site or building, and elements not in a storey have an empty `parent_group_id`.

### 3.6 Material Assignment

- **Python: Pass.** 1,025 elements in the files have a material (directly or through their type). 1,013 imported entities have their IFC material; the 24 that use the placeholder (Infra-Road, IFC2X3 and IFC4) have none in the source.
- **Browser: Partial.** 99 elements have their material; all 88 slabs have an empty `material_id` though the source assigns one (#330).

### 3.7 Colours

- **Both: Fail** when measured. The files hold 5 to 110 styled items and 4 to 11 distinct colours each. Both importers wrote `colour_hex: "#888888"` for every material: 0 colours kept in 30 files (#319).
- **Update 2026-12-18 (#319): Pass in both.** Each material takes the colour of its own IfcMaterialDefinitionRepresentation, else the colour most of its products' body items are styled in (else their type's representation maps); a transparent style gives an `opacity`. The nine committed files each get five or more distinct colours. Same rule in `ifc_colours.py` and `ifcColours.js`, checked against `ifc-tools/tests/fixtures/buildingsmart/colours.json`.

### 3.8 Object Type, Occurrence and Properties

- **GlobalId:** met by both importers for what they import: Python 1,037 of 1,037, browser 187 of 187 (#287, #298).
- **Properties:** the Simple-Scene files hold few. Building-Architecture's floor slab has four occurrence values and two type values (one name on both). Python keeps all five resulting values with the occurrence value winning; the browser keeps four and drops the type-only one. In Infra-Landscaping, 48 occurrences take SizeSet from their types: Python keeps them; the browser imports none of these elements.
- **Grouping:** Python and browser flatten properties to keys; the property set survives only in `ifc/mapping.json`, so it is not shown.
- **Attributes:** Description, ObjectType, Tag and the type object's name are lost in both. Only Name survives, as `description`.
- **Python: Partial. Browser: Partial** (#323; browser coverage #317).
- **Fixed in #323:** both importers keep Description, ObjectType, Tag and the type name as `ifc_description`, `ifc_object_type`, `ifc_tag` and `ifc_type_name`, and both exporters write them back (with one type object per type name); the browser importer inherits type property sets with the occurrence winning; the editor groups properties by the set recorded in `ifc/mapping.json`.

### 3.9 Quantities and Quantity Sets

- 13 of 30 files hold 148 IfcElementQuantity sets with 414 values. **Both: Fail**, 0 kept (#321). Since 2026-12-19 both importers keep them as properties in SI units, marked as source quantities in `ifc/mapping.json`.
- **Inference:** OEBF derives its own quantities (#117). Keeping the IFC values as source data allows the two to be compared, which is the use in a design review.

### 3.10 Classification References

- 24 of 30 files hold classification references, each with a URI; 225 objects are classified.
- **Python: Partial.** 168 kept, as `classification` and `classification_system` properties (the geographic elements of the two Landscaping models). 0 URIs kept. The 45 classifications on IfcBuilding, IfcRoad and other spatial elements, and the 12 on type objects, are lost.
- **Browser: Fail.** 0 kept (#322).
- **Fixed in #322:** both importers keep every reference as a `classifications` list (system, code, name, URI) on the entity, the storey group, and `model.json` `site` and `building`, with type classifications inherited; both exporters write them back.

### 3.11 Assemblies

- 104 aggregations in the files have a product as the whole: IfcRoof and IfcElementAssembly, some nested.
- **Both: Fail.** The parts are imported as separate elements; the whole's GUID, name and the part-of relation are lost (Python reports 98 assemblies folded and 24 skipped). The browser adds the roof as an extra slab (#324).
- **Fixed in #324:** both importers write each body-less aggregate with element parts as a `Group` (`ifc_type`, name, predefined type, storey, children, attributes, classifications, provenance) listed in `model.json` `groups`, reported as imported as a group; both exporters write it back with an `IfcRelAggregates`. The Python importer makes 104 groups from the 30 files; two bridge location markers with no element parts stay skipped.

### 3.12 Groups and Systems

- 12 of 30 files hold a group: an IfcZone (Building-Architecture) and IfcDistributionSystem (Building-Hvac, Infra-Electrical, Infra-Plumbing), with 2 to 26 members.
- **Both: Fail.** No group other than storeys in any bundle; the import report does not list them, as IfcGroup is not a product (#325).
- **Fixed in #325:** both importers write each IfcGroup (IfcZone, IfcSystem, IfcDistributionSystem and the other group classes, not structural load or result groups, assets or inventories) as a `Group` with `ifc_type`, name, predefined type, `ifc_long_name`, property sets, classifications, provenance and `children` its imported members (elements, slabs, objects, spaces, openings, assembly and other groups), with no storey, listed in `model.json` `groups`; the import report lists each as imported as a group with the members found and kept, apart from the product count; both exporters write it back with an `IfcRelAssignsToGroup`. On the nine Building files: the zone keeps its two spaces and the chimney flue system its three members, in each schema version.

### 3.13 Spaces

- Building-Architecture holds two IfcSpace and, in IFC4 and IFC4.3, one IfcSpatialZone. The Python importer reports them as skipped; the browser drops them silently.
- **Deferred:** #302 already proposes a Space entity and importing IfcSpace as a seed point. No new issue. The skip reason cites the wrong issue (#300), filed as #331.

### 3.14 Road Surface and Markings (IFC 4.3 Only)

- ifc4x3-Infra-Road holds 20 IfcSurfaceFeature (LINEMARKING) adhered to 16 IfcCourse by four IfcRelAdheresToElement. The Python importer imports the 20 markings and 16 courses as elements, as boxes or outline extrusions, without the adhesion relation; the browser imports none of them.
- **N/A. Inference:** road surfaces and markings are infrastructure, outside a building format's scope. Keeping the elements, which the Python importer already does, is enough for a federated view. No issue filed.

---

## 4. Issues Filed

| Issue | Criterion | Gap |
|---|---|---|
| #319 | Colours | Surface colours not kept; every material grey. |
| #320 | Geographic positioning, CRS | IfcMapConversion, IfcProjectedCRS and site latitude and longitude not kept; no field in OEBF. |
| #321 | Quantities | IfcElementQuantity not read. |
| #322 | Classification references | URIs, spatial and type classifications, more than one per entity. |
| #323 | Object type, occurrence and properties | Description, ObjectType, Tag and type name lost; browser ignores type property sets; no grouping by set. |
| #324 | Assemblies | IfcElementAssembly and IfcRoof hierarchy lost. |
| #325 | Groups and systems | IfcZone and IfcDistributionSystem not read. |
| #326 | Spatial breakdown | Site and building names, nested sites and facilities folded. |
| #327 | Models import | No import of several files into one bundle; shared GlobalIds overwritten silently. |
| #328 | General visual geometry | No mesh geometry for bodies that are not sweeps. |
| #329 | Software version number | No `oebf --version`; importer version not recorded. |
| #330 | Material assignment, geometry (bug) | Browser slab fallback: 0.2 m, z 0, no material, no warning. |
| #331 | Spaces (bug) | Skip reason cites #300 instead of #302. |

Existing issues that already cover a gap, and were not duplicated:

- #317: browser importer class coverage and import report. The measured counts were added as a comment.
- #302: spaces.
- #316: free-standing objects with a box or mesh symbol (#328 extends its mesh to any product).
- #298 and #299: closed; the class report, GUID provenance and storeys are confirmed working on all 30 files.

---

## 5. Recommended Order

**Inference:**

1. #330 and #331: bugs, small.
2. #317: brings the browser importer to the Python importer's coverage; most browser failures above follow from it.
3. #319 (colours) and #329 (version): small, and each turns a Fail into a Pass.
4. #320 and #327: georeferencing and several files in one bundle, needed together for a federated view.
5. #322, #323, #321: classification, attributes and quantities; data kept as properties with a mapping back to IFC.
6. #324, #325, #326: assemblies, groups and spatial hierarchy, which share one approach (Group entities with `ifc_type`).
7. #328: mesh geometry, the largest change, which also needs an editor decision on how non-editable bodies are shown.
