# IFC import: keep classification references (#322)

Amended by `2026-12-29-ifc-classifications-354.md` (#354): the system's source, edition, date and URI are kept, materials and the project are covered, and each site and building keeps its own list on its hierarchy node.

Shared specification for both importers and both exporters. Source: `docs/research/2026-12-14-ifc-import-certification-gaps.md` (classification criterion). Expected results: `fixtures/ifc/classifications.json`, with `fixtures/ifc/classification-ifc4.ifc` and `classification-ifc2x3.ifc`.

## Where it goes

A new optional field `classifications` (array) on:

- element, slab, object, opening and space entities (`elements/`, `slabs/`, `objects/`, `openings/`, `spaces/`);
- storey groups (`groups/<id>.json`, the group written for each IfcBuildingStorey);
- `model.json` `site.classifications` (every IfcSite in the file) and `building.classifications` (every IfcBuilding, IfcFacility and IfcFacilityPart, including the IFC4.3 subtypes IfcBridge, IfcRoad, IfcRailway, IfcMarineFacility, IfcBridgePart, IfcRoadPart, IfcRailwayPart, IfcMarineFacilityPart, IfcFacilityPartCommon). The importers fold all of these into one site and one building, so their classifications are joined into one list each.

Each item is an object with at least one of these string fields (never empty strings; an empty or missing value is left out):

    { "system": "Uniclass 2015", "identification": "EF_25_10", "name": "Walls", "uri": "https://uniclass.thenbs.com/taxon/ef_25_10" }

The schemas (`spec/schema/*.schema.json`) already allow it. The field is left out when the list is empty.

## What is read

For each IFC object above, every `IfcRelAssociatesClassification` whose RelatedObjects include it, in ascending STEP id of the relationship:

- RelatingClassification an `IfcClassificationReference`: `uri` = Location (attr 0), `identification` = attr 1 (IFC4 Identification, IFC2X3 ItemReference), `name` = Name (attr 2). `system` = Name (attr 3) of the `IfcClassification` reached by following ReferencedSource (attr 3) through any parent references (at most 10 hops); none if the chain ends without one.
- RelatingClassification an `IfcClassification` (IFC4 and later only): `system` = Name (attr 3), `uri` = attr 5 (IFC4 Location, IFC4.3 Specification) when set.
- Anything else (IFC2X3 IfcClassificationNotation): skipped.
- An item with no field is skipped.

Then, for an element, slab, object, opening or space, the same for its type object (IFC4 `IsTypedBy`, IFC2X3 an `IfcRelDefinesByType` in `IsDefinedBy`; Python `ifcopenshell.util.element.get_type`, browser the `IFCRELDEFINESBYTYPE` whose RelatedObjects (attr 4) include the product, RelatingType attr 5).

An item equal in all four fields to one already in the list is dropped (the first stays). Site and building lists: the spatial elements in ascending STEP id, each contributing its items in the order above, with the same de-duplication.

The old properties `classification`, `classification_system` and `archicad_classification` are no longer written by either importer: `classifications` replaces them. `archicad_import.classification` / `ArchicadExtras` proxy-type detection (#312) is unchanged; `layer` stays a property.

Classifications are read on every IFC object an entity is written from, wherever the importer today attaches `properties` or `provenance` from one product.

## Export (both exporters)

Collect every classification item on the products written (elements, slabs, objects, openings, spaces), the storeys (from the storey group of the same id; a storey with no group has none), the IfcSite (`model.json` `site.classifications`) and the IfcBuilding (`building.classifications`). Then:

- one `IfcClassification` per distinct `system` name (Source, Edition, EditionDate `$`, Name = system; IFC4 attributes Description, Location, ReferenceTokens `$`), in order of first appearance;
- one `IfcClassificationReference` per distinct item (all four fields equal), in order of first appearance: Location = uri, Identification = identification, Name = name, ReferencedSource = its system's IfcClassification or `$`; Description and Sort `$`;
- one `IfcRelAssociatesClassification` per distinct item, RelatedObjects = every IFC object that carries it, in the order written.

Written after property sets and quantity sets. A bundle with no classifications produces no output change.

Archicad target (`--target archicad`, `{ target: 'archicad' }`): an entity whose `classifications` already holds an item whose `system` contains "archicad" (case-insensitive) is left out of the ARCHICAD Classification step (the generic step has written it). Otherwise unchanged: `properties.archicad_classification`, else the default.

## Round trip

Import an IFC, export, import again: the same `classifications` lists come back on the same products (by GlobalId), storeys, site and building, in both importers.

## Parity

Python and browser give exactly the lists in `fixtures/ifc/classifications.json` for each case.

## Not covered

Classifications on materials (IfcMaterial via IfcRelAssociatesClassification), on property definitions, and on IfcProject. The edition, date and Location of the IfcClassification itself are not kept, only its name. Separate sites and buildings are not kept apart (#326).
