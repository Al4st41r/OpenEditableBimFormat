# IFC: properties of openings (#355)

Shared specification for both importers and both exporters. Extends `2026-12-19-ifc-attributes.md` (#323). Expected results: the `opening-properties-ifc4.ifc` and `opening-properties-ifc2x3.ifc` cases of `fixtures/ifc/attributes.json`.

**Decision:** an opening keeps its property sets, source quantities and attributes, as an element, slab or object does. They go in an optional `properties` object on the `Opening` entity.

## Import

- `properties` is built from the `IfcOpeningElement` by the function that builds an object's: property sets and quantity sets keyed through `ifc/mapping.json`, the Archicad layer, then the `ifc_` attribute keys, which win.
- It is written only when it has at least one key. An opening gets no `imported_from_ifc`: its `provenance` says so already.
- This applies to wall openings and slab openings. An opening made from a boolean cut has no IFC product, so it has no `properties`.
- A slab opening restored from `OEBF_Bundle`:
  - Python: the record's properties, re-keyed for this bundle's mapping, with the IFC attribute values over them, as a restored element or slab.
  - Browser: the properties rebuilt from the IFC sets and attributes replace the record's, as for every other entity in the browser importer. With none in the IFC, the restored opening has no `properties`.

## Export

- `properties` is written as an element's is: the attribute keys to Description, ObjectType and Tag, mapped keys to their property and quantity sets, the rest to `OEBF_Properties`.
- `ifc_type_name` stays in `OEBF_Properties`: IFC4 has no type class for `IfcOpeningElement`.
- A property mapped to another class's common set (`Pset_WallCommon`) follows the existing rule (#219): `Pset_OpeningElementCommon` when that set defines the name, else `OEBF_Properties`.
- An opening with no `properties` exports as before.

## Editor

The Openings fold of the Element tab lists each opening's properties, read-only, grouped as an element's are (#383).
