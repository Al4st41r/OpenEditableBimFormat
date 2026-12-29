# Decision: Coursed Layers at Obtuse and Acute Corners Are Bonded with Cut Units

**Date:** 2026-12-14
**Status:** Accepted
**Resolves:** [GitHub issue #290](https://github.com/Al4st41r/OpenEditableBimFormat/issues/290). Follows #191, #267, #273 and #201.

---

## Context

Coursed layers (bands drawn as units with `layer_units`, and profile region layers that repeat along and up the wall) were bonded only where two walls or two plan-detail members met at a right angle. At any other angle the layers kept straight ends: nothing was drawn wrong, but the corner was not bonded.

Brickwork at an obtuse or acute corner is built with special shapes (squints and angle bricks, BS 4729) or with cut units. Modelling special shapes needs a unit shape per corner angle and a catalogue that the format does not have.

## Decision

The owner chose cut units. BS 4729 special shapes are not modelled for now.

- A corner between 30 and 150 degrees (`isBondableAngle` in `viewer/src/geometry/courseBond.js`) is bonded. A sharper corner needs slivers of units; a flatter one is usually a tessellated curve. Both keep straight layer ends.
- On even courses the leaves lap as at a right angle. The leaf that runs through on the first course runs through to the other leaf's outer face. The other leaf stops a joint short of the first leaf's inner face. Both unit ends are cut parallel to the other leaf's faces.
- On odd courses the units of both leaves are cut along the corner's bisector (the diagonal of the corner area from the inner corner to the outer corner), half a joint either side.
- At a right angle nothing changes: the leaves take turns to run through.
- The cut units are swept and drawn as they are, so the quantities, which are measured from the swept meshes, count them.

`cornerCourse` gives how a course meets the corner (`through`, `stop` or `mitre`). `cornerEndLine` gives the cut as a line across the layer. The model sweep (`sweep.js`) and the detail editor (`detail-editor/cornerBond.js`, `memberShapes.js`) both use them, so the model and the detail agree.

## Consequences

- No schema change. `corner_bond` and `layer_bonds` apply to corners of any angle in the range.
- Centred members: a centred member that a second member ends on is the through member of a T, toothed since #201. Ts at other angles and crosses of two centred members follow the extension below.
- Special shapes can be added later as an option on the bond (a unit shape per corner) without changing the stored bundles.

## Extension: Ts and Crosses (2026-12-22, #335)

[Issue #335](https://github.com/Al4st41r/OpenEditableBimFormat/issues/335) applies the same rule, cut units on alternate courses, to toothing between 30 and 150 degrees.

- **T, even courses:** the through leaf runs on. The butting leaf stops a joint short of it, cut parallel to its face.
- **T, odd courses:** the butting leaf runs to the through leaf's far face and is cut to it. The through leaf's units are cut along the butting leaf's faces, a joint clear on each side. The joint is measured square to the faces.
- **Cross of two centred members (plan details only):** the first member runs through on even courses and the second on odd courses. The units of the other member are cut round it. Every pair of coursed layers of the same material and course height interlocks. Layers of different materials are drawn as before.
- No course is cut on a bisector, because at least one leaf continues past the junction.

The cross rule applies to the detail editor and the detail's 3D view. Two walls that cross in mid-run in the model are not bonded.

## Extension: Other Layers, Details and Beds (2026-12-22, #336)

[Issue #336](https://github.com/Al4st41r/OpenEditableBimFormat/issues/336) builds the rest of a butt or mitre corner between 30 and 150 degrees as at a right angle.

- **Layers that are not coursed:** each layer meets the matching layer of the other wall. At a butt, each end is cut along the other layer's face, in the same nested L shapes as at a right angle. At a mitre, each pair is cut on the diagonal between its own inner and outer corners.
- **Layers with no match in the other wall:** the through wall fills the outer corner up to the other wall's outer face. At a mitre, both walls fill it and the trim planes cut them. A coursed layer does so on every course (#368).
- **Plan details:** a detail is placed on the walls when its members meet at the walls' angle (within 0.02 radians) and its layers lie where the walls' layers lie. Its `layer_ends`, `layer_bonds` and `layer_units` then apply in the model. A detail drawn at another angle is not placed.
- **`layer_ends` stay square:** the detail drawing cuts a layer square at `near_m`, so the model does too. At an angle, square ends cannot meet along a face. Leave `layer_ends` out to have the layers meet.
- **Beds and joint cores:** the bed under a bonded layer ends on the bisector, as in the detail drawing, so the corner is bedded once.
