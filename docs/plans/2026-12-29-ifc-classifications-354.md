# IFC import: classifications on materials, the project and each spatial node; the system's edition and URI (#354)

Follow-up to `2026-12-19-ifc-classifications.md` (#322), whose rules stand except where this file changes them. Shared specification for both importers and both exporters. Expected results: `fixtures/ifc/classifications.json`.

## Item fields

An item may also say which publication of the system it comes from. All are non-empty strings; an empty or missing value is left out.

| Field | IFC source (the `IfcClassification` that gives `system`) |
|---|---|
| `system_source` | Source (attr 0) |
| `system_edition` | Edition (attr 1) |
| `system_edition_date` | EditionDate (attr 2): the IFC4 string as it stands; an IFC2X3 `IfcCalendarDate` (day, month, year) as `YYYY-MM-DD` |
| `system_uri` | attr 5 (IFC4 Location, IFC4.3 Specification); none in IFC2X3 |

Field order: `system`, `system_source`, `system_edition`, `system_edition_date`, `system_uri`, `identification`, `name`, `uri`. The `system_` fields are read only when `system` is, and the schemas refuse them without it. An object classified by an `IfcClassification` directly gets `system`, the `system_` fields, and `uri` = attr 5 as before.

The fields are on each item, not in one list per bundle, so two editions of one system can stand side by side, a merge of two files needs no renaming, and an entity file is complete on its own. Two items are equal when all eight fields are.

## Where classifications go

- **Project:** `model.json` `hierarchy.classifications` (the root node is the IfcProject): the first IfcProject's own items.
- **Site, building, facility, facility part:** `classifications` on that element's own hierarchy node (#326 gave each a node). The importers no longer write the joined `model.json` `site` and `building` lists. The schema still accepts them and the exporters still read them.
- **Storey:** the storey group, as before (not the node).
- **Material:** `classifications` on the material in `materials/library.json`, beside `classification` (the detail review tags), which is a different thing.
- The field is left out when the list is empty.

## Reading a material's classifications

IFC has no single relation for this, so all of these are read, together in ascending STEP id of the relationship:

| Relationship | Material | Classification |
|---|---|---|
| `IfcExternalReferenceRelationship` (IFC4 and later; the valid form) | in RelatedResourceObjects (attr 3) | RelatingReference (attr 2), when an `IfcClassificationReference` |
| `IfcMaterialClassificationRelationship` (IFC2X3, IFC4) | ClassifiedMaterial (attr 1) | each of MaterialClassifications (attr 0), in list order |
| `IfcRelAssociatesClassification` (not valid for a material, but written by some tools) | in RelatedObjects (attr 4) | RelatingClassification (attr 5) |

A classification is read as an item by the #322 rules (an `IfcClassificationNotation` is skipped). `IfcMaterial`s that become one library material (same id) contribute in ascending STEP id, without repeats. The material's type of use (layer, constituent, profile) does not matter.

When an OEBF export recorded the library (`OEBF_Bundle` `Materials`, Python importer), the IFC's list replaces that of the recorded material whose id is the slug id of the IFC material's name, or whose `ifc_material_name`, else `name`, equals it; none in the IFC leaves the record's.

## Merging a second file into a bundle

A node, the project or a material that the bundle already has keeps its items and takes the new ones, none twice, in both importers (Python `ifc_merge.py`; browser `mergeHierarchy` and the editor's material merge).

## Export (both exporters)

- One `IfcClassification` per distinct set of the five system fields: Source, Edition, EditionDate, Name, Location. `system_` fields without `system` are ignored.
- One `IfcClassificationReference` per distinct item, as before.
- Objects (the project, spatial elements, storeys, products): one `IfcRelAssociatesClassification` per item, as before. Carriers in order: the project, the spatial nodes in hierarchy order, then as before. A bundle's `site.classifications` and `building.classifications` are added to the first IfcSite and the first IfcBuilding.
- Materials: one `IfcExternalReferenceRelationship` per item (Name and Description `$`, RelatingReference the shared reference, RelatedResourceObjects every `IfcMaterial` written for a material that carries it). A material the export does not write is not classified. The relationships are written in an order that keeps each material's own list order, since the importers read a list in the order of its relationships.

Written in the same place as before. A bundle with no classifications produces no output change.

## Round trip and parity

Import, export, import gives the same lists on products, storeys, spatial nodes, project and materials, in both importers. Both give exactly the lists in the fixture file.

## Not covered

Classifications on property definitions, layer sets and other material definitions; the Description and ReferenceTokens of an `IfcClassification`; the Description and Sort of a reference.
