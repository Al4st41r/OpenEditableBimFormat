# IFC import: keep Description, ObjectType, Tag and type name; type property sets (#323)

Shared specification for both importers and both exporters. Source: `docs/research/2026-12-14-ifc-import-certification-gaps.md` (object type, occurrence and properties criterion). Expected results: `fixtures/ifc/attributes.json`, with `fixtures/ifc/attributes-ifc4.ifc` and `attributes-ifc2x3.ifc`.

## IFC attributes as properties

Four reserved property keys, on element, slab, object and opening entities (and space entities, as noted):

| Key | Read from | Written to on export |
|---|---|---|
| `ifc_description` | IfcRoot.Description (attr 3) | Description |
| `ifc_object_type` | IfcObject.ObjectType (attr 4) | ObjectType |
| `ifc_tag` | IfcElement.Tag (attr 7), only on IfcElement subtypes | Tag, when the IFC class has it |
| `ifc_type_name` | Name (attr 2) of the product's type object | Name of an IfcTypeObject assigned by IfcRelDefinesByType |

- A key is written only for a non-empty string value (after trimming nothing: the value as it is). A missing, `$` or empty value leaves the key out.
- The type object is found as for classifications (#322): Python `ifcopenshell.util.element.get_type`, browser the first `IFCRELDEFINESBYTYPE` (ascending STEP id) whose RelatedObjects (attr 4) include the product, RelatingType attr 5.
- They are read on every IFC object an entity's `properties` are built from, wherever the importer today attaches property set values to an entity from one product (the same places `layer` is added).
- Precedence: these four keys win over a property set key of the same name.
- Spaces: IfcSpace Description is already the space's `description` (#302), so a space gets no `ifc_description`; it gets `ifc_object_type` and `ifc_type_name` (IfcSpace has no Tag). Space properties stay as today otherwise.
- They are not property sets: they never get an entry in `ifc/mapping.json`.

## Type property sets

The browser importer now merges the type object's property sets into the product's, as `ifcopenshell.util.element.get_psets` does (the Python importer already does this through `get_psets`):

- The type's property sets: IfcTypeObject.HasPropertySets (attr 5), each an `IFCPROPERTYSET` read as occurrence sets are (single values only).
- For each product with a type: start from the type's sets, then for each of the product's own sets, merge property by property; the occurrence's value wins.
- Quantity sets on the type are not read (as before, only the product's).

## Export (both exporters)

Where the exporter writes a product's `properties` into property sets (Python `_assign_property_set`; browser `entityPsets` / `propertySets`):

- `ifc_description`, `ifc_object_type`, `ifc_tag` and `ifc_type_name` are taken out of the properties before the sets are built, so they never go into OEBF_Properties or a mapped set, with these exceptions, which stay in OEBF_Properties under their own key so nothing is lost: `ifc_tag` when the IFC class has no Tag attribute; `ifc_type_name` when no type class exists for the product (below).
- A value that is not a string is written as text (Python `str()`; JSON booleans as `True` / `False`, as the exporters already turn values into text).
- Description: an element's `ifc_description` sets Description. A space keeps writing its `description` as today; its `ifc_description`, if a user has added one, wins.
- ObjectType and Tag: set from `ifc_object_type` and `ifc_tag`.
- Type objects: the type class is the product class's own `<Class>Type`, else its nearest supertype's (IfcWallStandardCase -> IfcWallType; IfcBuildingElementProxy -> IfcBuildingElementProxyType; IfcSpace -> IfcSpaceType; IFC4 IfcOpeningElement has none). One type object per distinct (type class, name), in order of first appearance, with a new GlobalId, Name = the name and all other attributes `$` (PredefinedType `.NOTDEFINED.` where the class has one). One `IfcRelDefinesByType` per type object, RelatedObjects = every product with that type, in the order written. No property sets on the type objects: the merged properties are already on the occurrences.
- Written after property sets, quantity sets and classifications. A bundle with none of these keys produces no output change.

## Round trip

Import an IFC, export, import again: the same four keys come back with the same values on the same products (by GlobalId), in both importers, and none of them appears in OEBF_Properties of the export (except the two exceptions above).

## Parity

Python and browser give exactly the `properties` (minus `imported_from_ifc`) and the `ifc/mapping.json` entries in `fixtures/ifc/attributes.json` for each case.

## Properties panel

The editor's properties panel groups an entity's properties under headings: the IFC attributes (the four keys) as "IFC attributes", then one heading per property set named in `ifc/mapping.json` (quantity sets included), in order of first appearance, then the rest under "Other". With no mapping and no IFC attribute keys it shows one flat list under "Properties" (the editor showed no properties list before #323; the list is read-only).

## Not covered

Attributes of storeys, site, building and the project (LongName, ObjectType). The type object's own Description, Tag, ApplicableOccurrence, ElementType and PredefinedType. Type property sets written back on the type rather than on the occurrence. Type quantity sets in the browser importer.
