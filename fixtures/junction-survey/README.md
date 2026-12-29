# Junction survey fixture (#129)

`input.json` and `expected.json` pin the junction detection and survey rules; `pitched.json` pins those for pitched slabs (#371). Two implementations read them and must agree:

- `viewer/src/detail/junctionSurvey.js` (tested by `viewer/src/detail/junctionSurvey.test.js`)
- `ifc-tools/src/oebf/junction_survey.py` (tested by `ifc-tools/tests/test_junction_survey.py`)

## Rules

### Inputs

- Elements: `{ id, ifc_type, profile_id, points: [{x, y, z}] }`, where `points` is the path's polyline of segment end points (an arc counts as its chord). A slab or roof also has `elevation_m` (its top; 0 when absent) and `thickness_m`, and `points` is its boundary; it may have `boundary_path_id`, the id of its boundary path, and `edge_slopes_deg` (#338: one value per boundary edge, degrees, or null for a gable). A wall may have `top_attach`, the id of what its top is attached to. Code that builds these elements from a bundle leaves `edge_slopes_deg` out when the boundary path has a segment that is not a line.
- Profiles: `{ [id]: { width, height } }`. `height` is the profile's `height_limit_m`.
- Kinds come from `ifc_type`: `wall` (IfcWall, IfcWallStandardCase), `slab` (IfcSlab), `beam`, `column`, `roof` (IfcRoof), `other`.

### Levels

- `TOL` = 0.05 m. All plan tests are in (x, y).
- The base of a wall or column is the lowest `z` of its path. Its height is its profile's `height` when that is a number above 0, else 2.7 (the viewer's default wall height). Its top is base plus height. A sloping or attached top (`top`, `top_attach`) is not considered.
- A boundary's closing point is dropped when its x and y equal the first point's.
- A slab's (or roof's) top is `elevation_m` (0 when absent) and its bottom is top minus `thickness_m`. For a pitched slab these are the levels at the eaves (see "Pitched slabs").
- `halfWidth` is half the profile `width` (0 when unknown).

### Floor build-ups (#345)

A floor or roof is often modelled as several slabs, one per layer. A **build-up** is a set of slab-like elements that share a boundary path and stack without a gap; a wall has one junction with the whole build-up.

- `BUILDUP_GAP` = 0.001 m.
- The slabs must also have the same **effective slopes**: `edge_slopes_deg` when it gives a roof, else none. So a flat ceiling and a pitched roof on one boundary are two build-ups, and all layers of a build-up have the same rise at a plan point.
- Only slab-like candidates (rule 1 below) are grouped, `slab` and `roof` alike. One without a `boundary_path_id` is a build-up of its own. The path ids are compared, not the boundary points.
- The slabs with the same `boundary_path_id` and effective slopes are sorted by top, highest first, then by id. Going down the list, a slab joins the current build-up when `low - top(slab) <= BUILDUP_GAP`, where `low` is the lowest bottom in the build-up so far (so overlapping slabs join); otherwise it starts a new build-up.
- The **layers** are the slabs in that order. The top of the build-up is the first layer's top; its bottom is the lowest bottom of its layers. Its boundary is the first layer's.
- The **main layer** is the thickest (the first in layer order on a tie).

### Pitched slabs (#371)

A slab with `edge_slopes_deg` is a roof whose faces are those of `roofFaces` (`fixtures/roof-slopes/`), taken on the element's boundary: one line segment between each point and the next, and from the last to the first. Slopes that give no roof (`roofFaces` reports an error, which includes a list of the wrong length) leave the slab **flat**, as the viewer draws it.

The **rise** at a plan point p is that of the face nearest to p in plan (distance 0 when p is inside it; the first face on a tie): the face's plane, evaluated at p, or at the face's nearest point to p when p is outside it. It is 0 for a flat slab. A layer's top at p is its top plus the rise, and its bottom at p is that less `thickness_m`; the build-up's bottom and top at p likewise.

### Candidates

1. Upright elements: kind `wall` or `column` with at least two path points. Slab-like elements: kind `slab` or `roof` with a numeric `thickness_m` and at least three boundary points (a last point equal to the first is dropped; the boundary is closed).
2. A build-up is one slab-like candidate, whose id is the lowest of its layers' ids. Candidates are sorted by id. Every pair (A, B) with A before B is tested once, in that order. Pairs of two slab-like elements, and pairs of a column and a slab-like element, are not tested.
3. Skip the pair when an existing junction lists both elements; for a build-up, when an existing junction lists the wall and any of the layers.

### Classifying a pair

`classify(A, B)` decides at most one junction per pair; B or A may be a build-up. The first rule that applies decides:

- **Two upright elements at the same level (plan junctions).** Two upright elements are at the same level when the overlap of their height ranges `[base, top]` is at least half the smaller of their two heights. A pair at the same level that is not two walls does not meet. For two walls, `tol = TOL + max(halfWidth(A), halfWidth(B))` and the plan tests below apply, in order; when none matches, the pair does not meet.
- **Stacked (S).** Two upright elements (walls or columns) not at the same level. The lower is the one with the lower base (A on a tie); the upper the other. The gap is `base(upper) - top(lower)`; it must be from `-TOL` to `STACK_GAP` = 0.6 m (a floor zone may sit between them). They must share a run (below) with `tol = TOL + max(halfWidth(lower), halfWidth(upper))`, testing each segment of the lower against each segment of the upper; the first hit decides. Elements `[lower, upper]`, priority `[lower]`, the point the run's point with `z` = top(lower).
- **Wall and slab (section junctions).** A wall and a build-up (a single slab is a build-up of one layer), in either order. `tol = TOL + halfWidth(wall)`. Elements are always `[wall, ...layers]`, all the layers in layer order. The junction also has a **named layer**, used in the description and the type key. In order:
  - **Pitched build-ups** use the three rules below with the levels at each point, as follows. The covered samples are those of "Wall over a slab", and the covered length must be more than `TOL`.
    - **ON.** The bearing layer is the one whose top at the middle covered sample is nearest to base(wall). A sample p **meets** when `|base(wall) - top(bearing, p)|` is at most `TOL` and at most `|base(wall) - bottom(build-up, p)|`. The junction is ON when the length of the meeting samples (the sum of their parts' lengths) is more than `TOL` and at least half the covered length. The point is the middle meeting sample (index `floor(count / 2)`), `z` = top(bearing) there.
    - **UNDER.** If the wall's `top_attach` is the id of one of the layers, that layer is bearing and every covered sample meets, whatever the wall's height. Otherwise the bearing layer is the one whose bottom at the middle covered sample is nearest to top(wall), and a sample p meets when `|top(wall) - bottom(bearing, p)|` is at most `TOL` and at most `|top(wall) - top(build-up, p)|`; the same half-length rule applies. The point is the middle meeting sample, `z` = bottom(bearing) there.
    - **EDGE.** The runs are tried in the same order, and a run counts only when the build-up's height range **at the run's point** touches or overlaps the wall's; a later run may qualify when an earlier one does not. The point's `z` is the build-up's top at the run's point.
  - A flat build-up follows the three rules below as written (they are what the pitched rules give at rise 0, except that `top_attach` is not considered).
  - **ON, wall on slab.** The bearing layer is the one whose top is nearest to base(wall) (the first in layer order on a tie). `d = |base(wall) - top(bearing)|` is at most `TOL` and at most `|base(wall) - bottom(build-up)|`, and the wall's length over the boundary (below) is more than `TOL`. Priority `[bearing]`; the named layer is the bearing layer; the point is the middle covered sample, `z` = top(bearing). So a wall standing on the structure, with the screed and finish run up to it, is ON the structure.
  - **UNDER, slab on wall** (a floor or roof bearing on the wall). The bearing layer is the one whose bottom is nearest to top(wall) (the first in layer order on a tie). `d = |top(wall) - bottom(bearing)|` is at most `TOL` and at most `|top(wall) - top(build-up)|`, and the wall's length under the boundary is more than `TOL`. Priority `[bearing]`; the named layer is the bearing layer; the point is the middle covered sample, `z` = bottom(bearing). The second limit keeps a wall that runs past the floor to its finished level out of UNDER: it is EDGE.
  - **EDGE, slab edge at a wall.** The build-up's height range touches or overlaps the wall's: `bottom(build-up) <= top(wall) + TOL` and `top(build-up) >= base(wall) - TOL`. A boundary edge shares a run with a wall segment (each wall segment in path order, then each boundary edge in boundary order; the first hit decides). Priority `[wall]`; the named layer is the main layer; the point is the run's point with `z` = top(build-up).
- Anything else does not meet.

A detected junction may list a slab among its elements; `oebf validate` accepts slab ids there. Plan junctions are between walls; stacked junctions between walls or columns; section junctions (`S`, `ON`, `UNDER`, `EDGE`) are candidates for section details, plan junctions (`L`, `T`, `X`, `I`) for plan details.

### Plan tests (two walls at the same level)

- **End to end.** Take the closest pair of path end points (one end of A, one end of B). If their distance is `tol` or less:
  the outward direction of each wall is the unit vector from its meeting end towards the neighbouring point of its polyline.
  `theta` = the angle between the two outward directions, in degrees. `theta` 175 or more is `I` (a straight joint); otherwise `L`.
  The point is the intersection of the two end segments' infinite lines; when they are parallel (cross product magnitude below 1e-9), the midpoint of the two end points.
  Elements are `[A, B]`. Priority is the longer wall (polyline length; the first on a tie). `angle_deg` = `theta`, rounded to the nearest 5.
- **End on segment (T).** For each end point of B, then each end point of A, test each segment of the other wall: project the end point on the segment;
  the projection must lie on the segment, more than `tol` from both segment ends, and within `tol` of the end point.
  The first hit decides. The wall whose segment was hit is the through wall. Elements are `[through, branch]` and priority `[through]`. The point is the projection, with `z` the through wall's base level.
  `angle_deg` = the acute angle between the two segments' lines (0 to 90), rounded to the nearest 5.
- **Crossing (X).** Two segments whose interiors cross (proper intersection, both parameters strictly between 0 and 1). Elements `[A, B]`, priority the longer wall, the point the intersection, `angle_deg` the acute angle between the lines rounded to 5.
- The point's `z` is A's base level (the through wall's for T).

### Shared run

A reference segment `u` = (p0, p1) and another segment `v` = (q0, q1) share a run when:

- the acute angle between their lines is 5 degrees or less;
- with `d` the unit direction of `u` and `L` its length, `tq0 = (q0 - p0) . d` and `tq1 = (q1 - p0) . d`; `lo = max(0, min(tq0, tq1))`, `hi = min(L, max(tq0, tq1))`; the overlap `hi - lo` is more than `TOL`;
- the run's point `m = p0 + d * (lo + hi) / 2` is within `tol` of the infinite line of `v`.

For stacked junctions `u` is the lower element's segment; for slab edges `u` is the wall segment and `v` the boundary edge.

### Wall over a slab (coverage)

Each wall segment of length `len` is split into `n = max(1, ceil(len / 0.1))` equal parts; the sample of a part is its midpoint. A sample is covered when it is inside the slab boundary (even-odd rule: for each edge (pi, pj) with j the previous point, the edge counts when `(yi > y) != (yj > y)` and `x < (xj - xi) * (y - yi) / (yj - yi) + xi`) or within `tol` of a boundary edge (distance to the segment). The covered length is the sum of the covered parts' lengths. The covered samples are listed in path order; the middle one is at index `floor(count / 2)`.

### Results

1. Angles: `angle_deg` for plan junctions as above; `null` for section junctions (`S`, `ON`, `UNDER`, `EDGE`).
2. Numbers in the point are rounded to 6 decimal places.
3. Ids: `junction-<topology in lower case>-<n>`, n counting from 1 per topology in detection order, skipping ids already in use.
4. A detected junction entity is:
   `{ "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json", "id", "type": "Junction", "description", "elements", "rule": "butt", "priority", "trim_method": "none" }`.
   The description is `Detected <name> between <elements[0]> and <elements[1]>`, with ` (section detail)` added for section junctions. For a build-up of more than one layer the second element is the named layer, followed by ` in a build-up of <n> slabs` (before ` (section detail)`). Names: `L` L corner, `T` T junction, `X` crossing, `I` straight joint, `S` stacked junction, `ON` wall on slab, `UNDER` slab on wall, `EDGE` slab edge at wall.

### Type key

`<topology>:<kinds>:<profiles>:<angle>` for any junction (existing or detected):

- topology and angle come from classifying the junction's first two elements with the rules above, without the "existing junction" skip. When one of the two is slab-like, it stands for its build-up, made only of the slabs the junction lists: a junction that lists a wall and one layer is classified against that layer alone. When they do not meet, topology is `?` and the profiles are those of the two elements themselves. The angle is `-` when `angle_deg` is null or the elements do not meet.
- kinds: the kind of every element of the junction, sorted, joined with `+`.
- profiles: the profile ids of the first two elements (`-` when missing), a build-up giving its named layer's. Ordered topologies (`T`, `S`, `ON`, `UNDER`, `EDGE`) use the classified elements' order joined with `>` (through>branch, lower>upper, wall>named layer); the others are sorted and joined with `+`.

### Survey

Groups of junctions sharing a key: `{ key, topology, plane, kinds (sorted list), profiles (list, in key order), angle_deg (number, or null for '-'), junction_ids (sorted), with_detail (count with a detail_id), detail_ids (sorted, unique) }`.
`plane` is `plan` for `L`, `T`, `X`, `I`; `section` for `S`, `ON`, `UNDER`, `EDGE`; null for `?`.
Groups are sorted by number of junctions, most first, then by key.

### Labels

`typeLabel(group)`, with p1 and p2 the group's profiles and `, <angle>°` added when the angle is not null:

- `T`: `T junction: <p1> (through) and <p2>, <angle>°`; `L`: `L corner: <p1> and <p2>, <angle>°`; `X`: `Crossing: <p1> and <p2>, <angle>°`; `I`: `Straight joint: <p1> and <p2>`.
- `S`: `Stacked (section): <p2> on <p1>`.
- `ON`: `Wall on slab (section): <p1>`, then ` on <p2>` when p2 is not `-`.
- `UNDER`: `Slab on wall (section): <p1>`, then ` under <p2>` when p2 is not `-`.
- `EDGE`: `Slab edge at wall (section): <p1>`, then ` and <p2>` when p2 is not `-`.
- `?`: `Unclassified: <kinds joined with ' + '>`, then ` (<profiles other than '-', joined with ', '>)` when there are any; `no elements` when there are no kinds.
