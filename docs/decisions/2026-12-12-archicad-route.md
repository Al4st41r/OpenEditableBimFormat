# Decision: Archicad Import and Export Go Through IFC with an Archicad Profile

**Date:** 2026-12-12
**Status:** Accepted
**Resolves:** [GitHub issue #132](https://github.com/Al4st41r/OpenEditableBimFormat/issues/132). Related: #101, #108, #125.

---

## Context

Issue #132 asks for Archicad import and export, and names two routes:

- IFC, with a mapping that suits the way Archicad writes and reads IFC.
- Archicad's own interfaces: the JSON and Python API (Archicad 24 and later), the C++ Add-On API, or GDL library parts.

OEBF already has an IFC importer and exporter in two places (Python CLI in `ifc-tools/`, browser in `viewer/src/ifc/`), an optional `ifc/mapping.json` per bundle, and round-trip records (`OEBF_Element`, `OEBF_Bundle`).

## Options Considered

### IFC with an Archicad profile

Archicad's IFC Translator reads and writes IFC4 and IFC2x3. On import it turns an `IfcWall` with an Axis and an extruded footprint into a native wall, a named `IfcMaterialLayerSet` into a composite (matched by name), `IfcPresentationLayerAssignment` into layers, `IfcBuildingStorey` into stories and `IfcClassificationReference` into its classification. On export it writes the same entities, plus the `ArchiCADProperties` set in older versions, and writes Morphs and many objects as `IfcBuildingElementProxy`.

- Works with every Archicad licence and version since IFC4 support, on any operating system.
- Runs and is tested on the server and in CI with IfcOpenShell. No Archicad licence is needed to build or test it.
- Improves the plain IFC path for every other tool at the same time.
- Limit: what the IFC Translator does not map (eg GDL parameters, renovation status, complex profiles as parametric) is lost or comes back as Morphs.

### Archicad JSON or Python API

- Needs a running, licensed Archicad on Windows or macOS. It cannot run on the server or in CI, so it cannot be tested here.
- The JSON API reads elements and properties well but creates few element types; most creation needs a C++ Add-On.
- Suits a live link (eg push OEBF properties to Archicad elements), not file exchange.

### GDL library parts

- A GDL object is an object, not a native wall or slab. Composites, junctions and wall cleaning are lost.
- Suits symbols (OEBF `Symbol` and `Object`), not the path and profile model.

## Decision

Archicad import and export go through IFC, with an Archicad profile:

- **Export:** `oebf ifc-export <bundle> -o <file.ifc> --target archicad` writes the generic IFC4 export plus presentation layers (from the element's `layer` property, else a default per class, eg `OEBF - Walls`) and references to the ARCHICAD Classification (from the element's `archicad_classification` property, else a default per class). Every export now names its `IfcMaterialLayerSet` after the profile, so Archicad can match it to a composite of the same name.
- **Import:** `oebf ifc-import` records the authoring application in `provenance.application`, reads presentation layers and classification references into properties (`layer`, `classification`, `classification_system`, `archicad_classification`) for any tool, and for an Archicad file imports an `IfcBuildingElementProxy` classified as a wall, slab, beam, column or roof as that element type.
- The properties written on import are the ones read on export, so an Archicad round trip keeps layers and classification.

The Archicad API stays open as a later live link and is not part of this decision.

## Consequences

- The workflow, the Translator settings and the known limits are in `docs/archicad.md`.
- The browser exporter and importer do not yet have the Archicad profile; that is a follow-on issue.
- Testing against files written by a real Archicad needs a sample file; the tests build Archicad-style files with IfcOpenShell.
