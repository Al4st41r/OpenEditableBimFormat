# BimDown Against OEBF

**Issue:** #260
**Date:** 2026-12-11
**BimDown version reviewed:** repository commit `84fbaf1` (2026-12-08), `bimdown-cli` 0.5.1 from npm, agent skill 2.3.0.
**OEBF version:** commit `3b891b6`.
**Method:** the BimDown specification, agent skill, CLI, editor and Revit add-in source were read in full or in part, as stated below. The CLI was installed and run on the Raspberry Pi 5 (ARM64, 4 GB). The terraced house was written by hand as a BimDown project, and the same three edits were made in both formats. buildingSMART's Duplex model was imported with both importers. Statements marked **Inference** are this review's judgement, not measured fact.
**Supporting files:** `docs/research/bimdown-comparison/`: the BimDown terraced house (`terraced-house-bimdown/`, 18 files; passes `bimdown validate`) and the diff statistics of the edits (`edit-diffstat.txt`).

---

## 1. Summary

- BimDown and OEBF aim at the same thing, a building that people and AI agents can read, edit and diff as plain text, but at different levels of detail. BimDown is a broad LOD 200 model: what, where and how big. OEBF is a narrower model of how a building is put together: layered and coursed profiles, junctions and details, arrays and materials with carbon.
- **BimDown is much more compact.** On the content both formats can hold, the terraced house is 3,689 bytes in BimDown and 14,879 bytes in OEBF, about four times larger. Typical edits are two to seven times smaller in diff bytes. All token figures in this note are estimates (bytes/4); no API was called.
- **BimDown is much broader,** with stairs, roofs, rooms, ceilings, curtain walls, structure, MEP, annotations and sheets. On the Duplex IFC it kept every element class except two roof windows, and it reported each skip. The OEBF importer silently dropped stairs, railings, rooms, ceilings, footings and furniture, and merged four storeys into one.
- **OEBF holds what BimDown cannot:**
  - junctions and details;
  - coursed regions;
  - arrays;
  - materials with density and carbon;
  - free properties such as fire rating and U-value (BimDown's validator rejects unknown CSV columns as errors);
  - property sets from IFC.
- **BimDown's tools are further along:** SQL over the model through DuckDB, plan rendering, room derivation, clash checks, a two-way Revit add-in and IFC, glTF, DXF and PDF export. They also have faults:
  - `bimdown diff` ignores geometry, so a moved wall shows no change;
  - `merge` assembles projects; it is not a three-way merge;
  - there are several different snap tolerances.
- **The benchmark claim cannot be checked.** BimDown says LLMs did about equally well through IFC, BimDown and Revit, but the repository has no method or data for it, so it should not be cited as evidence. Adding BimDown to OEBF's own benchmark (#128) would test whether its smaller size matters.
- **A bug in OEBF was found and fixed during the review:** `oebf ifc-import` crashed on IFC2X3 files with layered walls, because `IfcMaterialLayer.Name` exists only in IFC4 (`ifc_reconstruct.py`).
- **Nine recommendations were adopted, each with an issue** (#298 to #306; see section 7). A converter between the two formats and a change to a more compact OEBF format are not recommended now.

---

## 2. What BimDown Is

- **Layout:**
  - one folder per level (`lv-1`, `lv-2` and so on), plus `global/` for levels, grids, types and elements spanning several storeys;
  - each element type has a CSV table of attributes (`wall.csv`) and, where it has geometry, a GeoJSON FeatureCollection beside it (`wall.geojson`), linked by `id`;
  - an older variant uses SVG in place of GeoJSON.
- **Ids** take the form `{prefix}-{n}`, eg `w-3`. They are unique only within one level folder; `_IdMap.csv` links them to Revit.
- **Types and layers:**
  - optional `*_type.csv` tables hold type values. An instance inherits a value by leaving the field empty, or overrides it by filling it in.
  - `type_layer.csv` lists each type's layers in order: function, material, thickness and conductivity.
- **Schemas** are YAML files (`spec/csv-schema/`, about 55) with base classes, eg `element`, `line_element`, `vertical_span`, `materialized` and `hosted_element`.
- **Units and coordinates:**
  - units are set per project (m, mm, ft or in) and stored as displayed;
  - X runs east, Y north and Z up;
  - most elements take their Z from a level plus an offset, so that an agent does not have to do the arithmetic.
- **Geometry** is limited to points, two-point lines (with a circular arc as radius plus flags) and polygons. Splines, ellipses and NURBS are not supported.
  - Doors and windows are placed by `host_id` and `position` (the distance along the host), or by a plan point that `build` resolves.
  - A room is a seed point: `build` traces the enclosing walls and writes the boundary and its areas.
  - Wall joins are not stored. The editor reads them off the geometry (`editor/src/geometry/wallJoins.ts`) and mitres the corners (`miter.ts`, `layerJoins.ts`).
- **Scope:** about LOD 200, by its own account (README, Scope). Its own list of what it cannot represent includes:
  - free-form geometry;
  - spline and elliptical walls;
  - edited wall profiles, eg gable walls with sloped tops;
  - family logic;
  - phases and design options;
  - arrays;
  - site.

  A wall's top can still follow a roof or slab above it (`top_attach_id`), so sloped wall tops are partly covered.
- **Material** is a fixed list of 15 values, eg concrete, steel, wood, clt, brick and insulation. There are no carbon, cost or EPD fields. Densities exist for 9 of the 15 values and are used only for structural volumes and weights.
- **Tools:**
  - CLI commands: `init`, `build`, `validate`, `query`, `sync`, `render`, `info`, `schema`, `diff`, `merge`, `import-ifc`, `resolve-topology`, `mep-check`, `clash` and `publish`. `publish` sends a model to the author's hosted service.
  - A React and Three.js browser editor, which exports IFC, glTF, DXF and PDF.
  - A Revit 2025 and 2026 add-in for export and diff-based import. Import skips extrusion roofs, curtain panel kinds, groups, dimensions and MEP connectors and fittings.
  - An agent skill of 237 lines plus two procedures (367 lines).
- **Example data:** the repository holds one example, Autodesk's `rac_advanced` exported from Revit: 127 files, 2.2 MB and about 1,180 elements. It needed a repair script to close its rooms.

The claims in #260 were checked against the source:

| Claim in #260 | Finding |
|---|---|
| Folder per level, CSV per type, GeoJSON or SVG keyed by id | True. Doors, windows, rooms and types are CSV only. |
| YAML schemas with the four base classes | True, with about ten more base classes. |
| CLI commands as listed | True. `migrate` and `classify` are documented but do not exist. |
| Editor exports IFC, glTF, DXF, PDF | True. |
| Revit 2025+ add-in, two-way | Partly true. It supports R2025 and R2026 only, and import skips several classes. |
| October 2026 benchmark | Quoted exactly (README line 115). There is no method, data or model list. |
| Out of scope: sloping wall tops and others | Partly true. Wall tops can attach to a roof or slab. |
| Joins computed in `wallJoins.ts` | Partly true. That file holds the join topology; the geometry comes from `miter.ts` and `layerJoins.ts`. |
| Material is an enum | True. It has 15 values. |
| Rooms from a seed point | True: half-edge face tracing in `cli/src/build/room-faces.ts`. |

---

## 3. Side-by-Side Comparison

| | BimDown | OEBF |
|---|---|---|
| **Format** | CSV attributes and GeoJSON geometry per element type per level. YAML schemas. | One JSON file per entity, with SVG profiles. JSON Schema. Can be packed as `.oebfz` (Zstd). |
| **Edit locality** | A row and a feature in two files, kept in step by id. | One file per entity. Paths are separate from elements. |
| **Units** | Per project, stored as displayed. | Always metres. |
| **Scope** | LOD 200, broad: architecture, structure, MEP, rooms, annotations, sheets. | Construction level, narrow: walls, slabs, openings, objects, arrays and junctions. No rooms, stairs, MEP or drawings. |
| **Geometry** | Two-point lines, circular arcs and polygons. Level-relative Z. | Polyline, arc, spline and bezier paths. Profiles swept along paths. Sloping tops as planes. |
| **Build-up** | Type layers: function, enum material, thickness and conductivity. | Profile regions with materials, coursed units (bricks, blocks, studs) and joints. |
| **Junctions and details** | Joins derived from geometry; none stored. | Junctions are entities, with parametric details placed by grid and level. |
| **Materials and carbon** | An enum of 15 values. No carbon. | Library with colour, density, conductivity and kg CO₂e. Quantities and carbon panel (#117). |
| **Custom properties** | None. Unknown columns fail validation. | Free `properties` on each entity, with a mapping to IFC property sets. |
| **Validation** | `validate`, with errors and advisory warnings. | `validate --json` and design-rule checks (`oebf check`). |
| **Queries** | SQL through DuckDB, with derived length, area and bounding box. | Quantities panel in the browser. No query command. |
| **Diff and merge** | `diff` by CSV row, which misses geometry. `merge` assembles projects. | Git on per-entity files. No model diff command. |
| **Agent support** | An agent skill of 237 lines. | `OEBF-GUIDE.md` as an Agent Skill and `llms.txt` (#284), an MCP server, the AI palette and an edit benchmark (#128). |
| **Interoperability** | IFC import; IFC, glTF, DXF and PDF export; Revit round trip. | IFC import and export (Python and browser) that keep property sets and provenance. No Revit. |
| **Live editing** | The editor opens a folder through the File System Access API. | The desktop app watches the folder (#10). |

---

## 4. Measurements

### 4.1 The Terraced House in Both Formats

The OEBF example has one storey: four 290 mm cavity walls, a slab, a front door, 24 wall ties in an array, four fence posts in an array, four corner junctions with a padstone, two details, a group, an IFC mapping and a material library.

| | Files | Bytes | Tokens (bytes/4) |
|---|---|---|---|
| OEBF, excluding `OEBF-GUIDE.md`, `schema/` and `ifc/` | 37 | 28,535 | 7,134 |
| OEBF, only the content BimDown can also hold | 22 | 14,879 | 3,720 |
| BimDown, written by hand | 18 | 3,689 | 922 |

The second OEBF row leaves out details, junctions, groups, the wall-tie object and symbol, and the two coursed profiles. **Inference:** most of the difference comes from JSON's repeated keys, the `$schema` and `description` fields, and paths held apart from their elements. It does not come from the content itself.

What BimDown could not hold:

- **Junctions and details:** lost. BimDown's `build` snaps the wall ends together itself.
- **Coursed regions and the section detail:** lost. A layer is only a thickness, a material and a function.
- **Wall-tie array:** lost.
- **Fence-post array:** written out as four fixed columns.
- **Padstone:** approximated as a pad foundation, without its link to the walls.
- **Materials:** reduced to enum values. Dense block became `concrete` and PIR became `insulation`. Density and carbon were lost.
- **Fire rating, sound reduction and U-value:** lost. `fire_rating` as a CSV column fails validation.
- **The group and the IFC mapping:** lost.

### 4.2 Typical Edits

Each edit was made by hand on a copy of each format. Both copies of each edit pass their format's validator. Diff bytes are the whole `diff -u -r` output.

| Edit | OEBF files, diff bytes | BimDown files, diff bytes |
|---|---|---|
| (a) Move the east wall 600 mm east, with the door kept in place | 11 files, 7,652 B | 5 files, 3,020 B |
| (b) Insulation 75 to 100 mm | 2 files, 3,457 B | 2 files, 1,075 B |
| (c0) Add an internal partition | 5 files (4 new), 4,058 B | 4 files, 2,241 B |
| (c) Add a door to the partition | 3 files (2 new), 2,362 B | 1 file, 328 B |

- **(a)** Both formats needed the door's position along the south wall changed, because the south wall's path now starts further east. OEBF also needed:
  - the wall-tie array start;
  - two junction plane origins;
  - the padstone geometry.

  These are things BimDown does not hold.
- **(b)** In BimDown, one `type_layer.csv` row changes and every wall inherits the new thickness. In OEBF, the profile JSON and its SVG change. **The corner detail and the section detail then still describe a 290 mm wall, and neither `oebf validate` nor `oebf check` reports this (#300).** Since #300, each detail member records the profile it was drawn for (`drawn_for`), and `oebf check` reports `detail-stale` on both members of the corner detail.
- **(c)** A door in BimDown is one CSV row. In OEBF it is an opening file, an object file and two entries in `model.json`.

### 4.3 The Same IFC in Both Importers

The source was `Duplex_A_20110907.ifc` (IFC2X3, Revit 2011, 2.4 MB). buildingSMART's sample repository no longer holds it, so it was taken from the `compas-dev/compas_ifc` repository (sha256 `b347a2c8…c606ed`).

The OEBF importer first crashed on `IfcMaterialLayer.Name`, an attribute that exists only in IFC4. This was fixed in this commit with a test (`ifc-tools/tests/test_ifc_reconstruct_ifc2x3.py`), and the figures below come from the fixed importer.

| | In the IFC | BimDown kept | OEBF kept |
|---|---|---|---|
| Walls | 57 | 57, as centrelines with layered types | 57, as paths with layered profiles and top planes. Some clips on six party walls were left out, with warnings. |
| Slabs and roof | 21 + 1 | 20 slabs and 1 roof | 21 slabs and elements, plus the roof |
| Doors and windows | 14 + 24 | 14 + 22. The two roof windows were skipped, with a reason. | 14 + 24, with openings |
| Beams | 8 | 8 | 8 |
| Stairs, stringers and railings | 4 + 4 + 4 | 2 stairs (stringers folded in) and 4 railings | Dropped, with no message |
| Spaces | 21 | 21, rederived from the walls. Net areas within 5% of the IFC for all 21 (mean 0.9%). | Dropped |
| Ceilings and footings | 13 + 7 | 13 + 7 | Dropped |
| Furniture | 61 | 61, replaced by guessed library families | Dropped |
| Storeys | 4 | 4 levels | 1 storey. Elements keep their absolute heights. |
| Property sets | 1,459 | All dropped | Kept on each element, with provenance |
| Output | | 56 files, 49 kB, 3.8 s, 178 MB peak | 342 files (323 excluding `schema/` and `ifc/`), 609 kB, 2.6 s, 203 MB peak |

Both outputs pass their own validators. BimDown keeps more of the building; OEBF keeps more about each element.

### 4.4 Query, Diff and Render

- **`bimdown query`** worked on ARM64:
  - total wall length: 27.8 m for the terraced house and 337.4 m for the Duplex;
  - wall area by type: 75.06 m² gross for the terraced house;
  - doors per level: six and eight on the Duplex.

  Two faults: a thickness inherited from a type is returned as text, so `round()` fails, and doors lack the bounding-box columns that the schema lists.
- **`bimdown diff`** missed the moved walls, slab and padstone in edit (a). A test with a geometry-only change printed nothing.
- **`bimdown render`** wrote a PNG plan, and also an SVG when the file name ended in `.svg`, although its help mentions only PNG.

---

## 5. What Each Does Better

**BimDown**

- **Size:** about four times smaller on the same content, and edits two to seven times smaller.
- **Breadth:** rooms, stairs, ceilings, footings, structure, MEP, annotations and sheets.
- **IFC import:** it keeps every class, and it reports what it did with each one.
- **Derived data:**
  - room boundaries and areas;
  - join topology;
  - lengths, areas and bounding boxes, available through SQL.
- **Types:** a value is inherited or overridden by name, so a change to a type's layer reaches every wall of that type.
- **Interoperability:** a Revit round trip, and DXF and PDF output.

**OEBF**

- **Construction:**
  - junctions and details as entities;
  - coursed regions;
  - spline and bezier paths;
  - parametric arrays;
  - sloping wall tops as planes.
- **Materials:** a library with carbon and density, and quantities by material.
- **Properties:** free properties on each entity, and IFC property sets kept on import and export.
- **Precision:** one unit (metres) and no snapping on load. BimDown applies:
  - 5 cm in `build`;
  - 5 mm in the editor's joins;
  - 1 cm in room tracing.

  Its spec text gives a fourth value, 10 cm.
- **One file per entity:** no CSV row and GeoJSON feature to keep in step. Ids are unique across the bundle, not per level.
- **Evidence for agents:** a published benchmark with method, data and results (#128), a JSON validator with pointers and hints, and design-rule checks.

---

## 6. The Ideas Listed in #260

| Idea | Finding | Action |
|---|---|---|
| SQL over a bundle | Useful for agents and quantities. SQLite in Python's standard library is enough. | #303 |
| Rooms from a seed point | OEBF has no rooms. BimDown's derived areas matched the IFC closely. | #302 |
| Doors and windows by position along a wall | OEBF already does this (`path_position`). BimDown's plan-point input saves an agent the arithmetic. | #306 |
| Project-level diff and merge | A model diff that includes geometry is worth having. A three-way merge is not needed, because git merges per-entity files. | #304 |
| A packaged agent skill | Done in #284. | None |
| Folder watching | Done in the desktop app (#10). | None |
| OEBF to BimDown converter | An OEBF to BimDown export at LOD 200 would be simple, because OEBF holds more for walls, slabs and openings. It would give access to BimDown's Revit add-in, room derivation and clash checks. Not recommended until #301 shows whether BimDown is worth targeting. | None |

---

## 7. Recommendations

Adopted, with an issue each:

1. **IFC import: report what each IFC class became, and import the classes that are now dropped silently (#298).** This matters most: a user cannot tell that stairs, rooms and furniture are gone.
2. **IFC import: keep the building storeys (#299).**
3. **Design rule: warn when a detail no longer matches the profiles at its junction (#300).** This was found in edit (b).
4. **Benchmark: add BimDown as a third format to the #128 harness (#301, v0.6).** The fixture is `docs/research/bimdown-comparison/terraced-house-bimdown/`. This is the test of whether BimDown's fourfold size advantage changes accuracy, output tokens or time. **Inference:** the #128 results suggest that it may not change accuracy for a capable model, but output tokens and time are likely to fall.
5. **Spaces from a seed point, with derived boundary and areas (#302).**
6. **`oebf query`: SQL over a bundle with derived quantities, also as an MCP tool (#303).**
7. **`oebf diff`: an entity- and field-level diff that includes geometry (#304).**
8. **Wall tops attached to the underside of a slab or roof (#305).** This gives a cheaper answer for gable walls than hand-written top planes (#257). **Update 2026-12-15:** attachment to a flat or single-slope underside is implemented (`top_attach`); per-edge slopes were left for later. **Update 2026-12-22 (#338):** a Slab may carry `edge_slopes_deg`, one slope per boundary edge as BimDown's `edge_slopes`, and `top_attach` follows its ridges, hips and valleys.
9. **`oebf apply`: add an opening by a point on the wall (#306).**

Not adopted now:

- **A more compact OEBF serialisation:** not recommended before #301 gives evidence. Choices to weigh then:
  - leave out `description` and `$schema`;
  - put a path inside its element where only that element uses it;
  - accept a table form for many similar entities.

  Any of these changes the format before the 1.0 freeze.
- **A BimDown converter:** see section 6.
- **BimDown's enum materials and its CSV-per-level layout:** not adopted. Both would lose what OEBF is for.

---

## 8. Limits of This Review

- Token counts are bytes/4. `ifc-tools/bench/compare/tokens.py` counts tokens by calling `claude -p`, and was not used.
- The BimDown version of the terraced house was written by one author for this review. A BimDown expert might write it differently, eg with a different set of types.
- The NMB two-storey building was not modelled in BimDown.
- BimDown's editor and Revit add-in were read, not run.
