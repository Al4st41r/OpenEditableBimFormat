# Junction survey fixture (#129)

`input.json` and `expected.json` pin the junction detection and survey rules. Two implementations read them and must agree:

- `viewer/src/detail/junctionSurvey.js` (tested by `viewer/src/detail/junctionSurvey.test.js`)
- `ifc-tools/src/oebf/junction_survey.py` (tested by `ifc-tools/tests/test_junction_survey.py`)

## Rules

### Detection (wall-to-wall only)

1. Candidates are elements of kind `wall` (`ifc_type` IfcWall or IfcWallStandardCase) whose path has at least two points. A path is reduced to its polyline of segment end points (an arc counts as its chord).
2. Elements are sorted by id. Every pair (A, B) with A before B is tested once, in that order.
3. Skip the pair when the base levels differ: the base level is the lowest `z` of the path; they differ when the gap is more than `TOL` = 0.05 m.
4. Skip the pair when an existing junction lists both elements.
5. The tolerance for the pair is `tol = TOL + max(halfWidth(A), halfWidth(B))`, where `halfWidth` is half the profile `width` (0 when unknown). All tests are in plan (x, y).
6. The tests, in order. The first that matches decides; at most one junction per pair:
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
7. The point's `z` is A's base level (the through wall's for T). Numbers in the point are rounded to 6 decimal places.
8. Ids: `junction-<topology in lower case>-<n>`, n counting from 1 per topology in detection order, skipping ids already in use.
9. A detected junction entity is:
   `{ "$schema": "oebf://schema/0.1/junction", "id", "type": "Junction", "description": "Detected <L corner|T junction|crossing|straight joint> between <A> and <B>", "elements", "rule": "butt", "priority", "trim_method": "none" }`.

### Type key

`<topology>:<kinds>:<profiles>:<angle>` for any junction (existing or detected):

- topology and angle come from classifying the junction's first two elements with the rules above, without the "existing junction" skip. When they do not meet, topology is `?` and angle is `-`.
- kinds: the kind of every element of the junction (`wall`, `slab`, `beam`, `column`, `roof`, `other` from `ifc_type`), sorted, joined with `+`.
- profiles: the profile ids of the first two elements (`-` when missing). For `T`, `through>branch` in that order; otherwise sorted and joined with `+`.

### Survey

Groups of junctions sharing a key: `{ key, topology, kinds (sorted list), profiles (list, in key order), angle_deg (number, or null for '-'), junction_ids (sorted), with_detail (count with a detail_id), detail_ids (sorted, unique) }`.
Groups are sorted by number of junctions, most first, then by key.
