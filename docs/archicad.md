# Archicad workflow

OEBF exchanges models with Archicad through IFC, using an Archicad profile. The decision and the options rejected are in [decisions/2026-12-12-archicad-route.md](decisions/2026-12-12-archicad-route.md) (issue #132).

## Export from OEBF to Archicad

```bash
cd ifc-tools
uv run oebf ifc-export ../example/terraced-house.oebf -o model.ifc --target archicad
```

The browser editor offers the same profile under the menu item "Export IFC for Archicad".

In Archicad, open the file with File > Open > IFC (or File > Interoperability > IFC > Merge). Choose an IFC Translator with these settings:

- Schema: IFC4. IFC2x3 also reads, but the layer set and classification links are less complete.
- Model view: Reference View or Design Transfer View.
- Keep layers: on, so each presentation layer becomes an Archicad layer. A layer that does not exist is created.
- Classification: map IFC classification references to the ARCHICAD Classification.
- Geometry: import the wall Axis and the extruded body as a native wall.

## Export from Archicad to OEBF

In Archicad, use File > Save As > IFC with an IFC4 Translator based on Reference View or Design Transfer View. Switch on "Export Axis" for walls, layers and classification, and keep the property set export on. Then:

```bash
uv run oebf ifc-import archicad-model.ifc --output archicad-model.oebf
uv run oebf validate archicad-model.oebf
```

## What maps

| Archicad | IFC | OEBF |
|---|---|---|
| Wall | `IfcWall` with Axis and extruded body | Element (`IfcWall`) on a path with a profile |
| Slab | `IfcSlab` | Slab |
| Composite structure | `IfcMaterialLayerSet`, matched by name | Profile named after the layer set; export names every layer set after its profile |
| Layer | `IfcPresentationLayerAssignment` on the Body representation | `properties.layer` |
| ARCHICAD Classification | `IfcClassificationReference` | an item in `classifications` (system `ARCHICAD Classification`) |
| Story | `IfcBuildingStorey` | Level |
| Element ID | `ArchiCADProperties` set, "Element ID" | `description`, when the product has no name |
| Property sets | `IfcPropertySet` | `properties` |
| Morph or object classified Wall, Slab, Beam, Column or Roof | `IfcBuildingElementProxy` | Element or Slab of that type (Archicad files only) |

The application that wrote the file is recorded in `provenance.application` (eg "Archicad 27"). Archicad is recognised by an `IfcApplication` naming Archicad or Graphisoft, or by an `ArchiCADProperties` set.

## What is lost

- GDL parameters of library parts. An object arrives as geometry only.
- Morphs. Archicad writes them as `IfcBuildingElementProxy`; one with no wall, slab, beam, column or roof classification is not imported as a building element.
- Complex profiles. A profile that is not a straight extrusion comes back as a Morph.
- Renovation status, favourites and Archicad-only attributes.
- Wall junction cleaning. OEBF junctions are separate entities and Archicad recalculates its own.

## Import behaviour

Each imported element gets, when the file has them:

- `properties.layer`: the presentation layer of its Body representation.
- `classifications`: every classification reference, with its system (and the system's source, edition, date and URI), code, name and URI, its own then those of its type (#322). An ARCHICAD Classification item has the system `ARCHICAD Classification`.

The export writes both back, so a round trip through Archicad keeps each element on its layer and in its classification. A property set value named `layer` takes precedence. Bundles imported before #322 hold `properties.classification`, `classification_system` and `archicad_classification` instead; the export still reads `archicad_classification`.

## Export defaults

The element's own `layer` wins. An element with an ARCHICAD Classification item in `classifications` keeps it (the generic export writes it); otherwise `properties.archicad_classification` wins. Otherwise the defaults in `ifc-tools/src/oebf/archicad.py` apply.

| IFC class | Layer | Classification |
|---|---|---|
| `IfcWall` | OEBF - Walls | Wall |
| `IfcSlab` | OEBF - Slabs | Slab |
| `IfcBeam` | OEBF - Beams | Beam |
| `IfcColumn` | OEBF - Columns | Column |
| `IfcRoof` | OEBF - Roofs | Roof |
| `IfcCovering` | OEBF - Membranes | Covering |
| `IfcDoor`, `IfcWindow` | OEBF - Openings | Door, Window |
| `IfcOpeningElement` | OEBF - Openings | none |
| Other | OEBF - Objects | Element |

The classification system is written as "ARCHICAD Classification", edition "v 2.0", source Graphisoft.

## Tests

`ifc-tools/tests/test_archicad_export.py` and `test_archicad_import.py` build Archicad-style files with IfcOpenShell. No Archicad licence is needed.

`test_archicad_real_346.py` runs both importers on files that Archicad wrote and checks that they give the same elements, types, descriptions, properties, classifications (#346) and geometry (#377). A small extract of the Schependomlaan model (Archicad 18, CC BY 4.0) is in the repository: see `ifc-tools/tests/fixtures/archicad/README.md`. To check a project file, put it in the ignored folder `ifc-tools/tests/fixtures/unlicensed/archicad/`. Never commit project files.
