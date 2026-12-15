# BimDown primer

A BimDown project is a folder of CSV and GeoJSON files. CSV holds attributes. GeoJSON holds coordinates. Units are metres, Z is up, and level elevations are absolute.

## 1. Layout

```
project_metadata.json     {"format_version": 2, "units": "m", "spatial_z": "absolute"}
global/                   level.csv, grid.csv, <x>_type.csv, type_layer.csv
lv-gf/                    one folder per level: <table>.csv (+ <table>.geojson if the table has geometry)
```

- Folder names equal level ids. Every element in `lv-gf/` has `base_level_id` = `lv-gf` (leave the column empty for the default).
- A new level needs a row in `global/level.csv` and its own folder.
- Level example: `lv-2,2,Second floor,6.0` (columns `id,number,name,elevation`).
- Every CSV starts with its header row. Column order is as in the existing file.

## 2. CSV and GeoJSON are joined by `id`

- Tables with geometry (wall, column, slab, foundation): each CSV row needs a GeoJSON feature with `properties.id` equal to the row id, and each feature needs a CSV row. A CSV without its `.geojson` fails.
- Door and window have no GeoJSON. Everything is in the CSV.
- Numeric hints live in the GeoJSON `properties`, not in CSV: `top_offset` (wall, column, foundation) and `base_offset` (wall, column, slab, foundation). Both default to 0.

## 3. Walls

`lv-gf/wall.csv`: `id,number,type_id,top_level_id` (optional: `base_level_id,material,thickness`).

```csv
w-1,South external wall,wt-cavity-290,lv-gf
```

`lv-gf/wall.geojson` feature: a two-point `LineString`, start then end, plus `top_offset`:

```json
{ "type": "Feature", "properties": { "id": "w-1", "top_offset": 2.7 },
  "geometry": { "type": "LineString", "coordinates": [[5.4, 0], [0, 0]] } }
```

- Height = `top_level` elevation + `top_offset` - base level elevation - `base_offset`. Here `lv-gf` is at 0.0, so w-1 is 2.7 m high.
- Thickness: an empty `thickness` on the wall inherits from its type. A layered type's thickness is the sum of its `type_layer` rows. The wall_type `thickness` is empty (derived) or must equal that sum. A set value on the wall overrides the type for that wall only.
- A wall with a type that does not resolve, and no own `thickness`, fails ("required field thickness is empty").
- `global/type_layer.csv`: `id,type_id,seq,function,material,thickness,conductivity,name`. One row per layer, in `seq` order (1, 2, 3 ...). `seq` 1 is the exterior face, which is the left side looking from the wall's start to its end.
- `function` is one of `core|substrate|insulation|air_gap|membrane|finish`. `conductivity` and `name` are optional.

```csv
tl-2,wt-cavity-290,2,insulation,insulation,0.075,0.022,Cavity + PIR
```

- Changing a layer row changes every wall that uses that type. To change one wall only, give it a new type.
- A new wall type is one `global/wall_type.csv` row (`id,name,description,material,thickness`; leave `thickness` empty) plus its `type_layer` rows. Use new `tl-` ids.

## 4. Doors and windows

`lv-gf/door.csv`: `id,number,host_id,position,base_offset,type_id` (optional overrides: `width,height,operation,material`; doors also `hinge_position` start|end and `swing_side` left|right).

```csv
d-1,Front door FD30,w-1,2.7,0,dt-single-900
```

- `host_id` is a wall id. `position` is the distance in metres along the host wall from the wall's START point to the CENTRE of the opening. It is not a world coordinate.
- The wall's direction therefore decides which end is which. w-1 runs from (5.4, 0) to (0, 0), so position 2.7 is x = 2.7, and a larger position moves the door toward the west.
- Moving or reversing a wall's start point moves or mirrors its openings. Change `position` if the openings must stay where they are.
- `base_offset` is the sill height above the base level (0 for a door).
- `width` and `height` come from `global/door_type.csv` (`id,name,description,material,width,height,operation`) or `global/window_type.csv` (same columns, prefix `wnt-`) unless the row sets them. Window `operation` values are different from door ones (for example `fixed`, `casement`).
- `host_x,host_y` (opening centre in world coordinates) can replace `host_id,position`, but prefer `host_id` and `position`.

## 5. Slabs

`lv-gf/slab.csv`: `id,number,function,type_id` with `function` = `floor|roof|finish`. The GeoJSON geometry is a `Polygon` with one closed ring, so the first point is repeated at the end.

```json
{ "type": "Feature", "properties": { "id": "sl-1", "base_offset": 0 },
  "geometry": { "type": "Polygon", "coordinates": [[[0, 0], [5.4, 0], [5.4, 8.5], [0, 8.5], [0, 0]]] } }
```

- Thickness comes from the type (`global/slab_type.csv`: `id,name,description,material,thickness`), or from an own `thickness`.
- The top face is at level elevation + `base_offset`. The slab body hangs down from there by its thickness.

## 6. Other tables in this project

- Column: `id,number,type_id,top_level_id`. GeoJSON `Point` with `top_offset`. Type in `column_type.csv` (`shape,size_x,size_y`).
- Foundation: `id,number,type_id`. GeoJSON `Polygon` (or `Point` or `LineString`) with `base_offset`. Type in `foundation_type.csv` (`kind` pad|strip|raft|pile_cap|pile, `width,length,thickness`).
- Grid: `global/grid.csv`, `id,number,start_x,start_y,end_x,end_y`. No GeoJSON.

## 7. Materials and properties

- `material` is an enum of exactly 15 values: `concrete`, `steel`, `wood`, `clt`, `glass`, `aluminum`, `brick`, `stone`, `gypsum`, `insulation`, `copper`, `pvc`, `ceramic`, `fiber_cement`, `composite`. Use the closest value. Free text fails.
- There are no custom properties. A CSV column that is not in the schema fails validation ("unexpected column"). Data such as fire rating, U-value of a wall or a finish colour has no column on these tables, so it cannot be stored. Use `number` or `name` only for labels, not as a data field.

## 8. Ids

- Ids are unique across the whole project (not per file). A duplicate fails.
- Prefixes: `w-` wall, `d-` door, `wn-` window, `sl-` slab, `c-` column, `f-` foundation, `gr-` grid, `lv-` level, `wt-` wall type, `tl-` type layer, `dt-` door type, `wnt-` window type, `slt-` slab type, `colt-` column type, `fdt-` foundation type.
- `number` is the human label (for example "South external wall"). References always use `id`.

## 9. Validation

The edited project is checked with `bimdown validate`. It reports, for example:

- `unexpected column "x"` (unknown column, or the header row was dropped)
- `missing required column "thickness"` or `required field ... is empty`
- `type_id "..." references non-existent id`, `host_id "..." references non-existent id`
- `width=-0.9 must be greater than 0` (sizes and layer thicknesses must be positive)
- `field "material" value "..." is not a valid enum`
- `duplicate id`
- `id "w-4" has no matching CSV row`, `missing paired GeoJSON file`
- `failed to parse GeoJSON` (invalid JSON)

## 10. Reply conventions

- Write each changed or new file in full: its complete new text, not a diff or a fragment.
- CSV files keep their header row and end with a newline. GeoJSON files are complete JSON.
- Send only the files that change or are new. Do not resend unchanged files.
- Edit the CSV and the GeoJSON of a table together, so ids stay paired.
