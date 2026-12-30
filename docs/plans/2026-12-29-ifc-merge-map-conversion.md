# IFC merge: a later file moved into the first file's frame (#360)

Follow-up to #327 and #352. When a file is merged into a bundle that has a `georeference`, and the file's own map conversion differs, its coordinates are moved into the bundle's frame. The Python merge (`oebf ifc-import A B -o`, `--into`) and the browser importer follow the rules below. Both are checked against `fixtures/geo/merge-move.json`.

## When a file is moved

"Bundle" is what is already there, "file" the IFC file being merged. The relation is that of `viewer/src/geo/georeference.js` (`relativeTransform`): file local to map, map unit to map unit, map to bundle local.

| Case | Result |
|---|---|
| The file has no georeference, or one equal to the bundle's | Not moved, nothing reported |
| Both have a usable map conversion and the same CRS name (case-insensitive, both missing allowed), and the relative move is nothing (turn under 1e-9 rad, scale within 1e-9 of 1, shift under 1e-6 m) | Not moved, reported with `moved: false` and `reason: null` only if the georeference blocks differ |
| As above, but the move is something | Moved, reported |
| CRS names differ, a map conversion is missing or unusable, a map unit is unknown | Not moved, reported with the reason, warning |
| Relative scale outside 0.99 to 1.01 | Not moved, reported with the reason, warning: a projection's scale factor is close to 1, so one file's scale or map unit is probably wrong |

The bundle's georeference is always kept. A bundle with no `georeference` that already holds elements, slabs, objects, openings or spaces is not given the file's one; the difference is reported (`the bundle has no georeference`). A bundle that holds none of these takes the file's georeference (a first import).

## What the move does

The move is a turn of `t` about Z, a scale `k` and a shift `(dx, dy, dz)`: `x' = dx + k(x cos t - y sin t)`, `y' = dy + k(x sin t + y cos t)`, `z' = dz + k z`. Results are rounded to 6 decimals, with no negative zero. **Positions are scaled; sizes are not** (profile, thickness, width, height, sill, heights above a path, symbol and array sizes), because `k` is a map projection's scale factor, not a change in the size of the building part. A `k` that is not 1 is named in the message.

| Entity | Moved |
|---|---|
| Path | Every point of every segment (`start`, `mid`, `end`, `cp1`, `cp2`, `points`). A path used as a `boundary_path_id` (slab or slab opening) moves in plan only and keeps its z, because the slab's `elevation_m` carries the level. `z_m` of a guide plane as z |
| Slab | `elevation_m` as z (absent counts as 0). `profile_x_axis` is turned. With a `profile_id` and no `profile_x_axis`, it is written as the turned world +x |
| Element | `top` planes: `point` moved, `normal` turned, `boundary` points moved in plan. `height_at_*` kept |
| Element on a vertical path (a column) | The section lies in world axes, so the profile's region vertices are turned about the profile's `origin`: by `t` on a path that runs up, by `-t` on one that runs down. The profile gets new `width`, `height` and SVG. If other elements use the profile unturned, the turned one is a new profile. A section of band layers cannot be turned: warning |
| Object with a `position` | `position` moved, `rotation_deg` plus `t` in degrees, kept in (-180, 180] |
| Object or opening with a `path_position` | `path_position` times `k` |
| Space | `seed` moved in plan |
| Storey and container groups | `z_m`, `elevation_m` as z; the hierarchy node's `elevation` too. The made-up storey `storey-imported` stays at its height |
| Grid | `elevations[].z_m` as z. Axes: at a quarter turn an `x` or `y` axis stays one with its new `offset_m`; at any other turn it becomes a `radial` axis (`angle_deg` = `t`, plus 90 for a `y` axis, in (-180, 180]; `origin` = the moved point `(0, offset_m)` for `x`, `(offset_m, 0)` for `y`). A junction's `location` is kept: the turned axes meet at the moved grid point (#389). Radial: `angle_deg` turned, `origin` moved (absent counts as 0, 0). Arc: `origin` moved, `radius_m` times `k` |

Storeys are matched by name and elevation after the move, so two files whose origins are at different heights share a storey at the same real height.

## Products kept from the first file (#388)

A storey matched by GlobalId keeps the first file's level in its group file and in its hierarchy node.

A new opening, door or window in a wall kept from the first file takes the kept wall's `path_id`. Its centre is found on the later file's version of the path, after the move, and projected in plan onto the kept path. Its `path_position` is the distance along the kept path. `sill_height_m` and `base_height_m` are changed by the difference in path height, so the opening keeps its level, but are not less than 0. Sizes are kept. An opening beyond the end of the kept wall is written there, with a warning. One that cannot be measured keeps its numbers, with a warning. Both importers are checked against `fixtures/geo/merge-remeasure.json`.

## Report

One entry in `georeference_differs` for each file whose georeference differs. It is in `merge` of the CLI's `--json`, and in the browser importer's `report`:

```json
{ "file": "b.ifc", "georeference": {}, "moved": true, "reason": null,
  "move": { "dx_m": 1.0, "dy_m": 2.0, "dz_m": 0.5, "turn_deg": 60.0, "scale": 1.0 } }
```

`move` is null when the file was not moved. The text says that the file was moved and by how much, or that it was not moved and why.
