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
- Centred members: a centred member that a second member ends on is the through member of a T, toothed since #201. Ts at angles other than 90 degrees and a cross of two centred members are still not bonded.
- Special shapes can be added later as an option on the bond (a unit shape per corner) without changing the stored bundles.
