<!-- OEBF Format Guide v0.1.0 — 2026-10-08 -->
<!-- SPDX-License-Identifier: CC-BY-4.0 -->
<!-- Attribution: "Open Editable BIM Format (OEBF), https://github.com/Al4st41r/OpenEditableBimFormat, CC BY 4.0" -->
# OEBF Format Guide — v0.1.0

Read this before editing any file in this bundle. Every 3D element sweeps a
**Profile** along a **Path**. All geometry is computed from that relationship.

---

## Entity quick reference

| Type | File path | Required fields |
|------|-----------|-----------------|
| Path | `paths/path-{id}.json` | `id` `type:"Path"` `closed` `segments[]` |
| Profile | `profiles/profile-{id}.json` | `id` `type:"Profile"` `svg_file` `origin` `alignment` `assembly[]` |
| Element | `elements/element-{id}.json` | `id` `type:"Element"` `ifc_type` `path_id` `profile_id` `sweep_mode` `cap_start` `cap_end` `parent_group_id` |
| Object | `objects/object-{id}.json` | `id` `type:"Object"` `symbol_id` `parent_group_id`, then `host_element_id` `path_id` `path_position`, or free-standing `position{x,y,z}` |
| Opening | `openings/opening-{id}.json` | `id` `type:"Opening"` `host_element_id`, then in a wall `path_id` `path_position` `width_m` `height_m`, or in a slab `boundary_path_id` |
| Space | `spaces/space-{id}.json` | `id` `type:"Space"` `name` `storey_id` `seed{x,y}` (the boundary and areas are derived, never stored) |
| Junction | `junctions/junction-{id}.json` | `id` `type:"Junction"` `elements[]` `rule` `priority[]` (optional: `detail_id` `location` `detail_overrides` `detail_mirrored`) |
| Array | `arrays/array-{id}.json` | `id` `type:"Array"` `source_id` `path_id` `mode` `alignment` `axes[]` |
| Symbol | `symbols/symbol-{id}.json` | `id` `type:"Symbol"` `ifc_type` `parameters{}` |
| Group | `groups/group-{id}.json` | `id` `type:"Group"` `description` `ifc_type` |
| Material | `materials/library.json` | `id` `type:"Material"` `name` `category` (all materials in **one file**) |
| Grid | `grids/grid-{id}.json` | `id` `type:"Grid"` `description` `axes[]` `ifc_type` |
| Detail | `details/detail-{id}.json` | `id` `type:"Detail"` `description` `members[]` `datum` |

**Line weights (optional).** A profile may carry `lineweights` (`cut`, `seen`, `hatch`, `annotation`) and an assembly layer or a detail region may carry `outline_mm` (on a region it replaces the weight the material's category implies). Values are millimetres at print scale and must be one of 0.09, 0.13, 0.18, 0.25, 0.35, 0.5 or 0.7. Omit them to use the defaults (cut 0.35, seen 0.18, hatch 0.09, annotation 0.09). Where `cut` is omitted, the detail drawing weights each layer by its `function`: structure 0.5, finish 0.35, insulation 0.25, service 0.25, membrane 0.18. The detail review drawing, the profile editor and the detail editor draw them (a **Thin** button draws every line as a hairline without changing the data), the profile editor has pickers for both fields, and the DXF export writes each pen as a colour (1 = 0.09 mm up to 7 = 0.7 mm) for a plot style table to map; see `docs/plans/2026-11-06-lineweights.md`.

**Profile height.** A wall profile's band layers rise from the path to `height_limit_m` (metres). Without it, or at 0, they are 2.7 m tall. Give each wall of another height its own profile: the NMB example's parapet profile has `"height_limit_m": 0.66` and its upstands 0.14. An IFC import writes each wall's height here. Region layers are drawn at their own vertices and ignore it, except that a region repeating up the profile (`repeat_y_m`, below) stops at the last whole row below it.

**Regions on a slab profile aligned to a face.** On a slab profile with `"alignment": "top-face"` or `"bottom-face"` the bands stack from that face, and a region layer is measured the same way: `y` runs from the origin face into the slab (down from a top face, up from a bottom face) and `x` from the left edge of the plan width (`width`). A batten zone 50 mm deep under a top-face deck 150 mm thick runs from `y` 0.15 to 0.2. A Slab uses such a profile through two optional fields. `profile_id` names the profile; the slab is then laid up from it. Each band fills the whole outline between its depths. For a top-face profile the origin face is the slab top (`elevation_m`) and `y` runs down; for a bottom-face profile it is the underside (`elevation_m - thickness_m`) and `y` runs up. Keep `thickness_m` equal to the total of the profile's bands (validation reports a difference above 1 mm). `profile_x_axis` (`{ "x": 1, "y": 0 }`) is the plan direction of profile `x`; it is normalised on read and is world +x when absent. `x` = 0 is the outline's least projection onto that axis. The profile `width` is one typical strip, and the strip repeats across the plan at that pitch: a joist region at `x` 0.2 to 0.245 in a 0.6 m wide profile is a joist at 0.6 m centres. Each region runs along the span direction (the axis turned 90 degrees anticlockwise) between the points where the line through the middle of the region's `x` range crosses the outline, cut square. A strip whose middle line misses the outline gets no piece, and a concave outline can give more than one. Region repeat fields (`repeat_x_m` and so on) are not applied on a slab: each region is one continuous piece per strip. The 3D view, the detail drawings, the Quantities panel and both IFC exporters draw and count these pieces.

**Repeating units (optional).** A detail region may repeat one drawn unit, such as a brick or a tile. The region's vertices draw one unit. Add `repeat_x_m` or `repeat_y_m` (the pitch, in metres) with `count_x` or `count_y` (how many). `stagger_x_m` shifts every second row for a bond (half the pitch gives a half-bond). `depth_m` states the unit's size along the repeat axis and is checked against the drawing to within 1 mm. A brick 210 mm long on a 220 mm pitch leaves a 10 mm joint; a tile 90 mm deep on a 98 mm pitch leaves 8 mm. The pitch must be at least the unit's size, or `oebf validate` reports an overlap. The gap is empty. A profile region layer (`"type": "region"`) repeats too, with its own fields: its vertices draw one unit's cross-section, `depth_m` is the unit's length along the run and `repeat_x_m` its pitch along the run (give both), `repeat_y_m` repeats rows up the profile, `offset_x_m` shifts every second row along the run for a bond, and `offset_y_m` lifts the first row. `joint_material_id` names the material (eg mortar) that fills the joints between the units, for the Quantities panel; without it the joints are empty. `repeat_x_m` must be at least `depth_m` and `repeat_y_m` at least the unit's height, or `oebf validate` reports an overlap; repeat fields on a band layer are reported too, as a band ignores them. In a section the units along the run are centred on the cut; a unit wholly beyond the cut is drawn as a seen line. The example's `profiles/profile-brick-leaf-coursed.json` (a brick leaf in stretcher bond) and `profiles/profile-block-leaf-coursed.json` are drawn in `details/detail-wall-cavity-section.json`, where every second course is cut through a joint and shows the unit beyond. The main 3D model draws a repeating layer as units in courses: the first unit of the bottom row starts at the path start, every second row is shifted by `offset_x_m`, units are cut at the path ends and split at path corners, and rows go up while a whole row fits under the profile height (`height_limit_m`, else 2.7 m). Openings cut through the units and junction trims clip them like any layer. A path that is vertical, or an element swept `fixed` or `twisted`, sweeps the unit's cross-section along the whole run instead, as does a layer of more than 20,000 units.

**Classification tags (optional).** A material may carry `classification` and an assembly layer or detail region may carry `tags`, with the same six fields: `package` (groundworks, concrete, timber-frame, cladding, interiors, mep or other), `barrier` (a list from air, water, vapour, breathable), `fire_role` (firestop, cavity-barrier or fire-rated), `sequence` (a whole number from 1 to 99; 1 is installed first, and only the order matters) `shearing_layer` (site, structure, skin, services, space-plan or stuff) and `sfb` (a CI/SfB element code in brackets, such as `(21)` external walls, `(27)` roofs or `(43)` floor finishes, from CI/SfB Table 1; a whole group takes a dash, such as `(5-)`; the overlay groups by the first digit). The tags on a layer or region override the material's, field by field. The detail review view colours the drawing by them. Reaction class and rating stay in `properties.fire`.

**Carbon factors (optional).** A material may name a row of the CarbonBench material database with `carbonbench_id`, record the release with `carbonbench_version`, and say whether the row is the same product or a stand-in with `carbon_match` (`exact` or `proxy`). `node scripts/sync-carbonbench.mjs <bundle>` then copies the A1-A3 factor, its unit, the density and any biogenic factor into `properties.carbon`, so the bundle stays self-contained. A material with no match shows as no data in the carbon overlay. The detail review panel totals a detail's A1-A3 carbon from each solid's volume times its per-m3 factor; where solids overlap, the one drawn on top owns the overlap, so nothing is counted twice. The smaller solid is drawn on top unless a detail region sets `priority` (a whole number from -99 to 99; members and regions without one have 0): a higher priority is drawn over a lower one whatever its size, so a large region, such as a concrete slab with a bar cast into it, can own the overlap.

**Quantities and carbon basis.** The editor's Quantities panel (toolbar button Quantities) lists volume, area, mass and A1-A3 embodied carbon per material. It sums them from elements (profile layer area times swept length), slabs (plan area times thickness) and arrays (instance count times the symbol's parts). OEBF reports modules A1-A3 only (product stage, cradle to gate, in EN 15804 / EN 15978 terms). Later stages (A4-A5 transport and construction, B use, C end of life, D) are out of scope. Biogenic carbon (`carbon.biogenic_factor`) has its own column and is never netted off. The factor comes from `properties.embodied_carbon_kgco2e_m3` if set, else from `properties.carbon`: a per-kg factor is multiplied by the density, and a per-m2 factor cannot be used and shows as no data. The density comes from `properties.density_kg_m3`, else from `properties.carbon.density_kg_m3`. Openings are taken out of their hosts: a wall opening's box from each layer it crosses, and a slab opening's outline from each band and region piece of the slab, through its whole depth. Where two solids overlap the overlap is counted once, and a repeated (coursed) region counts its units only. Units of coursed wall layers are also counted, whole and cut (pieces, not units to buy).

```json
{
  "id": "mat-brick-common",
  "type": "Material",
  "name": "Common Brick",
  "category": "masonry",
  "properties": {
    "density_kg_m3": 1800,
    "embodied_carbon_kgco2e_m3": 430
  }
}
```

---

## Bundle layout

```
project.oebf/
├── manifest.json           — project metadata and format version
├── model.json              — entity registry and spatial hierarchy
├── OEBF-GUIDE.md           — this file
├── paths/                  — one JSON per path
├── profiles/               — one JSON + one SVG per profile
├── elements/               — one JSON per element
├── objects/                — symbol instances (doors, posts)
├── openings/               — one JSON per opening
├── spaces/                 — one JSON per space (room)
├── junctions/              — one JSON per junction
├── arrays/                 — one JSON per array
├── symbols/                — symbol type definitions
├── groups/                 — group files (or inline in model.json)
├── materials/library.json  — all materials in one file
├── grids/                  — one JSON per grid
├── details/                — one JSON per junction detail
├── schema/                 — JSON Schema for validation
└── ifc/mapping.json        — IFC class and property set mappings
```

---

## ID rules

- Lowercase kebab-case only: `wall-south-gf`, `mat-brick-common`
- IDs are **unique across all entity types** in the bundle
- File name matches entity ID: `element-wall-south-gf.json`
- Prefix convention: `path-` `profile-` `element-` `object-` `opening-`
  `junction-` `array-` `symbol-` `mat-` `grid-` `detail-` `space-`

---

## Schema declaration

Every entity file must include `"$schema"` as the first field:

```
"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/{type-lowercase}.schema.json"
```

For example, `{type-lowercase}` is `path`, `element` or `opening`. The older
`oebf://schema/0.1/{type-lowercase}` form is still valid, also mixed in one bundle.

---

## Coordinates

All coordinates in **metres**. Right-hand, Z-up: X = east, Y = north, Z = up.

---

## Path winding convention (exterior walls)

Wall profiles are swept using `binormal = cross(tangent, worldZ)`, so the
**negative-X side of the profile** (the outer leaf — brick, cladding, etc.)
appears to the **left of travel** along the path.

For the outer perimeter of a building to show the exterior face outward, paths
must traverse the perimeter **clockwise when viewed from above** (so the
exterior, on the left of travel, faces outwards):

```
N ▲
  │   ← west wall (S→N)
  │
  ┌──────────────────────┐
  │                      │ ← east wall (N→S)
  │  terraced-house.oebf │
  │                      │
  └──────────────────────┘
  → south wall (E→W)        north wall (W→E) →
```

- North wall: west → east  (increasing X)
- East wall:  north → south (decreasing Y)
- South wall: east → west  (decreasing X)
- West wall:  south → north (increasing Y)

Internal walls have no exterior face requirement — either direction is valid,
but be consistent with any associated junction trim planes.

A path with `"closed": true` is a loop. If its last segment does not end at
the first segment's start, a straight segment back to the start is implied;
it is better to write that segment. A closed wall has no end caps and no
junctions at its ends: its closing vertex is mitred like any other corner.

---

## Registration in model.json

After writing a new entity file, add its ID to `model.json`:

| Entity type | Add ID to |
|-------------|-----------|
| Element | `elements[]` **and** relevant storey `children[]` |
| Object | `objects[]` **and** relevant storey `children[]` |
| Opening | `openings[]` |
| Space | `spaces[]` |
| Junction | `junctions[]` |
| Array | `arrays[]` |
| Grid | `grids[]` |
| Detail | `details[]` |
| Assembly Group, IFC group or system | `groups[]` |

Paths, Profiles, Symbols, storey Groups, and Materials are **not registered** in
`model.json` — they are found by ID reference from the entities that use them.
An Object's `opening_id` names its Opening. An Opening hosted by a Slab (a stair well, rooflight or service opening) has `boundary_path_id` in place of the wall fields; see the worked example below. The viewer cuts each Opening through its host wall's layers and draws the door or window Object in the hole (an Object with no opening is drawn as a box over the wall), and the IFC export writes it as an `IfcDoor` or `IfcWindow` filling an `IfcOpeningElement` that cuts the wall. Both read the Opening from `openings[]`.

---

## Worked example: add an internal wall

**Step 1.** Create `paths/path-wall-internal-01.json`:

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json",
  "id": "path-wall-internal-01",
  "type": "Path",
  "description": "Internal partition — east side of hallway",
  "closed": false,
  "segments": [
    {
      "type": "line",
      "start": { "x": 1.2, "y": 0.9, "z": 0.0 },
      "end":   { "x": 1.2, "y": 4.5, "z": 0.0 }
    }
  ]
}
```

**Step 2.** Create `elements/element-wall-internal-01.json`:

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json",
  "id": "element-wall-internal-01",
  "type": "Element",
  "description": "Internal partition — east side of hallway",
  "ifc_type": "IfcWall",
  "path_id": "path-wall-internal-01",
  "profile_id": "profile-cavity-250",
  "sweep_mode": "perpendicular",
  "cap_start": "flat",
  "cap_end": "flat",
  "start_offset": 0.0,
  "end_offset": 0.0,
  "parent_group_id": "storey-gf",
  "properties": {}
}
```

How the optional sweep fields behave:
- `sweep_mode`: `perpendicular` follows the path; `fixed` keeps the first
  orientation along the whole path; `twisted` turns the profile about the path
  at `twist_per_metre` degrees per metre.
- `cap_start` / `cap_end`: `open` leaves that end uncapped. `flat` and
  `junction` are drawn with a square cap (junction ends are trimmed by the
  Junction entity afterwards). `angled` cuts the end at `cap_start_angle_deg` /
  `cap_end_angle_deg`: degrees from square, seen from above the anticlockwise
  turn from the path's outward direction at that end to the outward normal of
  the end face, which pivots on the path (between -90 and 90; absent or 0 is square).
- `start_offset` / `end_offset`: metres removed from that end of the path
  (negative values extend it). Offsets that would remove the whole path are ignored.
- `property_basis` (optional): the profile build-up that a property in `properties` was worked
  out for, keyed by the property's name:
  `"property_basis": { "u_value_W_m2K": { "width_m": 0.29, "layers": [0.102, 0.075, 0.1, 0.013] } }`.
  Record it when you work out a value that depends on the build-up, such as a U-value, with the
  profile's width and the thickness of each layer in assembly order (a region layer: its width
  across the profile), in metres. When the element's profile no longer matches the record,
  `oebf check` reports `property-stale`: work the value out again and update the record, or
  remove the record. It is not written as an IFC property.
- `top` (optional): a sloping top, for a gable, a wall under a mono-pitch roof or a raking
  parapet. `{"type": "plane", "height_at_start_m": 2.4, "height_at_end_m": 5.1}` gives the
  height in metres above the path's first and last points; the top runs straight between
  them and is level across the wall. On a path with no horizontal run (a post) the top is
  level at the start height. For any other plane give a point on it and its normal,
  in model coordinates: `{"type": "plane", "point": {"x": 0, "y": 0, "z": 2.4}, "normal":
  {"x": -0.45, "y": 0, "z": 0.89}}`. A list of planes gives a gable: the lowest plane wins at
  each point, so two planes that cross over the wall make a ridge there. When `top` is
  present it sets the wall's height and may rise above the profile's `height_limit_m`. To
  lower the eaves of a mono-pitch wall to 2.2 m, change `height_at_start_m` to 2.2.
  On a bent path (an L, or several legs) the start/end form is still a single plane through
  the path's first and last points: it does not follow each leg. For an L-shaped wall give a
  point and normal (one plane over both legs) or a list of planes.
  Any plane may carry `boundary`, a plan polygon of at least three `{"x": ..., "y": ...}`
  points in model coordinates; the plane then applies only inside it (a clip over part of
  the wall). The top at a point is the lowest of the planes that apply there. A bounded
  plane sets the top inside its boundary and may raise the wall there above the profile
  height, as an unbounded plane does; where no plane applies the wall keeps its profile
  height. At each place the path crosses the edge of a boundary, the top steps almost
  vertically.
- `top_attach` (optional): the id of a Slab or an Element above the wall, whose underside
  bounds the wall's top: `"top_attach": "slab-roof-clt"`. At load time the underside is added
  to the wall's `top` planes. The lowest plane still wins, so any `top` planes you give also
  apply.
  A flat slab's underside is level at `elevation_m` minus `thickness_m` and applies along the
  whole wall, also past the slab's edge in plan. A roof slab with `edge_slopes_deg` (see
  *Optional: a pitched roof slab* below) gives one plane per sloping edge, so a wall under it
  gets its gable, hip or valley shape with no planes written by hand.
  An element's underside is its profile's lowest point swept along its path. A level path, or
  one straight sloping line, gives one plane. A path of several legs that changes height gives
  one plane per leg, which meet on the mitre line in plan; where the path also bends in plan,
  the planes can differ from the swept underside close to the bend. A path with a vertical
  part, or that turns straight back on itself, gives no plane and a warning, and the wall
  keeps its own top or profile height. The IFC exporters clip the wall by the derived planes,
  as for `top` planes.

**Optional: a pitched roof slab.** A Slab may carry `edge_slopes_deg`: one value per segment of
its boundary path, in the same order. A number is the slope in degrees of the roof plane that
rises inwards from that edge; `null` is a gable, a vertical end with no plane. Ridges, hips and
valleys follow from the slopes. For a 10 x 6 m rectangle whose first segment is a 10 m side:

- gable roof: `"edge_slopes_deg": [35, null, 35, null]`
- hipped roof: `"edge_slopes_deg": [35, 35, 35, 35]`
- mono-pitch: `"edge_slopes_deg": [10, null, null, null]`

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json",
  "id": "slab-roof-pitched",
  "type": "Slab",
  "description": "Gable roof, 35 degrees, ridge along the long side",
  "ifc_type": "IfcRoof",
  "boundary_path_id": "path-roof-pitched",
  "thickness_m": 0.3,
  "material_id": "mat-clt",
  "elevation_m": 5.4,
  "edge_slopes_deg": [35, null, 35, null],
  "parent_group_id": "storey-ff"
}
```

`elevation_m` is the top face at the outline (the eaves line), and the roof rises above it.
`thickness_m` is measured vertically: for a build-up of thickness t square to the slope, give
t / cos(slope). The underside at the outline is at `elevation_m` minus `thickness_m`. If you add
or remove a boundary segment, add or remove its slope too. The boundary has `line` segments
only. Two neighbouring edges in one straight line need the same slope, as do two parallel edges
that meet higher up when the edge between them closes. A gable cannot meet a
sloping edge at a re-entrant (inner) corner; `oebf validate` reports these as
`edge-slopes-invalid`, and the slab is drawn flat. On an outline with a re-entrant corner the
planes that `top_attach` gives run up to 1 m past the outline (further from shallow edges
where the slopes differ, less in a narrow recess). Region layers of a slab profile (joists)
are not laid on a sloping slab; its bands are.


**Step 3.** Register in `model.json`:
- Add `"element-wall-internal-01"` to `elements[]`
- Add `"element-wall-internal-01"` to `hierarchy > storey-gf > children[]`

---

## Worked example: add a door opening

Prerequisite: the host element (`element-wall-internal-01`) and its path
(`path-wall-internal-01`) already exist. An Opening's `path_position` is metres from the
start of the path to the opening's start edge. An Object that names an opening is centred on
it; one with no `opening_id` has its centre at its own `path_position`.

**Step 1.** Create `openings/opening-d02.json`:

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json",
  "id": "opening-d02",
  "type": "Opening",
  "description": "Hallway door opening in internal partition",
  "host_element_id": "element-wall-internal-01",
  "path_id": "path-wall-internal-01",
  "path_position": 1.5,
  "width_m": 0.838,
  "height_m": 2.040,
  "sill_height_m": 0.0,
  "ifc_type": "IfcOpeningElement"
}
```

**Step 2.** Create `objects/object-door-d02.json`:

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json",
  "id": "object-door-d02",
  "type": "Object",
  "description": "Hallway door",
  "ifc_type": "IfcDoor",
  "symbol_id": "symbol-door-single-838",
  "host_element_id": "element-wall-internal-01",
  "path_id": "path-wall-internal-01",
  "path_position": 1.5,
  "opening_id": "opening-d02",
  "parameter_overrides": {},
  "parent_group_id": "storey-gf",
  "properties": {}
}
```

**Step 3.** Register in `model.json`: add `"object-door-d02"` to `objects[]`
and `storey-gf > children[]`, and add `"opening-d02"` to `openings[]`.

The `add_opening` and `add_object` commands (see *Commands*) do the three steps and the
registration in one go, and accept a plan point on the wall in place of `path_position`.

**An opening in a slab.** A stair well, rooflight or service opening is an Opening whose
`host_element_id` names a Slab. It has no `path_id`, `path_position`, `width_m`, `height_m`
or `sill_height_m`. In their place, `boundary_path_id` names a closed Path that gives the
plan outline of the opening (its `z` values are ignored). The opening goes through the full
depth of the slab, from `elevation_m` down to `elevation_m - thickness_m`. In a slab laid up
from a profile, it goes through each band and each region piece. Keep the outline inside the
slab boundary; `oebf validate` reports a host that is not a slab, a missing boundary path
and a path that is not closed. The example bundle cuts a 300 x 300 mm opening for the soil
stack through the ground floor slab:

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json",
  "id": "opening-slab-gf-soil-stack",
  "type": "Opening",
  "description": "Service opening for the soil stack through the ground floor slab",
  "host_element_id": "slab-gf",
  "boundary_path_id": "path-opening-slab-gf-soil-stack",
  "ifc_type": "IfcOpeningElement"
}
```

Its outline `paths/path-opening-slab-gf-soil-stack.json` is a closed Path of four `line`
segments, from (4.6, 7.5) to (4.9, 7.8). Register the opening in `openings[]`; the path is not
registered. The 3D view cuts the outline through the slab, the Quantities panel takes it out
of the slab, and both IFC exporters write an `IfcOpeningElement` that voids the `IfcSlab`
(read back as the same Opening on import).

---

## Worked example: add a space (room)

A Space is a room, stored as a name and a seed point on a storey. Only the id, name,
storey, seed point and optional properties are stored. The boundary, the net and gross
floor areas and the perimeter are derived from the walls each time the bundle is read;
never write them into the file.

**Step 1.** Create `spaces/space-living-gf.json` with a seed point anywhere inside the room
(plan `x` and `y` in metres, not inside a wall):

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/space.schema.json",
  "id": "space-living-gf",
  "type": "Space",
  "name": "Living Room",
  "storey_id": "storey-gf",
  "seed": { "x": 2.7, "y": 4.25 },
  "properties": {
    "number": "G01"
  }
}
```

**Step 2.** Register it in `model.json`: add `"space-living-gf"` to `spaces[]`. Do not add it to
a storey's `children[]`; `storey_id` places it.

**How the boundary is found.** The walls that bound a space are the Elements on its storey
(by `parent_group_id` or the storey's `children[]`) whose `ifc_type` starts with `IfcWall`, or
is `IfcCurtainWall`. Each wall's two faces are its path offset by the profile: the left face
`origin.x` to the left of the path, the right face the rest of the width to the right. The
room is the smallest closed outline of wall faces round the seed point (the net boundary);
the same trace over the wall paths alone gives the gross boundary. Gaps of up to 10 mm are
closed. Openings do not break the boundary, so a door does not join two rooms. In the example
the four 290 mm cavity walls on a 5.4 x 8.5 m path rectangle give a net area of 41.95 m2
(5.11 x 8.21 m) and a gross area of 45.90 m2. `oebf validate` warns when a seed point is inside
a wall (`space-seed-in-wall`) or the walls round it do not close (`space-not-enclosed`): add the
missing wall or move the seed. The editor draws each space's outline and name on its storey,
the viewer shows them too (Show spaces turns them off), the Quantities panel lists a room
schedule, and both IFC exporters write an `IfcSpace` from the derived boundary (read back as a
Space with a seed point inside its footprint, also when the room is a BRep of any shape).
A space the walls do not enclose is written with no body: its placement holds the seed point, so it
is read back too.

---

## Worked example: add wall ties (a multi-part symbol in a grid)

A Symbol can be one box (`geometry_definition: "box"`, sized by `parameters`) or several shapes
(`geometry_definition: "parts"`). Each part is a `box` or a `cylinder` with its own material.

**Mesh symbols.** A third kind, `geometry_definition: "mesh"`, holds triangles: `mesh.vertices`
(points `[x, y, z]` in metres) and `mesh.triangles` (three 0-based indices into `vertices` each,
anticlockwise seen from outside), with an optional `mesh.material_id`. The IFC importers write
one for a body that is not an extrusion or a recognised sweep (a tree, terrain, a sloping roof
slab), and the exporters write it back as an `IfcTriangulatedFaceSet` (an `IfcFacetedBrep` in
IFC2X3). `parameters` then hold `width_m`, `depth_m` and `height_m` of the mesh's bounding box. A
mesh is not editable as OEBF geometry: do not author one for a wall or a slab; draw a path and a
profile instead.
The symbol's frame has **x along the wall, y across it, z up**, with the origin at the centre of
the bottom face; a part's `offset_m` is the centre of that part. The detail editor's **Objects**
button builds a symbol from a form with a front and side preview.

**Step 1.** Create `symbols/symbol-wall-tie.json` (a 4 mm bar across the wall with a drip):

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json",
  "id": "symbol-wall-tie",
  "type": "Symbol",
  "description": "Stainless steel cavity wall tie",
  "ifc_type": "IfcMechanicalFastener",
  "geometry_definition": "parts",
  "parameters": {},
  "parts": [
    { "name": "Bar", "shape": "cylinder", "axis": "y", "radius_m": 0.002, "length_m": 0.2,
      "material_id": "mat-stainless-steel", "offset_m": { "x": 0, "y": 0, "z": 0 } },
    { "name": "Drip", "shape": "box", "size_m": { "x": 0.004, "y": 0.03, "z": 0.025 },
      "material_id": "mat-stainless-steel", "offset_m": { "x": 0, "y": 0, "z": -0.0125 } }
  ]
}
```

**Step 2.** Place it with an Object. `path_position` is the centre of the first instance along the
wall, `base_height_m` its height above the wall path, and `array` repeats it in a grid: here
6 along the wall at 900 mm and 4 rows up at 450 mm (24 ties). Symbols are found by `symbol_id`;
they are not listed in `model.json`.

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json",
  "id": "object-wall-ties-south-gf",
  "type": "Object",
  "description": "Cavity wall ties, south wall",
  "ifc_type": "IfcMechanicalFastener",
  "symbol_id": "symbol-wall-tie",
  "host_element_id": "element-wall-south-gf",
  "path_id": "path-wall-south-gf",
  "path_position": 0.45,
  "base_height_m": 0.3,
  "array": { "count_along": 6, "spacing_along_m": 0.9, "count_up": 4, "spacing_up_m": 0.45 },
  "parameter_overrides": {},
  "parent_group_id": "storey-gf",
  "properties": {}
}
```

**Step 3.** Register as for any object: add the id to `objects[]` and to `storey-gf > children[]`.
An array is limited to 500 instances. The IFC export writes one element per instance, sharing one
material set whose constituents are the parts. An Object in an opening ignores `base_height_m` and
rests on the sill.

**Free-standing objects.** A stair, a railing or a piece of furniture has no host wall. Give it
`position` in place of `host_element_id`, `path_id` and `path_position`: the centre of the bottom of
its symbol, in model coordinates (`z` is absolute, so leave out `base_height_m`). `rotation_deg`
turns it about Z, anticlockwise seen from above; at 0 the symbol's width runs along +X and its
depth along +Y. A free-standing object cannot name an `opening_id`, and its `array` repeats along
its turned width. Register it in `objects[]` and its storey's `children[]` as any other object.
The `place_object` command (see *Commands*) writes and registers one in a single step: give
`position` as `[x, y]` or `[x, y, z]` in metres (`z` left out is the storey's level) and an optional
`rotation_deg`. It also accepts `host_element_id` instead, and then does what `add_object` does.

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json",
  "id": "object-kitchen-table",
  "type": "Object",
  "description": "Kitchen table, 1200 x 800 mm",
  "ifc_type": "IfcFurniture",
  "symbol_id": "symbol-table-1200x800",
  "position": { "x": 2.4, "y": 3.1, "z": 0.0 },
  "rotation_deg": 90,
  "parameter_overrides": {},
  "parent_group_id": "storey-gf",
  "properties": {}
}
```

---

## Worked example: add a parametric array

Arrays are **always parametric**. Instance positions are computed at load time
from the path geometry and spacing parameters. No `instances` list is ever
stored in the file — the array file stays short regardless of how many
instances it produces.

**Step 1.** Create the path the instances will follow
(`paths/path-front-boundary.json`):

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json",
  "id": "path-front-boundary",
  "type": "Path",
  "description": "Front boundary line — runs west to east, 1.2 m south of south wall",
  "closed": false,
  "segments": [{
    "type": "line",
    "start": { "x": 0.0, "y": -1.2, "z": 0.0 },
    "end":   { "x": 5.4, "y": -1.2, "z": 0.0 }
  }],
  "tags": ["boundary", "external", "ground-floor"]
}
```

**Step 2.** Create the symbol being repeated
(`symbols/symbol-fence-post.json`):

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json",
  "id": "symbol-fence-post",
  "type": "Symbol",
  "description": "Timber fence post — 75 × 75 mm section, 1.2 m high",
  "ifc_type": "IfcMember",
  "ifc_predefined_type": "POST",
  "parameters": {
    "width_m":  0.075,
    "depth_m":  0.075,
    "height_m": 1.2,
    "material": "mat-timber-treated"
  },
  "geometry_definition": "box"
}
```

**Step 3.** Create the array entity
(`arrays/array-front-fence-posts.json`):

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/array.schema.json",
  "id": "array-front-fence-posts",
  "type": "Array",
  "description": "Timber fence posts at 1.8 m centres along the front boundary",
  "source_id": "symbol-fence-post",
  "path_id": "path-front-boundary",
  "mode": "spacing",
  "spacing": 1.8,
  "start_offset": 0.0,
  "end_offset": 0.0,
  "alignment": "fixed",
  "axes": ["z"],
  "offset_local": { "x": 0.0, "y": 0.0, "z": 0.0 },
  "rotation_local_deg": 0
}
```

A 5.4 m path with `spacing: 1.8` produces **4 instances** (at 0 m, 1.8 m,
3.6 m, 5.4 m). Change `spacing` to `0.9` and the same file yields 7
instances — no other edits required.

**Step 4.** Register in `model.json`: add `"array-front-fence-posts"` to
`arrays[]`.

> **Note:** `mode` choices — `"spacing"` places instances at fixed intervals;
> `"count"` distributes a fixed number evenly; `"fill"` packs as many
> instances as fit within the path length.

---

## Worked example: add a structural grid

Grids are **reference geometry only** — not physical elements. Axes are
defined inline in the Grid entity; the viewer generates display lines from
them at render time. Grid axes do not participate in the Path/Profile/sweep
system.

**Step 1.** Create `grids/grid-structural.json`:

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/grid.schema.json",
  "id": "grid-structural",
  "type": "Grid",
  "description": "Structural column grid",
  "ifc_type": "IfcGrid",
  "axes": [
    { "id": "1", "direction": "y", "offset_m": 0.0 },
    { "id": "2", "direction": "y", "offset_m": 5.4 },
    { "id": "A", "direction": "x", "offset_m": 0.0 },
    { "id": "B", "direction": "x", "offset_m": 8.5 }
  ],
  "elevations": [
    { "id": "GF", "z_m": 0.0, "description": "Ground floor" },
    { "id": "FF", "z_m": 3.0, "description": "First floor" }
  ]
}
```

**Axis direction convention:**
- `direction: "y"` — axis runs **north-south** (parallel to Y), positioned at
  the given X offset. Named with numbers: `"1"`, `"2"`.
- `direction: "x"` — axis runs **east-west** (parallel to X), positioned at
  the given Y offset. Named with letters: `"A"`, `"B"`.

**Radial grids** use two additional axis types:
- `direction: "radial"` with `angle_deg` — a line from an origin at the
  given angle (degrees from positive X, anti-clockwise). For fan/circular plans.
- `direction: "arc"` with `radius_m` — a concentric arc at the given radius
  from an origin.

`origin` is `{ "x", "y" }` and defaults to (0, 0). A junction's `location`
can name one north-south and one east-west axis, a radial axis and an arc,
or a radial axis and any other straight axis not parallel to it. Straight
axes meet as endless lines; against an arc a radial axis is a ray from its
origin. The two axes must meet at exactly one point, so two arcs, or an arc
and an axis that cuts it twice, are not allowed. A radial axis is drawn from
the centre to the outermost arc. An arc is drawn between the radial axes
about its origin, or as a full circle when they go all round or there are
none.

**Step 2.** Register in `model.json`: add `"grid-structural"` to `grids[]`.

---

## Worked example: add a custom junction geometry

Use `rule: "custom"` when a junction cannot be described by `butt`, `mitre`,
`lap`, `halving`, or `notch`. Set `custom_geometry` to the geometry filename;
the renderer uses the mesh file instead of computing the junction from trim
planes.

**Common cases:** padstones, moment connections, notched timber laps with
non-standard geometry, bespoke curtain-wall nodes.

**Step 1.** Write the junction entity
(`junctions/junction-ne-padstone.json`):

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json",
  "id": "junction-ne-padstone",
  "type": "Junction",
  "description": "Concrete padstone at NE corner",
  "elements": ["element-wall-east-gf", "element-wall-north-gf"],
  "rule": "custom",
  "priority": ["element-wall-east-gf"],
  "custom_geometry": "junction-ne-padstone-geometry.json"
}
```

**Step 2.** Write the geometry file
(`junctions/junction-ne-padstone-geometry.json`).

Geometry rules:
- `vertices[]` — world coordinates, metres, Z-up (same as all OEBF coords)
- `faces[].indices[]` — vertex indices, **counter-clockwise winding** (outward normal)
- `normals[]` — optional per-vertex normals; computed from faces if absent
- `material_id` on each face — optional; references `materials/library.json`

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction-geometry.schema.json",
  "id": "junction-ne-padstone-geometry",
  "type": "JunctionGeometry",
  "description": "400×400×100mm concrete padstone centred on NE corner (x=5.4, y=8.5)",
  "junction_id": "junction-ne-padstone",
  "vertices": [
    { "x": 5.20, "y": 8.30, "z": 0.00 },
    { "x": 5.60, "y": 8.30, "z": 0.00 },
    { "x": 5.60, "y": 8.70, "z": 0.00 },
    { "x": 5.20, "y": 8.70, "z": 0.00 },
    { "x": 5.20, "y": 8.30, "z": 0.10 },
    { "x": 5.60, "y": 8.30, "z": 0.10 },
    { "x": 5.60, "y": 8.70, "z": 0.10 },
    { "x": 5.20, "y": 8.70, "z": 0.10 }
  ],
  "faces": [
    { "indices": [0, 3, 2, 1], "material_id": "mat-dense-aggregate" },
    { "indices": [4, 5, 6, 7], "material_id": "mat-dense-aggregate" },
    { "indices": [0, 1, 5, 4], "material_id": "mat-dense-aggregate" },
    { "indices": [1, 2, 6, 5], "material_id": "mat-dense-aggregate" },
    { "indices": [2, 3, 7, 6], "material_id": "mat-dense-aggregate" },
    { "indices": [3, 0, 4, 7], "material_id": "mat-dense-aggregate" }
  ]
}
```

**Step 3.** Register in `model.json`: add `"junction-ne-padstone"` to
`junctions[]`.

**LLM authoring notes:**
- Derive vertex positions from element path endpoints and profile widths. Load
  `paths/path-{path_id}.json` for each connected element to find centreline
  start and end coordinates.
- Keep face count minimal — a simplified shape is sufficient for BIM exchange.
- Put semantic geometry notes in `description` (which vertices form which face
  cluster).
- The geometry filename **must** match `junction-{id}-geometry.json`; the
  schema enforces this pattern.

---

## Worked example: add a junction detail and use it at several junctions

A **Detail** is a reusable drawing of how elements meet (here, two cavity walls
at a corner). Draw it once, then reference it from every junction where it
applies; edit the detail and every junction that uses it follows.

A junction says *which* detail (`detail_id`) and *where* (`location`: two grid
axes and a level). The detail says *what* (members, drawn regions, parameters).

**Step 1.** Write the detail (`details/detail-corner-cavity-butt.json`):

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/detail.schema.json",
  "id": "detail-corner-cavity-butt",
  "type": "Detail",
  "description": "Plan detail: two cavity walls meeting at a butt corner, with a parameterised trim block on the exterior face",
  "condition": {
    "rule": "butt",
    "member_count": 2,
    "member_kinds": [
      "wall",
      "wall"
    ]
  },
  "members": [
    {
      "role": "through-wall",
      "kind": "wall",
      "profile_id": "profile-cavity-250",
      "drawn_for": { "width_m": 0.29, "layers": [0.102, 0.075, 0.1, 0.013] },
      "placement": {
        "offset_x_m": 0,
        "offset_y_m": 0,
        "rotation_deg": 0,
        "reference": {
          "y": "grid-y"
        }
      },
      "extent": "forward",
      "layer_ends": [
        {
          "layer": 1,
          "near_m": 0.145
        },
        {
          "layer": 2,
          "near_m": 0.043
        },
        {
          "layer": 3,
          "near_m": -0.032
        },
        {
          "layer": 4,
          "near_m": -0.145
        }
      ],
      "insertion": {
        "layer": 3,
        "at": "left-face"
      },
      "layer_units": [
        {
          "layer": 1,
          "depth_m": 0.215,
          "repeat_m": 0.225,
          "height_m": 0.065,
          "course_m": 0.075,
          "bond": "running"
        }
      ]
    },
    {
      "role": "butting-wall",
      "kind": "wall",
      "profile_id": "profile-cavity-250",
      "drawn_for": { "width_m": 0.29, "layers": [0.102, 0.075, 0.1, 0.013] },
      "placement": {
        "offset_x_m": 0,
        "offset_y_m": -0.145,
        "rotation_deg": 90,
        "reference": {
          "x": "grid-x"
        }
      },
      "extent": "backward",
      "layer_ends": [
        {
          "layer": 1,
          "near_m": 0.188
        },
        {
          "layer": 2,
          "near_m": 0.113
        },
        {
          "layer": 3,
          "near_m": 0.013
        },
        {
          "layer": 4,
          "near_m": 0.013
        }
      ],
      "insertion": {
        "layer": 3,
        "at": "left-face"
      },
      "layer_units": [
        {
          "layer": 1,
          "depth_m": 0.215,
          "repeat_m": 0.225,
          "height_m": 0.065,
          "course_m": 0.075,
          "bond": "running"
        }
      ]
    }
  ],
  "datum": {
    "kind": "storey",
    "reference": "elevation"
  },
  "plane": "plan",
  "cut_height_m": 1.0,
  "view_direction": "along_path",
  "geometry": {
    "extrusion_m": 2.7,
    "regions": [
      {
        "material_id": "mat-brick-common",
        "vertices": [
          {
            "x": 0,
            "y": 0.145
          },
          {
            "x": 0.05,
            "y": 0.145
          },
          {
            "x": 0.05,
            "y": {
              "param": "cavity_closer_width_m",
              "offset": 0.145
            }
          },
          {
            "x": 0,
            "y": {
              "param": "cavity_closer_width_m",
              "offset": 0.145
            }
          }
        ]
      }
    ]
  },
  "reference_lines": [
    {
      "id": "grid-x",
      "kind": "grid",
      "axis": "x",
      "offset_m": 0.032
    },
    {
      "id": "grid-y",
      "kind": "grid",
      "axis": "y",
      "offset_m": -0.032
    }
  ],
  "clip": {
    "x_max_m": 0.767,
    "y_min_m": -0.673
  },
  "parameters": {
    "cavity_closer_width_m": {
      "default": 0.05,
      "min": 0.03,
      "max": 0.1
    }
  },
  "tags": [
    "junction",
    "corner",
    "ground-floor"
  ]
}
```

Detail fields:
- `members[]` — the profiles that meet, at least two. `role` names a member
  (unique within the detail), `kind` is `wall`, `slab`, `beam`, `column`,
  `roof` or `other`, and `placement` positions it in the detail drawing (metres;
  `rotation_deg` is anticlockwise). **Members map to a junction's elements in
  order, primary member first** (the junction's `priority[0]`, else its first
  element). `extent` (`centred`, `forward`, `backward`) only changes how the
  editor draws the member in plan; it never changes geometry.
- `members[].length_m` — optional: how far the member is drawn in this detail,
  in metres. In a plan it is the member's length along its run (default 0.6).
  In a section it applies to a slab or roof whose profile is aligned to a face:
  the strip runs that far across the drawing from the insertion point, as
  `extent` says (`forward` runs away from it), instead of the profile's whole
  `width` about its origin. A floor that stops at 0.9 m, starting at a wall
  face at x = 0.293, is `"extent": "forward", "length_m": 0.607` with the
  placement at 0.293. `layer_ends` then trims or extends single bands at either
  end, eg a ceiling lining that stops at a downstand beam. A drawing aid only.
- `plane` — `plan` (seen from above; regions rise from the level by
  `geometry.extrusion_m`) or `section` (regions run along the primary member,
  centred on the location).
- `cut_height_m` — optional, plan details only: the height above the datum at
  which the plan is cut (1.0 is usual). What the cut passes through is drawn cut;
  what lies wholly below it (lower courses seen through the joints, a low
  upstand) is drawn as a seen line; what lies above it is left out. Without it
  the plan shows the first course cut. `oebf validate` reports it on a section
  or above `geometry.extrusion_m`. A coursed layer is drawn in plan as the
  course the cut passes through.
- `corner_bond` — optional, plan details only: `bonded` (the default) or
  `butt`. Where two members end at the detail origin (`extent` `forward` or
  `backward`) and each has a coursed layer of the same material and course
  height at the corner (a `layer_units` entry with `height_m` and `course_m`,
  or a profile region layer that repeats along and up the wall), `bonded`
  interlocks them. At a right angle it is a stretcher bond: on one course one
  leaf runs through the corner and the other stops a joint short, on the next
  the reverse. At an obtuse or acute corner (30 to 150 degrees) the units are
  cut, not special shapes: on even courses one leaf runs through and the other
  stops, both cut to the other leaf's face; on odd courses both are cut along
  the corner's bisector. At a T, where a member ends on the line of a `centred`
  member (30 to 150 degrees), the ending leaf runs into the other on odd
  courses and stops a joint short on even ones. Where two `centred` members
  cross, they take turns to run through; two coursed layers that cross but cannot
  interlock (another material or course height, or `butt`) meet straight: the
  first member's layer runs through and the other stops a joint clear of it on
  each side. In the model, two walls that cross in mid-run do the same when a
  `butt` junction names both; the wall first in its `priority` is the first. At
  an angle these units are cut to the other leaf's faces. The quantities count
  these pieces as cut units. The member whose
  `role` names the through wall, else the first, runs through on the first
  course. `butt` ends every layer straight at its
  own end (a movement joint, a cavity barrier). A member's `layer_bonds` can
  override this for single layers: a pair of coursed layers bonds only when
  both layers are `bonded`. A junction using the detail builds its coursed
  walls the same way in the model.
- `datum` — where the drawing's zero sits: `elevation` and `top` are the storey
  elevation; `bottom` is the elevation minus the thickness of the slab on that
  storey.
- `geometry.regions[]` — extra shapes (trim, membranes, fillers): a `material_id`
  and at least three `vertices` in drawing space, simple (not self-intersecting).
  Optional `priority` (a whole number, default 0) decides which solid owns an
  overlap: the higher is drawn on top in the detail editor, the 2D drawing and
  the detail 3D view, and owns the shared area in the detail's own carbon total;
  on a tie the smaller wins. Membranes are drawn on top whatever their priority.
  The building model and building quantities do not use `priority`: detail
  regions are not counted in building quantities.
- `geometry.regions[].stands_for` — optional, for a region that draws a layer, or part of a
  layer, of a profile that is not a member of the detail (eg the cavity insulation in a
  section whose members are only the two leaves):
  `{ "profile_id": "profile-cavity-250", "layer": 2, "drawn_for": { "width_m": 0.29, "layers": [0.102, 0.075, 0.1, 0.013] } }`.
  `layer` is the layer's number in that profile's `assembly`. `drawn_for` is the same record
  as a member's (below); with it, `oebf check` reports `detail-stale` when the profile no
  longer matches. Without it the region is not checked. It is a record only and does not
  change geometry.
- `members[].layer_ends[]` — optional `{ "layer": 1, "near_m": 0.1, "far_m": -0.05 }`: let that
  layer start or finish at a different point along the run (positive extends past the
  member's end, negative shortens), so a cavity wall's leaves can stop at different
  places. On a slab with `length_m` in a section, the run is across the drawing. For this use only. At a butt or mitre corner of two walls (30 to 150 degrees)
  the 3D view cuts each layer at its `near_m` end, square as the detail draws it, when
  the detail's members fit the walls and meet at the same angle; without them each
  layer meets the same layer of the other wall in nested L shapes, cut to its faces.
- `members[].drawn_for` — optional `{ "width_m": 0.29, "layers": [0.102, 0.075, 0.1, 0.013] }`:
  the member's profile as the detail was drawn for it, the profile's width and the
  thickness of each layer in assembly order (a region layer: its width across the
  profile), in metres to 0.1 mm. When you change a profile's layers, `oebf check` reports
  `detail-stale` for every detail drawn for the old build-up; check its `layer_ends`,
  placements, `clip` and regions against the new profile, then set `drawn_for` to the
  current width and layers. On save the detail editor writes a record only where there is
  none (on a member, only if its layer ends still meet the other members' layers; on a
  region's `stands_for`, always). It keeps a record that no longer matches and lists what is
  stale; its Mark as checked button records the current profiles, and that edit can be
  undone. The browser checks also report `detail-ends-loose` for a member with no
  `drawn_for` whose `layer_ends` no longer meet another member's layers.
- `members[].insertion` — optional `{ "layer": 3, "at": "left-face" }`: put the member's
  insertion point on the left face, centre or right face of that profile layer (eg the
  external face of the blockwork) instead of the profile's own origin.
- `members[].draw` — optional, default `true`. `false` makes the member a reference: it
  still stands for its element (it is matched to the junction's elements and gives the
  regions inside it their top), but its profile layers are not drawn, in 3D or in the
  drawing (the editor shows a dashed outline). Use it when the detail's regions draw the
  member's build-up themselves because they vary it locally (a step, a packer, a floor
  broken by a wall). Otherwise leave the build-up to the member and do not repeat it as
  regions, or it is drawn twice.
- `members[].layer_units[]` — optional: draw a profile layer as repeating units, eg
  `{ "layer": 1, "depth_m": 0.215, "repeat_m": 0.225, "joint_material_id": "mat-mortar" }`
  for a brick leaf (215 mm bricks on a 225 mm pitch, a 10 mm joint). The unit is as
  thick as the layer; it repeats along the wall in plan and up it in section.
  `count` and `start_m` are optional (no count fills the run); `material_id` swaps
  the unit's material. In a plan detail `height_m`, `course_m` and `bond` (`stack` or
  `running`) make the 3D view build the wall in courses, every second one offset by
  half a unit for a running bond. For this use only; the profile is unchanged.
- `members[].layer_bonds[]` — optional, plan details only:
  `{ "layer": 2, "corner_bond": "butt" }` sets how that coursed layer of the
  member meets a corner (`bonded` or `butt`), for this use only.
  Without an entry a layer takes the detail's `corner_bond`. A pair of coursed
  layers bonds only when both are `bonded`, so the brick outer leaf can bond while
  the block inner leaf butts (wall ties, movement). Unlike `corner_bond` it can
  set a layer `bonded` in a detail whose `corner_bond` is `butt`. It applies to
  layers drawn with `layer_units` (`height_m` and `course_m`) and to profile
  region layers that repeat along and up the wall.
- `members[].layer_starts[]` — optional `{ "layer": 3, "start_m": 0.1 }`: where that
  layer of the member's profile starts across its width, for this use only. Without
  an entry a layer starts where the one before it ends.
- `reference_lines[]` — optional named lines the drawing is set out from:
  `{ "kind": "grid", "axis": "x", "offset_m": 0 }` (`kind` is `grid`, `ffl`,
  `level` or `custom`; `name` overrides the label; an `x` line sits at that x,
  a `y` line at that y; `id` defaults to `<kind>-<axis>`, eg `grid-x`). Drawn only;
  never extruded. A member's `placement.reference` (`{ "x": "grid-x" }`) measures
  its insertion point from such a line, so it follows the line when it moves.
- `clip` — optional viewing box `{ "x_min_m", "x_max_m", "y_min_m", "y_max_m" }`
  (any side may be left out). The 3D view cuts the detail to it.
- `annotations[]` — optional drawing marks for the 2D view only, never extruded
  into 3D: `{ "type": "line", "points": [...], "style": "dashed" }` (an open
  line; `solid`, `dashed` or `centre`), `{ "type": "arc", "centre": {x, y},
  "radius_m": 0.05, "start_deg": 0, "end_deg": 90 }` (anticlockwise from start
  to end), `{ "type": "circle", "centre": {x, y}, "radius_m": 0.05 }`,
  `{ "type": "dimension", "from": {x, y},
  "to": {x, y}, "offset_m": 0.1 }` and `{ "type": "note", "at": {x, y},
  "text": "...", "leader_to": {x, y} }`. Coordinates are plain metres.
- `parameters{}` — named numbers with a `default` and optional `min` and `max`.
  A vertex coordinate may use one: `{ "param": "name", "scale": 1, "offset": 0.145 }`
  means `offset + scale * value`.
- `condition` — optional and **advisory only**: says where the detail is meant
  to be used (rule, member count, member kinds) so an editor can suggest
  junctions. It never applies a detail by itself.

**Drawing space.** In a `plan` detail, x runs along the primary member in its
direction of travel and y is to the **left** of travel, which is the side of the
profile's first layer (the brick leaf in the example). In a `section` detail, x
is to the right of travel and y is up, as in the profile editor.

**Step 2.** Register the detail in `model.json`: add `"detail-corner-cavity-butt"`
to `details[]`.

**Step 3.** Reference it from each junction (`junctions/junction-se-corner.json`):

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json",
  "id": "junction-se-corner",
  "type": "Junction",
  "description": "SE corner: south wall butts into east wall (east wall runs through)",
  "elements": ["element-wall-south-gf", "element-wall-east-gf"],
  "detail_id": "detail-corner-cavity-butt",
  "location": { "grid_id": "grid-structural", "axes": ["2", "A"], "level_id": "storey-gf", "level_offset_m": 0.0 },
  "detail_overrides": { "cavity_closer_width_m": 0.075 },
  "rule": "butt",
  "priority": ["element-wall-east-gf"],
  "trim_planes": [{
    "element_id": "element-wall-south-gf",
    "at_end": "end",
    "plane_normal": { "x": -1, "y": 0, "z": 0 },
    "plane_origin": { "x": 5.4, "y": 0.0, "z": 0.0 }
  }]
}
```

- `detail_id` — the detail to use.
- `location` — `axes` are two axes of a grid that meet at exactly one point,
  usually `[north-south axis, east-west axis]`, plus `level_id` (a storey) and
  an optional `level_offset_m`. Grid axis rule: `direction: "y"` runs
  north-south at `x = offset_m`; `direction: "x"` runs east-west at
  `y = offset_m`. Radial and arc axes may be named too, eg a radial axis and
  an arc (see the structural grid example). In the example grid, `["2", "B"]` is the corner at
  (5.4, 8.5). Use axes and levels, not world coordinates, so the detail stays
  attached if the grid moves.
- `detail_overrides` — values for this junction only. Every name must be a
  declared parameter and every value inside its `min`..`max`.
- `detail_mirrored` — `true` uses the detail mirrored across the primary
  member's axis, so one detail serves both hands of a corner. Omit it when false.
  It has no effect where a plan detail's members fit the two walls of a butt or
  mitre corner: the walls place the detail there, turned or reflected as the
  corner needs, so one detail already serves both hands. The detail editor
  disables the Mirrored checkbox at such a corner.
- These four fields are the only link between a junction and a detail. `rule`,
  `priority` and trim planes keep their usual meaning.

**Step 4.** Check your work with `oebf validate path/to/project.oebf` (see
Validation).

**LLM authoring notes:**
- Do not invent ids. Every `profile_id`, `material_id`, `detail_id`, grid id, axis
  id and level id must already exist in the bundle.
- Copy the example detail and change it rather than writing one from nothing.
- Add a parameter only when a junction needs to vary something, bind the
  coordinates that should change, and keep each override inside its range.
- A junction still needs its own `rule`, `priority` and trim planes: the detail
  adds drawn regions on top of the element geometry.
- Editing a detail changes every junction that references it. To change one
  junction only, use `detail_overrides` or `detail_mirrored`, or write a second
  detail.

---

## IFC export and import

IFC has no junction or detail concept, so OEBF carries them in property sets
that other IFC tools ignore and an OEBF import restores:

| Property set | On | Properties |
|--------------|----|------------|
| `OEBF_Element` | every exported element and slab | `OebfId` |
| `OEBF_Junction_<id>` | each member element of a junction | `JunctionId` `Rule` `Priority` `Elements` `DetailId` `GridId` `AxisA` `AxisB` `LevelId` `LevelOffsetM` `Mirrored` `Override_<parameter>` |
| `OEBF_Bundle` | the project | `Details` `Grids` `Levels` `Elements` `Slabs` `Openings` (slab openings) `Objects` (free-standing objects) `Symbols` (theirs) `Paths` `Profiles` `Materials` `Mapping` (JSON text) |

Importing an IFC file written by OEBF restores element ids, junctions with their
`detail_id`, `location`, overrides and mirror flag, and the detail, grid and
level data they refer to. The bundle is restored complete: the element, slab and
path files, the profiles (with their SVG) and the materials come back as they were,
and the schemas are copied in, so `oebf validate` passes on the imported bundle.
A free-standing object comes back as one `Object` with its own symbol (parts or mesh, and their
materials) and its `array`, whatever its IFC class. If another tool moved or turned it, its position
and turn are read from the IFC. A resized body is not read back, and an array whose instances were
moved one by one, added or removed keeps the array of the record, with a warning.
Georeferencing is kept both ways: the import fills `model.json` `georeference` from
`IfcMapConversion` and `IfcProjectedCRS` (IFC4, IFC4.3) or from the `ePSet_MapConversion`
and `ePSet_ProjectedCRS` property sets (IFC2X3), and from the first `IfcSite` with a
`RefLatitude` or `RefLongitude`; when the file gives no `MapUnit`, the map values are
converted from its length unit to metres. The export writes them back as IFC4 entities
(see *Georeferencing* below).
When a file is imported into a bundle that has a `map_conversion`, and its own differs,
its coordinates are moved into the bundle's frame and the bundle's `georeference` is kept.
A file with another CRS, or whose scale is more than 1% away from the bundle's, is not moved, and the
import says so. Positions follow the scale; sizes such as thickness and width do not.
IFC from other tools has no such record, so the import rebuilds what the IFC holds:
a wall's centreline comes from its "Axis" representation when it has one (a polyline gives
one segment per leg, a trimmed circle gives an arc), else from its swept solid (a footprint
extruded up, rectangular or a four-corner polyline, or a section extruded along the wall),
else from a footprint made of two parallel runs joined by straight ends (an L, a run of
several legs, or a curve, which gives an arc), converted from the file's length unit to metres.
A body that is a mapped item is read through its mapping; a boolean result is read from its
first operand, a vertical clipping plane across an end trims the path there (an end cut at
an angle gets `cap_*: "angled"`), a level clip across the top sets the wall's height, a
sloping clip across the top becomes the element's `top` (one plane per clip; a clip bounded
by a polygon whose prism runs straight up and down keeps that polygon as the plane's
`boundary`), and a box cut
out of the wall becomes an `Opening`. Any
other body (a BREP or a face set) is read from the outline of its base, or from its plan
bounding box, only when that is exact (an upright prism, or a box); a horizontal slab of that kind
becomes a `Slab` with its outline as the boundary. Otherwise the product is kept as a mesh: a
free-standing `Object` with a `mesh` `Symbol` (see *Mesh symbols* below), with the warning
"it was kept as a mesh".
A beam or column swept from a section that is not a rectangle (I, T, L, U, C, circle,
ellipse, hollow, polygon) gets a profile of `region` layers, cut into convex pieces; a
column's path runs vertically from its base. The build-up comes from the
`IfcMaterialLayerSet` as a profile (layer names, materials and thicknesses, with each
layer's function guessed from its name), else from an `IfcMaterialConstituentSet` whose
fractions are all given (one layer per constituent, its share of the thickness); and its
property sets become element properties, with an `ifc/mapping.json` that sends them back
to the same sets on export. Its quantity sets (`IfcElementQuantity`, eg `Qto_WallBaseQuantities`)
become properties too, converted to SI units, each key carrying the set and the unit
(`qto_wall_base_quantities_net_side_area_m2`); these are the source file's quantities, not
ones OEBF derived. An element with no layer set but one material (or a profile
set, a constituent set without fractions or a material list, which give their main
material) gets a one-layer profile of its thickness. Anything the IFC does not hold falls
back to a placeholder profile and material. Each `IfcBuildingStorey` becomes a storey `Group`
(`storey-<name>`, with its name and elevation `z_m`, listed in order in `model.json` `storeys`), and
each element takes the storey that contains it as `parent_group_id`. Each `IfcSite`, `IfcBuilding`,
`IfcFacility` and `IfcFacilityPart` (eg `IfcBridge`, `IfcRoadPart`) becomes a node of `model.json`
`hierarchy` (`site-<name>`, `building-<name>`, `facility-<name>`, `facility-part-<name>`, with `name`,
`ifc_type` and `global_id`), nested as in the file. An element contained directly in a site, building or
facility takes that node's id as `parent_group_id`, and a container `Group` of the same id is written; an
element under no spatial element goes to the first storey an OEBF export recorded in the file, else to
`storey-imported`. A storey an OEBF export recorded keeps its id,
and a slab with a polyline outline becomes a `Slab` with a closed boundary path.
An `IfcOpeningElement` that voids an imported wall becomes an `Opening` (position, width, height and
sill read from its box), and the `IfcDoor` or `IfcWindow` that fills it becomes an `Object` with a box
`Symbol` of its size. An `IfcOpeningElement` that voids an imported slab becomes a slab
`Opening` with a closed boundary path read from its extruded outline, and a vertical extrusion
subtracted from a slab's body by a boolean becomes one too. A door or window in no opening hangs on the wall it stands in, as an
`Object` with `base_height_m` and no `opening_id`; one that stands in no imported wall is
skipped with a warning. Stairs, stair flights, ramps, railings and furniture become free-standing
`Object`s with a box `Symbol` of their own size, turned to the product's placement (a `mesh`
`Symbol` when the body is not a box). A clip bounded by a prism that is not upright, a sloping clip that
removes the bottom, and shapes the import cannot read, are left out with a warning. Geometry edited in another tool is not read back when the OEBF record is present; the
import says when an element was moved there.

Each imported element, slab, opening and object records where it came from in
`provenance`: the source file name, and the GlobalId and class of the IFC product it
reproduces. Use it to find the entity again in the IFC; do not write or change it by hand.
Both IFC exporters write `global_id` back as the product's GlobalId, so a model that goes
IFC to OEBF to IFC keeps its GUIDs. When you copy an entity to make a new one, leave
`provenance` out of the copy: the copy is a new product. If two entities carry the same
`global_id`, only the first exported keeps it, and an arrayed object gives it to its first
instance only.

```json
"provenance": { "format": "ifc", "file": "house.ifc", "global_id": "2O2Fr$t4X7Zf8NOew3FLOH", "ifc_class": "IfcWall" }
```

An opening cut out of a wall by a boolean has no IFC product of its own, so its
`provenance` holds the format and file only.

When the IFC names the application that wrote it (`IfcApplication`), `provenance` also holds
it as `application`, eg `"Archicad 27"`. The import reads each product's presentation layer
into `properties.layer`. `oebf ifc-export --target archicad` writes `layer` back, and writes an
ARCHICAD Classification item for each element that has none in `classifications`
(`properties.archicad_classification`, else a default), so an Archicad round trip keeps both
(see `docs/archicad.md`).

### IFC attributes (optional)

An imported element, slab, object or opening may hold four reserved properties, read from
attributes of the IFC product rather than from property sets: `ifc_description` (its
Description), `ifc_object_type` (ObjectType), `ifc_tag` (Tag) and `ifc_type_name` (the Name of
its IFC type object, eg an `IfcWallType`). A space gets `ifc_object_type` and `ifc_type_name`
only: its Description is its `description`.

```json
"properties": { "ifc_description": "A solid outer wall", "ifc_object_type": "solidwall", "ifc_tag": "W-01", "ifc_type_name": "Cavity wall type", "fire_rating": "REI90" }
```

They have no entry in `ifc/mapping.json`. The exporters write them back to the same
attributes, and give the products that share an `ifc_type_name` one type object of that name.
The properties of an IFC type object's property sets are on each of its products, where a
product's own value wins.

An `Opening` read from an `IfcOpeningElement` keeps that element's property sets, source
quantities and attributes in `properties`, keyed as an element's are, and the exporters write
them back. It has no `properties` when the IFC gives none. An opening cut by a boolean has no IFC
product to read them from.

### Assemblies (optional)

An IFC product made of other products, with no body of its own (an `IfcElementAssembly`, or an
`IfcRoof` made of slabs or beams), becomes a `Group` with that `ifc_type`. Its `children` are
its parts, imported as elements, slabs or objects of their own, and any assemblies nested in
it. It keeps the product's name, `ifc_predefined_type`, attributes and property sets in
`properties`, `classifications` and `provenance`, and names its storey in `parent_group_id`:

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json",
  "id": "1aroof0000000000000000",
  "type": "Group",
  "description": "Main roof",
  "name": "Main roof",
  "ifc_type": "IfcRoof",
  "ifc_predefined_type": "GABLE_ROOF",
  "parent_group_id": "storey-ground",
  "children": ["1aroofslaba00000000001", "1aroofslabb00000000002"],
  "properties": { "imported_from_ifc": true, "ifc_tag": "R-01" },
  "provenance": { "format": "ifc", "file": "house.ifc", "global_id": "1aRoof0000000000000000", "ifc_class": "IfcRoof" }
}
```

List each assembly group in `model.json` `groups`, nested ones too; the parts stay in
`elements`, `slabs` or `objects` and in their storey. The import report lists the product as
imported as a group. The exporters write the group as a product of its `ifc_type` with no
shape, in its storey, and an `IfcRelAggregates` from it to its children. To group existing
elements into an assembly, write such a group (without `provenance`) and list it in `groups`.
A product with a body of its own (a wall written as parts) stays one element, its parts
folded into it.

### Groups and systems (optional)

An IFC group (an `IfcZone` of rooms, an `IfcDistributionSystem` or `IfcSystem` of ducts or
pipes, a plain `IfcGroup`) becomes a `Group` with that `ifc_type`. Its `children` are its
members that were imported: elements, slabs, objects, spaces, openings, assembly groups and
other groups. It has no `parent_group_id`, as a system may span storeys and its members keep
their own. It keeps the group's name, `ifc_predefined_type`, attributes (`ifc_long_name` for
LongName) and property sets in `properties`, `classifications` and `provenance`:

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json",
  "id": "1afluesystem0000000000",
  "type": "Group",
  "description": "Flue system",
  "name": "Flue system",
  "ifc_type": "IfcDistributionSystem",
  "ifc_predefined_type": "EXHAUST",
  "children": ["1aflue2000000000000000", "1aflue1000000000000000"],
  "properties": { "imported_from_ifc": true, "ifc_long_name": "Flue", "reference": "SYS-1" },
  "provenance": { "format": "ifc", "file": "house.ifc", "global_id": "1aFlueSystem0000000000", "ifc_class": "IfcDistributionSystem" }
}
```

List each group in `model.json` `groups`. The import report lists it as imported as a group,
with the number of its members kept. The exporters write it as an entity of its `ifc_type`
and an `IfcRelAssignsToGroup` to its children. To put existing elements or spaces in a zone or
system, write such a group (without `provenance`) and list it in `groups`.

### Classifications (optional)

An element, slab, object, opening, space, storey group or library material may hold
`classifications`: the classification references of the IFC object it came from
(`IfcClassificationReference`), each with any of `system` (the classification's name),
`identification` (the code), `name` and `uri` (where the item is published, eg a bSDD URI).
With a `system`, an item may also say which publication of it is meant: `system_source` (the
publisher), `system_edition`, `system_edition_date` (YYYY-MM-DD) and `system_uri`:

```json
"classifications": [
  { "system": "Uniclass 2015", "system_source": "NBS", "system_edition": "v1.33", "identification": "EF_25_10", "name": "Walls", "uri": "https://uniclass.thenbs.com/taxon/ef_25_10" },
  { "system": "CCI Construction", "identification": "BAB", "name": "External wall" }
]
```

The importers list an object's own references first, then those of its IFC type object.
In `model.json`, `hierarchy.classifications` holds those of the project, and each site,
building or facility node of the hierarchy holds its own. (`site.classifications` and
`building.classifications`, from older imports, are still exported, on the first site and
building.) On a material, `classifications` is separate from `classification`, the detail
review tags. The exporters write each item back as an `IfcClassificationReference`
(Location = `uri`) of an `IfcClassification` with the system's edition and URI, tied to its
object by an `IfcRelAssociatesClassification`, or to its `IfcMaterial` by an
`IfcExternalReferenceRelationship`. Add or edit
items by hand to classify an entity for export.

### Georeferencing (optional)

Local coordinates stay local. To say where the model sits on a map, `model.json`
may hold a `georeference` block, as IFC4's `IfcMapConversion`, `IfcProjectedCRS`
and the `IfcSite` reference point:

```json
{
  "georeference": {
    "projected_crs": { "name": "EPSG:32760", "geodetic_datum": "WGS 84", "map_projection": "UTM", "map_zone": "60S", "map_unit": "METRE" },
    "map_conversion": {
      "eastings": 729013.349,
      "northings": 9063992.685,
      "orthogonal_height": 1.3,
      "x_axis_abscissa": 0.5,
      "x_axis_ordinate": 0.866,
      "scale": 1
    },
    "site": { "latitude_deg": -8.47, "longitude_deg": 179.08, "elevation_m": 1.3 }
  }
}
```

- `map_conversion` places the local origin at (`eastings`, `northings`,
  `orthogonal_height`) in `projected_crs`, with local +X pointing along
  (`x_axis_abscissa`, `x_axis_ordinate`) in map axes (the example turns the
  model 60 degrees anticlockwise). For a local point (x, y, z), with (a, o) the
  x axis direction made unit length and s = `scale`:
  E = eastings + s(a x - o y), N = northings + s(o x + a y), H = orthogonal_height + s z.
- `eastings`, `northings` and `orthogonal_height` are in `map_unit` (default
  `METRE`); `scale` is map units per local metre (1 for a metre grid with no
  scale distortion). Defaults: `x_axis_abscissa` 1, `x_axis_ordinate` 0, `scale` 1.
- `site` is the WGS 84 reference point in decimal degrees (north and east
  positive) and its elevation in metres.
- Every part is optional; `projected_crs` needs `name` and `map_conversion`
  needs `eastings`, `northings` and `orthogonal_height`. Do not move geometry
  to apply it: a view showing two bundles together uses it to line them up. Only the
  import of a further IFC file moves coordinates, into the frame of this bundle.
- IFC export writes `IfcProjectedCRS` and `IfcMapConversion` only as a pair, and
  never invents a CRS name: without a `projected_crs` name, or with a zero-length
  x axis, neither is written and a warning is given. The `site` reference point is
  still written. `oebf validate` reports these as `georeference-no-crs` (warning:
  a `map_conversion` without a `projected_crs`) and `georeference-axis-zero`
  (error: `x_axis_abscissa` and `x_axis_ordinate` are both 0).

### Mapping to IFC classes and property sets (`ifc/mapping.json`)

`ifc/mapping.json` is optional. It says how this bundle's entities are written to IFC. Without it every entity is written with its own `ifc_type`, materials take their library `ifc_material_name` (else their `name`), and all properties go into one property set called `OEBF_Properties`.

```json
{
  "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/ifc-mapping.schema.json",
  "type": "IfcMapping",
  "description": "Wall properties go to Pset_WallCommon",
  "classes": { "IfcWall": "IfcWallStandardCase" },
  "property_sets": {
    "fire_rating": { "pset": "Pset_WallCommon", "name": "FireRating" }
  },
  "materials": { "mat-brick-common": "Facing brick" }
}
```

- `classes` changes the IFC class written for an `ifc_type`.
- `property_sets` moves a property (by its OEBF name) into the named IFC property set and property. A property that is not listed stays in `OEBF_Properties`.
- A `property_sets` entry with `quantity` (`length`, `area`, `volume`, `count`, `weight` or `time`) and `unit` (`m`, `m2`, `m3`, `kg` or `s`; none for a count) is a quantity the IFC importer read from an `IfcElementQuantity`, for example `"qto_wall_base_quantities_length_m": { "pset": "Qto_WallBaseQuantities", "name": "Length", "quantity": "length", "unit": "m" }`. The property holds the value in that unit, and export writes it back into a quantity set of that name. It is the source file's figure: do not take it as a quantity OEBF derived from the geometry, and do not edit it to match the geometry.
- An import into a bundle that already has a mapping keeps its entries and uses their keys: a property the mapping sends to a set and name comes back under that key. An OEBF export carries the mapping in `OEBF_Bundle`, and an import of that file restores it; where the two differ, the bundle's own entry wins.
- `materials` sets the IFC material name for a material id. Each id must be in the materials library, which `oebf validate` checks. It comes before the library entry's `ifc_material_name`, which comes before its `name`.

---

## Commands

Instead of writing files by hand, write a list of commands and let the tool apply them. The commands are catalogued in `spec/commands.json` (each with its parameters and an example): `add_path`, `add_element`, `set_element_profile`, `remove_element`, `add_opening`, `add_object` and `place_object`.

```json
{
  "commands": [
    { "command": "add_path", "id": "path-wall-garden", "description": "Garden wall centreline", "points": [[0, 8.5], [5.4, 8.5]] },
    { "command": "add_element", "id": "element-wall-garden", "path_id": "path-wall-garden", "profile_id": "profile-cavity-250", "description": "Garden wall" }
  ]
}
```

```bash
oebf apply path/to/project.oebf commands.json            # apply
oebf apply path/to/project.oebf commands.json --dry-run  # check only
```

The commands run on a copy of the bundle. The copy is validated, and only if it has no problem the bundle did not already have are the changes written back. If any command fails, or the result would be invalid, the bundle is left exactly as it was and the tool says why.

**By a point.** `add_opening` and `add_object` accept `point`, an `[x, y]` plan centre on the wall, instead of `path_position`; the tool projects it onto the host's path and rejects one off the wall or past its end, giving the nearest valid point. `add_object` with `opening_id` is centred on the opening.

`place_object` with `position` adds a free-standing object; on a wall, use `add_object`.

---

## Validation

Check a whole bundle against the schemas it carries and the cross-references
JSON Schema cannot express (ids that must exist, locations that must resolve,
overrides inside their range):

```bash
oebf validate path/to/project.oebf
```

It prints one line per problem (`code  path#pointer: message`) and exits 1 if
there is an error; warnings (a field the format ignores, or a check that could
not run) are listed but do not fail. Run it after every edit.

`oebf validate --json path/to/project.oebf` prints one JSON document instead, for
an agent or CI to act on:

```json
{
  "bundle": "path/to/project.oebf",
  "ok": false,
  "errors": 1,
  "warnings": 0,
  "problems": [
    {
      "code": "path-missing",
      "path": "elements/element-wall-north-gf.json",
      "pointer": "/path_id",
      "message": "path \"path-wall-north\" does not exist",
      "hint": "Use the id of a file in paths/, or create that path.",
      "severity": "error"
    }
  ]
}
```

`path` is the file, `pointer` the JSON pointer to the faulty field in it (empty
for the whole file), and `hint` says how to fix it. The codes, their severities
and hints are listed in `spec/validation-codes.json`. Common codes: `schema`, `unlisted-file`,
`missing-file`, `detail-missing`, `location-grid`, `location-axis`,
`location-parallel`, `location-axes`, `location-level`, `override-undeclared`,
`override-range`,
`profile-missing`, `material-missing`, `param-undeclared`,
`georeference-axis-zero`, `georeference-no-crs`.

`oebf check path/to/project.oebf` (the same as `oebf validate --rules`)
validates the bundle, then runs design rules. It takes `--json` and prints the
same format; it exits 1 only on an error. The rules are:

- Errors: `opening-too-wide` (the opening's `width_m` is longer than the host
  wall), `opening-outside-host` (`path_position` to `path_position + width_m`
  is not within the host wall) and `opening-too-tall` (`sill_height_m +
  height_m` is above the host profile's `height_limit_m`, or 2.7 m when it has
  none). On a wall with a `top` or `top_attach` the height is instead the
  lowest of its top at the opening's start, middle and end, measured from the
  path at the opening's middle (the profile height where no plane applies). The
  host wall runs along its path from `start_offset` to the path's length less
  `end_offset`; `path_position` is measured from the start of the path.
- Warnings: `opening-path-host` (the opening's `path_id` is not the host's
  `path_id`), `opening-overlap` (two openings in one wall overlap both along
  the path and in height; a window above a door does not), `detail-kind-missing` (a junction joins an element of a kind for
  which its detail has no member), `detail-profile-mismatch` (an element's
  profile layers differ from every member of that kind in the detail; profiles
  with identical band layers count as the same build-up), `detail-rule-mismatch`
  (the junction's rule differs from the detail's `condition.rule`),
  `detail-stale` (a detail member's `drawn_for`, or a region's
  `stands_for.drawn_for`, no longer matches its profile's width or layers, so
  the detail's `layer_ends`, placements, clip and regions may describe the old
  build-up; the message names the profile and the junctions where the detail is
  placed, and for a member also the detail and any element using the profile
  with a U-value property, and no `property_basis` entry for it, that may also
  need recalculating), `property-stale` (an element's `property_basis` entry no
  longer matches its profile, so the property's value may need recalculating),
  `detail-layer-missing` (a member's `insertion`, `layer_ends`, `layer_units`,
  `layer_bonds` or `layer_starts`, or a region's `stands_for`, names a layer
  number its profile does not have), `membrane-discontinuous` (an element that is not in the junction's `priority`
  ends there, and a membrane layer of its profile is in no other element of the
  junction and is not drawn as a region in the junction's detail) and
  `region-overlap` (two regions of one detail overlap by more than 0.01 mm²;
  a region wholly inside another is drawn on top and is exempt, as are
  regions of a membrane material, as membranes are drawn on top, and two
  regions with different `priority` values, as the higher one owns the
  shared area by design, eg a bracket that crosses the edge of a leaf).

The editor's AI palette and `oebf mcp` run the same rules when they validate:
a change that adds a rule error is refused, and rule warnings are reported.

The browser checks also run `region-member-overlap` (warning), which
`oebf check` cannot: a detail region overlaps the layers of a drawn member
(not `draw: false`) by more than 0.01 mm², with parameters at their defaults
and each member at its profile's height. Exempt: a region of a membrane
material, a region wholly inside the members, a region with a `priority`
other than 0 (members have 0), the part of a layer in the region's own
material, and a region that crosses the member's full thickness (a pipe
through a floor, a coping across a wall's drawn top).

They also run `detail-ends-loose` (warning), for a member without a
`drawn_for` record only: the end of a band layer set by `layer_ends` lies more
than 1 mm from every face of another member's drawn band layers that run square
to it, so the detail may describe an old build-up. An end is not judged where no
other member has a face parallel to it.

`oebf validate` also takes a saved archive (`.oebfz`, or the older `.oebf.zip`)
and checks it without unpacking it by hand. `oebf unpack project.oebfz [folder]`
unpacks an archive into a bundle folder, and `oebf pack project.oebf [file.oebfz]`
packs a folder into an archive. Unpacking refuses unsafe paths, links and an
archive over 200 MB once decompressed.

To answer a question about the model without reading every file, use
`oebf query path/to/project.oebf "<sql>"` (add `--json` for one JSON
document). It loads the bundle into an in-memory SQLite database, one table
per entity type (`elements`, `paths`, `profiles`, `slabs`, `openings`,
`objects`, `junctions`, `spaces`, `materials`, `storeys` and more) with the
JSON flattened (`properties.fire_rating` becomes `properties_fire_rating`;
`json_extract(json, '$...')` reads anything else), plus derived columns such
as `length_m`, `height_m`, `face_area_m2`, `area_m2`, `volume_m3`, `mass_kg`,
`carbon_kgco2e` and `storey_id`. The `quantities` table has one row per entity,
layer and material. `--schema` lists the tables and columns. The query is read
only, one statement. These figures are gross: each wall is measured alone along
its path, not trimmed at junctions. For net figures, equal to the viewer's
Quantities panel, use the `net_quantities` table (with `whole_units` and
`cut_units` for coursed wall layers: pieces in the model, not units to buy), or `net_volume_m3`,
`net_mass_kg` and `net_carbon_kgco2e` on elements, slabs, objects and arrays
(they need Node and the OEBF repository, else they are NULL). For example:
`oebf query project.oebf "SELECT storey_id, count(*) FROM openings WHERE ifc_type = 'IfcDoor' GROUP BY storey_id"`.
`oebf mcp` offers the same as its `query` tool.

To see what changed between two versions of a bundle in model terms, use
`oebf diff before.oebf after.oebf` (folders or `.oebfz` archives; add `--json`
for one JSON document). It lists the added, removed and changed entities by id
and type, each changed field as a JSON pointer with its old and new value, the
lines added and removed in SVG files, and a summary of geometry changes such as
`moved 0.6 m east` for a path, `layers 2 → 3` for a profile or
`moved 0.3 m along its path` for an opening. It exits 0 when the bundles are
the same and 1 when they differ. `oebf mcp` offers a `diff` tool that shows the
staged changes the same way before you commit them.

Run all spec tests: `cd viewer && npm test` and `cd ifc-tools && uv run pytest`
