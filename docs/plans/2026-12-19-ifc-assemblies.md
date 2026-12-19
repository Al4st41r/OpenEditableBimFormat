# IFC import: keep assemblies as groups with their parts (#324)

Shared specification for both importers and both exporters. Source: `docs/research/2026-12-14-ifc-import-certification-gaps.md` (section 3.11, Assemblies). Expected results: `fixtures/ifc/assemblies.json`, with `fixtures/ifc/assemblies-ifc4.ifc` and `assemblies-ifc2x3.ifc`.

## What is an assembly

An assembly is an IFC product that is an IfcElement (IfcRoof, IfcElementAssembly, IfcStair, ...), has no body shape of its own, and is the whole (RelatingObject) of an IfcRelAggregates whose parts include at least one IfcElement. The certification files hold 104: IfcRoof made of slabs or beams, and IfcElementAssembly in the bridge, road, landscaping and rail models, some nested.

Not changed:

- A whole **with** a body (a wall written as parts, #202) is imported as an element and its parts stay folded into it.
- Aggregation of the spatial structure (project, site, building, storey) and of spaces.

## Bundle shape

Each assembly becomes one Group file, `groups/<id>.json`:

| Field | Value |
|---|---|
| `$schema`, `id`, `type` | `oebf://schema/0.1/group`, a fresh id, `Group` |
| `ifc_type` | The IFC class of the whole, as in the file (`IfcRoof`, `IfcElementAssembly`) |
| `name` | IfcRoot.Name, when not empty |
| `description` | Name, else the IFC class |
| `ifc_predefined_type` | PredefinedType (IFC2X3 IfcRoof: ShapeType), left out when `$`, NOTDEFINED or USERDEFINED |
| `parent_group_id` | The storey group the whole is in (found as for an element: its container, else up the aggregation) |
| `children` | The ids of the imported parts (element, slab or object ids) and of nested assembly groups, in the order of the IfcRelAggregates RelatedObjects (several relations: ascending STEP id) |
| `properties` | `imported_from_ifc: true`, the whole's property sets as for an element (Python `rebuilt.properties`; browser as for elements), and the `ifc_description`, `ifc_object_type`, `ifc_tag` and `ifc_type_name` keys (#323) |
| `classifications` | As for an element (#322), when there are any |
| `provenance` | As for an element (#287): format, file, global_id, ifc_class, application |

- The id: the `OebfId` an OEBF export recorded (OEBF_Element pset), else the importer's usual id from the GlobalId, made unique against every other id in the bundle (elements, slabs, objects, storey groups).
- `model.json` lists every assembly group in `groups` (nested ones too), parents before their nested groups. The grid frame generator already lists its frame group there.
- A part that was skipped (no readable shape) is not a child. An assembly with no imported part and no nested group is still written (children empty), so its GlobalId and name are kept.
- Parts keep `parent_group_id` set to their storey, as now. The parts' own entity files are unchanged; the group lists them.
- A part is in at most one assembly (IFC allows one Decomposes relation).

## Import report

- Each assembly is reported as **imported**, kind `group`, with its group id (Python `report.imported(entity, "group", id)`; browser the same outcome shape as the other kinds). It is no longer folded or skipped.
- Its parts are reported as before (imported as their own kind).

## Browser importer: IfcRoof

- An IfcRoof that is the whole of an IfcRelAggregates with element parts and has no body of its own is no longer imported as a slab. It becomes an assembly group. Building-Architecture then has three slabs for its three IfcSlab, not four.
- An IfcRoof with a body of its own is imported as before.

## Export (both exporters)

For each id in `model.json` `groups` whose group file has an `ifc_type` that is an IfcElement subclass in the target schema (else IfcElementAssembly):

- Write one product of that class: GlobalId from `provenance.global_id` when valid (else a new one), Name `name`, Description `properties.ifc_description`, ObjectType, Tag, PredefinedType from `ifc_predefined_type` when it is a value of the class's enumeration in the target schema (IFC2X3 IfcRoof: ShapeType; IFC2X3 IfcElementAssembly needs AssemblyPlace and PredefinedType: NOTDEFINED when there is none). No representation. Placement: at the origin of its storey (an IfcLocalPlacement relative to the storey's placement, or the world when the exporter places storeys there).
- Contain it in the storey `parent_group_id` names (IfcRelContainedInSpatialStructure), else in the storey of its first child, else the default storey.
- One IfcRelAggregates with the whole as RelatingObject and the IFC products of its children (parts and nested assembly products) as RelatedObjects, in `children` order. Children that were not exported are left out; no relation is written when none are left.
- Parts of an assembly should not also be in IfcRelContainedInSpatialStructure (an IFC rule: an element is either aggregated or contained). Remove them from their storey containment (`ifcopenshell.api.aggregate.assign_object` does this). On re-import, the storey of a part is found up the aggregation, so it stays on its storey.
- Write the group's classifications as for a storey group or an element, and its property sets as for an element. Add the `OEBF_Element` property set with `OebfId` = the group id, so an OEBF re-import gets the same id.
- A storey group (`ifc_type` IfcBuildingStorey) is never exported this way.

The grid frame generator's frame group (IfcElementAssembly, listed in `groups`) is now exported as an IfcElementAssembly of its members.

## Validation

`oebf validate` (and the editor's `aiValidate.js`, which mirrors it):

- An id `model.json` `groups` lists with no `groups/<id>.json`: `missing-file`.
- `parent_group_id` of a group that is not a storey: `storey-missing`.
- A child that does not exist: `child-missing` (exists).

## Tests

- `fixtures/ifc/assemblies.json`: groups keyed by the whole's GlobalId; `properties` is compared exactly with `imported_from_ifc` left out; `children` compared as the GlobalIds of the child entities and groups, in order; `storey` is the `name` of the group file `parent_group_id` names.
- Round trip: import, export with each exporter, re-import: the same groups (by GlobalId) with the same children (by GlobalId).
- `oebf validate` passes on each imported bundle.
