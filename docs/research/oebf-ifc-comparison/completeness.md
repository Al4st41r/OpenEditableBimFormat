# OEBF and IFC: schema and converter completeness

Measured by `ifc-tools/bench/compare/completeness.py` (issue #128). Run date 2026-11-30. All numbers below are produced by that script; re-run it to refresh `completeness.json`.

## 1. Schema coverage

OEBF has 17 schemas (entity or file types). Fields are counted at the top level and, in brackets, in total including nested properties.

| Schema | Required | Top-level fields | All fields (nested) | Top-level field names |
|---|---|---|---|---|
| array | 8 | 15 | 18 | $schema, id, type, description, source_id, path_id, mode, spacing, count, start_offset, end_offset, alignment, axes, offset_local, rotation_local_deg |
| detail | 6 | 16 | 108 | $schema, id, type, description, condition, members, datum, plane, cut_height_m, view_direction, geometry, reference_lines, clip, annotations, parameters, tags |
| element | 10 | 18 | 40 | $schema, id, type, description, ifc_type, path_id, profile_id, sweep_mode, cap_start, cap_end, cap_start_angle_deg, cap_end_angle_deg, start_offset, end_offset, twist_per_metre, top, parent_group_id, properties |
| grid | 6 | 7 | 18 | $schema, id, type, description, ifc_type, axes, elevations |
| group | 5 | 10 | 10 | $schema, id, type, description, ifc_type, elevation_m, z_m, name, children, properties |
| ifc-mapping | 2 | 6 | 6 | $schema, type, description, classes, property_sets, materials |
| junction-geometry | 7 | 8 | 16 | $schema, id, type, description, junction_id, vertices, faces, normals |
| junction | 6 | 15 | 23 | $schema, id, type, description, elements, rule, priority, butt_axis, custom_geometry, trim_planes, detail_id, location, detail_mirrored, detail_overrides, trim_method |
| manifest | 5 | 10 | 13 | format, format_version, project_name, description, created, author, units, coordinate_system, material_library, files |
| materials | 2 | 2 | 29 | $schema, materials |
| model | 0 | 10 | 14 | units, elements, slabs, junctions, grids, paths, storeys, details, arrays, hierarchy |
| object | 8 | 15 | 19 | $schema, id, type, description, ifc_type, symbol_id, host_element_id, path_id, path_position, opening_id, parameter_overrides, parent_group_id, properties, base_height_m, array |
| opening | 8 | 11 | 11 | $schema, id, type, description, host_element_id, path_id, path_position, width_m, height_m, sill_height_m, ifc_type |
| path | 5 | 10 | 35 | $schema, id, type, description, closed, guide, guide_axis, z_m, tags, segments |
| profile | 7 | 15 | 43 | $schema, id, type, description, svg_file, width, height, origin, alignment, detail, profile_type, ffl_m, height_limit_m, lineweights, assembly |
| slab | 8 | 13 | 13 | $schema, id, type, description, ifc_type, boundary_path_id, thickness_m, material_id, function, elevation_m, parent_group_id, properties, tags |
| symbol | 5 | 9 | 23 | $schema, id, type, description, ifc_type, parameters, geometry_definition, ifc_predefined_type, parts |

Total: 190 top-level fields, 439 fields including nested ones.

### OEBF concept to IFC4 concept

Status key. yes: a typed schema construct, or a native IFC entity written or read with its meaning kept. partial: reachable only through a free-text field (`ifc_type`), written or read with loss, or restorable only from OEBF's private property sets. no: nothing. Evidence is file:line in the repository.

| # | OEBF concept | IFC4 concept | In schema | CLI export | CLI import | Browser export | Evidence (schema; export; import) |
|---|---|---|---|---|---|---|---|
| 1 | Wall | IfcWall / IfcWallStandardCase | yes | yes | yes | yes | spec/schema/element.schema.json:45; ifc-tools/src/oebf/ifc_exporter.py:105,554; ifc-tools/src/oebf/ifc_importer.py:19-20 |
| 2 | Slab / floor | IfcSlab | yes | yes | yes | yes | spec/schema/slab.schema.json:14; ifc-tools/src/oebf/ifc_exporter.py:782-864; ifc-tools/src/oebf/ifc_importer.py:21,508-575 |
| 3 | Roof | IfcRoof | partial | partial | partial | no | spec/schema/slab.schema.json:14; ifc-tools/src/oebf/ifc_exporter.py:797-802; ifc-tools/src/oebf/ifc_importer.py:24 |
| 4 | Opening | IfcOpeningElement + IfcRelVoidsElement | yes | yes | yes | no | spec/schema/opening.schema.json; ifc-tools/src/oebf/ifc_openings.py:150-163; ifc-tools/src/oebf/ifc_importer.py:769-787 |
| 5 | Door and window | IfcDoor / IfcWindow + IfcRelFillsElement | partial | partial | partial | no | spec/schema/object.schema.json; spec/schema/symbol.schema.json:29; ifc-tools/src/oebf/ifc_openings.py:165-202; ifc-tools/src/oebf/ifc_importer.py:734,855-899 |
| 6 | Column and beam | IfcColumn / IfcBeam | yes | yes | yes | no | spec/schema/profile.schema.json (region layers); spec/schema/element.schema.json:45; ifc-tools/src/oebf/ifc_exporter.py:690-722; ifc-tools/src/oebf/ifc_importer.py:22-23; ifc-tools/src/oebf/ifc_shapes.py:273-348 |
| 7 | Member | IfcMember | partial | partial | no | no | spec/schema/element.schema.json:45; ifc-tools/src/oebf/ifc_exporter.py:105; ifc-tools/src/oebf/ifc_importer.py:18-25 |
| 8 | Covering (finish, membrane) | IfcCovering | partial | partial | no | no | spec/schema/slab.schema.json:18; ifc-tools/src/oebf/ifc_exporter.py:786; ifc-tools/src/oebf/ifc_importer.py:18-25 |
| 9 | Stair | IfcStair / IfcStairFlight | no | partial | no | no | spec/schema/element.schema.json:45; ifc-tools/src/oebf/ifc_exporter.py:105; ifc-tools/src/oebf/ifc_importer.py:18-25 |
| 10 | Railing | IfcRailing | partial | partial | no | no | spec/schema/element.schema.json:45; ifc-tools/src/oebf/ifc_exporter.py:105; ifc-tools/src/oebf/ifc_importer.py:18-25 |
| 11 | Space | IfcSpace | no | no | no | no | spec/schema/group.schema.json:13; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 12 | Zone | IfcZone | no | no | no | no | spec/schema/group.schema.json; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 13 | Storey | IfcBuildingStorey | yes | yes | partial | partial | spec/schema/group.schema.json:13-15; spec/schema/model.schema.json:22-31; ifc-tools/src/oebf/ifc_exporter.py:54-62,954-990; ifc-tools/src/oebf/ifc_importer.py:635-668 |
| 14 | Site and Building | IfcSite / IfcBuilding | partial | partial | no | partial | spec/schema/model.schema.json:23-31; ifc-tools/src/oebf/ifc_exporter.py:50-53; ifc-tools/src/oebf/ifc_importer.py:635-668 |
| 15 | Grid | IfcGrid | yes | partial | partial | no | spec/schema/grid.schema.json; ifc-tools/src/oebf/ifc_exporter.py:1036; ifc-tools/src/oebf/ifc_importer.py:209-230 |
| 16 | Material layer set | IfcMaterialLayerSet(+Usage) | yes | yes | yes | yes | spec/schema/profile.schema.json (assembly bands); ifc-tools/src/oebf/ifc_exporter.py:744-780; ifc-tools/src/oebf/ifc_reconstruct.py:174-216 |
| 17 | Material constituent set | IfcMaterialConstituentSet | partial | partial | yes | no | spec/schema/symbol.schema.json:46; ifc-tools/src/oebf/ifc_openings.py:119; ifc-tools/src/oebf/ifc_reconstruct.py:242,268-285 |
| 18 | Material profile set | IfcMaterialProfileSet(+Usage) | yes | yes | yes | no | spec/schema/profile.schema.json (region layers); ifc-tools/src/oebf/ifc_exporter.py:725-741; ifc-tools/src/oebf/ifc_reconstruct.py:231-266 |
| 19 | Material and its properties | IfcMaterial, IfcMaterialProperties, IfcExternalReference (EPD) | yes | partial | partial | partial | spec/schema/materials.schema.json:29-63; ifc-tools/src/oebf/ifc_exporter.py:735; ifc-tools/src/oebf/ifc_reconstruct.py:224-251 |
| 20 | Colour and surface style | IfcSurfaceStyle / IfcStyledItem | yes | no | no | no | spec/schema/materials.schema.json (colour_hex); ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 21 | Property sets | IfcPropertySet (Pset_*) | yes | yes | partial | no | spec/schema/element.schema.json (properties); spec/schema/ifc-mapping.schema.json; ifc-tools/src/oebf/ifc_exporter.py:873-883; ifc-tools/src/oebf/ifc_mapping.py:36-42; ifc-tools/src/oebf/ifc_reconstruct.py:315-336 |
| 22 | Quantities | IfcElementQuantity (Qto_*) | no | no | no | no | spec/schema/element.schema.json; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_reconstruct.py:322 |
| 23 | Classification | IfcClassification / IfcClassificationReference | partial | no | no | no | spec/schema/materials.schema.json:19; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 24 | Junction (connection) | IfcRelConnectsPathElements | yes | partial | partial | no | spec/schema/junction.schema.json; ifc-tools/src/oebf/ifc_exporter.py:902-935; ifc-tools/src/oebf/ifc_importer.py:168-207 |
| 25 | Aggregation and nesting | IfcRelAggregates / IfcRelNests | partial | partial | no | partial | spec/schema/group.schema.json; spec/schema/element.schema.json (parent_group_id); ifc-tools/src/oebf/ifc_exporter.py:52-62,561; ifc-tools/src/oebf/ifc_importer.py |
| 26 | Systems and MEP | IfcSystem, IfcDistributionElement, IfcFlowSegment | no | no | no | no | spec/schema; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 27 | Annotation | IfcAnnotation | partial | partial | partial | no | spec/schema/detail.schema.json (annotations); ifc-tools/src/oebf/ifc_exporter.py:1036; ifc-tools/src/oebf/ifc_importer.py:209-230 |
| 28 | Georeferencing | IfcMapConversion / IfcProjectedCRS | no | no | no | no | spec/schema/manifest.schema.json:17; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 29 | Units | IfcUnitAssignment / IfcSIUnit | yes | yes | yes | yes | spec/schema/manifest.schema.json:16; ifc-tools/src/oebf/ifc_exporter.py:40; ifc-tools/src/oebf/ifc_reconstruct.py:30-37 |
| 30 | Owner history and author | IfcOwnerHistory / IfcPerson / IfcOrganization | partial | no | no | no | spec/schema/manifest.schema.json:14-15; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 31 | Documents | IfcDocumentReference / IfcRelAssociatesDocument | no | no | no | no | spec/schema; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 32 | Type objects | IfcWallType, IfcDoorType, ... | partial | no | no | no | spec/schema/profile.schema.json; spec/schema/symbol.schema.json; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |
| 33 | Generic objects | IfcBuildingElementProxy / IfcFurnishingElement | yes | yes | no | no | spec/schema/symbol.schema.json; spec/schema/object.schema.json; ifc-tools/src/oebf/ifc_openings.py:181; ifc-tools/src/oebf/ifc_importer.py:734 |
| 34 | Faceted and BREP geometry | IfcFacetedBrep / IfcTriangulatedFaceSet | partial | no | partial | no | spec/schema/junction-geometry.schema.json; ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_shapes.py:mesh_points |
| 35 | Instances and arrays | IfcMappedItem / repeated products | yes | partial | no | no | spec/schema/array.schema.json; ifc-tools/src/oebf/ifc_openings.py:176-198; ifc-tools/src/oebf/ifc_importer.py:657 |
| 36 | Start and end offsets | IfcRelConnectsPathElements / body trimming | yes | no | no | no | spec/schema/element.schema.json (start_offset, end_offset); ifc-tools/src/oebf/ifc_exporter.py; ifc-tools/src/oebf/ifc_importer.py |

| Measure | In schema | CLI export | CLI import | Browser export |
|---|---|---|---|---|
| yes (of 36) | 16 (44%) | 10 (28%) | 8 (22%) | 4 (11%) |
| partial (of 36) | 13 (36%) | 14 (39%) | 9 (25%) | 4 (11%) |
| no (of 36) | 7 (19%) | 12 (33%) | 19 (53%) | 28 (78%) |
| yes or partial | 80.6% | 66.7% | 47.2% | 22.2% |
| weighted (yes = 1, partial = 0.5) | 62.5% | 47.2% | 34.7% | 16.7% |

The concept list is hand-audited and chosen from the IFC4 scope in the request, so these percentages measure coverage of that list, not of the whole IFC4 schema (which has about 800 entities). Notes on each row are in `completeness.json` (`concepts[].note`).

### What OEBF has that IFC lacks or expresses poorly

- **First-class junctions.** A Junction names its elements, a rule, priority, a detail and a grid location (spec/schema/junction.schema.json). IFC has IfcRelConnectsPathElements: two walls and a connection type per end, no detail, no priority, no rule.
- **Parametric arrays.** Array and an Object's count_along/count_up grid store a rule, not copies (array.schema.json). IFC has no array; instances are separate products or IfcMappedItem repeats.
- **Path-first geometry.** Every element is a Profile swept along a Path with sweep mode, caps and offsets. IFC offers an Axis representation plus a separate Body: two things that can disagree.
- **Layered build-ups with function.** Profile bands carry a function (finish, structure, insulation, membrane, service) and region layers carry a drawing; IFC layer sets carry a name and thickness only.
- **Construction details.** Detail entities hold 2D member geometry, reference lines and annotations tied to junctions. IFC has no equivalent detail-drawing object.
- **Membranes and tapes.** A membrane is a material category and a drawing priority; IFC expresses it as an IfcCovering MEMBRANE at best.
- **Carbon and density on the material.** materials.schema.json:44-63 holds density, EPD factor and CarbonBench link; IFC needs IfcMaterialProperties or an EPD document reference.
- **LLM editability.** One small JSON file per entity, human-readable ids, a command language (`oebf apply`) and a validator with cross-reference checks; IFC STEP is positional and numeric.

## 2. Round trips

Each example bundle is exported (`export_ifc`), then imported (`import_ifc`) in two variants. *As is*: the IFC carries the `OEBF_Bundle` and `OEBF_Element` property sets, which the importer uses to restore the original files. *Stripped*: every `OEBF_*` property set removed first, which is what a bundle exported by OEBF would look like after another IFC tool had rewritten it, and the honest test of what native IFC carries. Matching is by id (as is) or by description and references (stripped); floats compared to 1 mm; references mapped through the match.

### As is (OEBF_* property sets kept)

| Example | Entities before | Matched | Lost | Extra after | Fields identical | Validate problems on re-import |
|---|---|---|---|---|---|---|
| membrane-trial | 36 | 35 (97%) | 1 | 0 | 97.8% of 504 | 0 |
| nmb-two-storey | 271 | 261 (96%) | 10 | 0 | 96.0% of 8097 | 0 |
| terraced-house | 43 | 34 (79%) | 9 | 1 | 72.3% of 784 | 0 |

Entity counts by folder (before to after, lost in brackets):

| Example | elements | slabs | paths | profiles | junctions | details | grids | groups | objects | openings | symbols | arrays | materials |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| membrane-trial | 2>2 | 2>1 (1) | 3>3 | 4>4 | 0>0 | 3>3 | 0>0 | 0>0 | 0>0 | 0>0 | 0>0 | 0>0 | 18>18 |
| nmb-two-storey | 36>36 | 12>12 | 38>38 | 22>17 (5) | 41>41 | 31>31 | 2>2 | 0>0 | 0>0 | 8>8 | 0>0 | 0>0 | 59>59 |
| terraced-house | 4>4 | 1>1 | 6>5 (1) | 3>3 | 6>5 (1) | 2>2 | 1>1 | 1>0 (1) | 2>1 (1) | 1>1 | 3>1 (3) | 1>0 (1) | 8>8 |

Most frequent field differences (first example with any; full lists in the JSON):

- membrane-trial: 
- nmb-two-storey: junctions.trim_method lost x41; junctions.description changed x41; openings.ifc_type lost x8; openings.sill_height_m changed x1
- terraced-house: junctions.description changed x5; junctions.trim_planes[].element_id lost x4; junctions.trim_planes[].at_end lost x4; objects.properties.fire_rating lost x1; objects.symbol_id changed x1; objects.properties.imported_from_ifc added x1

### Stripped (native IFC content only)

| Example | Entities before | Matched | Lost | Extra after | Fields identical | Validate problems on re-import |
|---|---|---|---|---|---|---|
| membrane-trial | 36 | 23 (64%) | 13 | 2 | 41.5% of 504 | 0 |
| nmb-two-storey | 271 | 128 (47%) | 143 | 27 | 18.6% of 8097 | 0 |
| terraced-house | 43 | 20 (47%) | 23 | 1 | 27.3% of 784 | 0 |

Entity counts by folder (before to after, lost in brackets):

| Example | elements | slabs | paths | profiles | junctions | details | grids | groups | objects | openings | symbols | arrays | materials |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| membrane-trial | 2>2 | 2>1 (1) | 3>3 | 4>2 (2) | 0>0 | 3>0 (3) | 0>0 | 0>0 | 0>0 | 0>0 | 0>0 | 0>0 | 18>15 (3) |
| nmb-two-storey | 36>38 | 12>10 (2) | 38>48 | 22>13 (11) | 41>0 (41) | 31>0 (31) | 2>0 (2) | 0>0 | 0>0 | 8>8 | 0>0 | 0>0 | 59>25 (34) |
| terraced-house | 4>4 | 1>1 | 6>5 (1) | 3>1 (2) | 6>0 (6) | 2>0 (2) | 1>0 (1) | 1>0 (1) | 2>1 (1) | 1>1 | 3>1 (2) | 1>0 (1) | 8>5 (3) |

Most frequent field differences (first example with any; full lists in the JSON):

- membrane-trial: materials.colour_hex changed x15; materials.category changed x15; materials.ifc_material_name added x15; profiles.assembly[].vertices[].y lost x8; profiles.assembly[].vertices[].x lost x8; paths.description changed x3
- nmb-two-storey: paths.tags[] lost x41; paths.tags[] changed x38; paths.description changed x38; elements.parent_group_id changed x36; elements.properties.imported_from_ifc added x36; materials.classification.package lost x25
- terraced-house: paths.tags[] lost x9; paths.tags[] changed x5; paths.description changed x5; materials.properties.density_kg_m3 lost x5; materials.colour_hex changed x5; materials.category changed x5

### IFC schema validation of the exported files (`ifcopenshell.validate`)

| Example | IFC bytes | Entities | Validation statements | By level |
|---|---|---|---|---|
| membrane-trial | 25474 | 149 | 0 | {} |
| nmb-two-storey | 398452 | 2908 | 0 | {} |
| terraced-house | 76008 | 1155 | 0 | {} |


## 3. Foreign IFC import

Tiers per in-scope entity (IfcWall, IfcWallStandardCase, IfcSlab, IfcBeam, IfcColumn, IfcRoof, IfcDoor, IfcWindow): *exact* = shape read from an Axis, an extrusion or a section; *approximate* = read from a mesh (base outline or plan bounding box) or a slab fallen back to a swept element; *placeholder* = a 1 m stub path or the placeholder section and material; *skipped* = no bundle entity written; *restored* = rebuilt from an OEBF record (not a reconstruction).

| File | Origin | IFC elements | In scope | Exact | Approx. | Placeholder | Skipped | Restored | Any geometry | Storeys IFC/bundle | Validate problems |
|---|---|---|---|---|---|---|---|---|---|---|---|
| fixtures/ifc/beam-derived.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/beam-i.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/beam-swept-disk.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/beam-two-legs.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/column-circle.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/column-void.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/slab-outline.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-advanced-brep.ifc | foreign | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-arc-angled-end.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-axis-arc.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-axis-mm.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-bounded-clip.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-box.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-brep.ifc | foreign | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-clipped.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-closed-loop.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-constituents.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-curved-footprint.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-door-window.ifc | foreign | 3 | 3 | 3 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-footprint-l.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-layers-positive.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-opening.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-sloping-l.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| fixtures/ifc/wall-sloping.ifc | foreign | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |
| ifc-tools/bench/fixtures/nmb/nmb-two-storey.ifc | benchmark IFC | 48 | 48 | 48 | 0 | 0 | 0 | 0 | 100.0% | 3/1 | 0 |
| ifc-tools/bench/fixtures/terraced-house.ifc | benchmark IFC | 30 | 6 | 6 | 0 | 0 | 0 | 0 | 100.0% | 1/1 | 0 |

Summary (genuine reconstruction only: files with no OEBF_* property sets):

| Set | Files | IFC elements | In scope | Exact | Approximate | Placeholder | Skipped | Exact rate | Any-geometry rate | Any geometry, of all IFC elements |
|---|---|---|---|---|---|---|---|---|---|---|
| All | 26 | 104 | 80 | 78 | 2 | 0 | 0 | 97.5% | 100.0% | 76.9% |
| fixtures/ifc (synthetic, one case each) | 24 | 26 | 26 | 24 | 2 | 0 | 0 | 92.3% | 100.0% | 100.0% |
| ifc-tools/bench/fixtures (native IFC of a whole house and a two-storey building) | 2 | 78 | 54 | 54 | 0 | 0 | 0 | 100.0% | 100.0% | 69.2% |

Caveat: the fixtures in `fixtures/ifc/` were written to exercise the importer, and the two bench files were built with IfcOpenShell by the benchmark harness; there is no third-party IFC (Revit, Archicad) in the repository, so the rates are an upper bound for real-world files.

## 4. Open GitHub issues about converter and schema gaps

34 issues are open; these concern converters or schema gaps.

| # | Title | Area | Gap |
|---|---|---|---|
| #104 | Feature: parametric grid frame generator (sliders place columns, floors, roof and beams) | schema | Parametric grid frame generator |
| #127 | Design: membranes and tapes (drawing, 2D visibility, no 3D flicker) | schema | Membranes and tapes design |
| #128 | Research: compare OEBF with IFC (tokens, readability, schema and CLI completeness) | research | This comparison |
| #129 | Feature: junction-based workflow on an imported IFC (map details to all matching locations) | IFC import | Junction workflow on an imported IFC: foreign IFC has no junctions, they must be inferred |
| #132 | Feature: Archicad import and export alongside IFC | other format | Archicad import and export |
| #168 | Check the CI/SfB codes on the 59 NMB materials against a real SfB table | schema | CI/SfB codes need checking against a real table (classification) |
| #201 | Coursed walls: tooth T junctions; decide whether an example uses coursed walls | schema/geometry | Coursed T junctions |
| #202 | IFC export: angled end on a mitred piece in the browser exporter; optional parts per piece | IFC export | Angled end on a mitred piece in the browser exporter; optional parts per piece (IfcBuildingElementPart) |
| #218 | Browser IFC exporter: one storey per bundle storey | IFC export | Browser exporter writes one storey for all bundle storeys |
| #219 | IFC export: a slab's properties go in Pset_WallCommon | IFC export | Slab properties written into Pset_WallCommon |
| #220 | Python IFC exporter ignores element start_offset and end_offset | IFC export | Python exporter ignores start_offset and end_offset |
| #221 | Slab profiles aligned to a face: draw region layers in 3D and in the detail drawings (#195 phase 2) | schema/geometry | Slab regions on face-aligned profiles in 3D and details |
| #222 | Sloping wall tops: follow-ups after #187 | schema/geometry | Sloping wall tops follow-ups (not in IFC export of coursed gables) |
| #235 | Quantities panel: deduct openings and junction overlaps, count sloping coursed layers | quantities | Quantities panel does not deduct openings or junction overlaps (no Qto export either) |

## 5. Biggest gaps, ranked

1. Export is not lossless without OEBF's private OEBF_Bundle property set: junctions, grids, details, arrays and levels travel as JSON text that other IFC tools cannot read (ifc_exporter.py:993-1038).
2. Import of foreign IFC reads only six classes (walls, slabs, beams, columns, roofs, plus doors and windows): everything else is dropped (ifc_importer.py:18-25).
3. Even OEBF's own IfcMember, IfcRailing, IfcStair and IfcCovering exports are dropped on re-import (tested: 4 of 4 elements lost).
4. 6 of 36 concepts are absent everywhere (Space, Zone, Quantities, Systems and MEP, Georeferencing, Documents); 12 have no CLI export at all, and classification, owner history and types are also never written or read.
5. No colours or surface styles are exported; material properties (density, carbon) are not written.
6. Junctions do not become IfcRelConnectsPathElements, so other tools see no wall connections (and foreign connections are ignored).
7. Array entities and start/end offsets are not exported (#220); the browser exporter handles walls and slabs only and one storey (#218).
8. Foreign storeys, sites and buildings are collapsed into a single 'Imported' storey.

## Method notes

- The concept table is a manual audit, not an automatic measure; `check_evidence()` verifies only that each cited file and line exists.
- Browser export column: `viewer/src/ifc/ifcExporter.js` writes only the spatial tree (one storey), walls, slabs and material layer sets; it writes no openings, objects, property sets, junctions or bundle extensions.
- Nothing in the repository was modified; run products are in /tmp/oebf-completeness.
