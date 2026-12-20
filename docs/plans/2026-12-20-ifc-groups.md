# IFC import: keep groups and systems (#325)

Shared specification for both importers and both exporters. Source: `docs/research/2026-12-14-ifc-import-certification-gaps.md` (section 3.12, Groups and Systems). Expected results: `fixtures/ifc/groups.json`, with `fixtures/ifc/groups-ifc4.ifc` and `groups-ifc2x3.ifc`. It follows the assembly groups of #324 (`docs/plans/2026-12-19-ifc-assemblies.md`).

## What is a group

An IFC group is an instance of IfcGroup or one of its subclasses that collects objects through IfcRelAssignsToGroup (and its subclass IfcRelAssignsToGroupByFactor): IfcGroup itself, IfcSystem, IfcDistributionSystem, IfcDistributionCircuit, IfcBuildingSystem, IfcBuiltSystem (IFC4.3), IfcZone and IfcElectricalCircuit (IFC2X3). The certification files hold an IfcZone of two spaces (Building-Architecture) and an IfcSystem or IfcDistributionSystem of two to 26 elements (Building-Hvac, Infra-Electrical, Infra-Plumbing).

Not imported (they describe analysis or asset data, not the building): IfcStructuralLoadGroup, IfcStructuralResultGroup, IfcStructuralAnalysisModel, IfcAsset, IfcInventory and their subclasses. Every IfcGroup is imported, whether or not it has members.

## Bundle shape

Each group becomes one Group file, `groups/<id>.json`:

| Field | Value |
|---|---|
| `$schema`, `id`, `type` | `oebf://schema/0.1/group`, a fresh id, `Group` |
| `ifc_type` | The IFC class, as in the file (`IfcZone`, `IfcDistributionSystem`, IFC2X3 `IfcSystem`) |
| `name` | IfcRoot.Name, when not empty |
| `description` | Name, else the IFC class |
| `ifc_predefined_type` | PredefinedType (IfcDistributionSystem, IfcDistributionCircuit, IfcBuildingSystem, IfcBuiltSystem), left out when `$`, NOTDEFINED or USERDEFINED |
| `children` | The ids of the imported members, in the order of the IfcRelAssignsToGroup RelatedObjects (several relations: ascending STEP id), duplicates removed: elements, slabs, objects, spaces, openings, assembly groups (#324) and other IFC groups (a group may be a member of a group) |
| `properties` | `imported_from_ifc: true`, the group's property sets as for an element (Python `rebuilt.properties`; browser as for elements), the `ifc_description` and `ifc_object_type` keys (#323), and `ifc_long_name` = LongName (IFC4 IfcZone, IfcDistributionSystem, IfcBuildingSystem, IfcBuiltSystem) when not empty |
| `classifications` | As for an element (#322), when there are any |
| `provenance` | As for an element (#287): format, file, global_id, ifc_class, application |

- **No `parent_group_id`.** A group or system is not in a storey: it may span several, and its members keep their own storey. A storey group stays the parent of an element; a system group only lists its members.
- The id: the `OebfId` an OEBF export recorded (OEBF_Element pset), else the importer's usual id from the GlobalId, made unique against every other id in the bundle (elements, slabs, objects, spaces, openings, storey groups, assembly groups).
- `model.json` lists every IFC group in `groups`, after the assembly groups, in file order.
- A member that was not imported (a port, a spatial zone, a product with no readable shape) is not a child. A group with no imported member is still written (children empty), so its GlobalId and name are kept.
- `ifc_long_name` is a reserved key, like the #323 keys: it is never written to `ifc/mapping.json`, and the exporters write it back as LongName, not into a property set.

## Import report

- Each group is reported as **imported**, kind `group`, with its group id (Python `report.imported(entity, "group", id)`; browser the same outcome shape as the other kinds), and with a note of its members: found and kept, eg `2 of 3 members kept`. The summary table lists its class row as for products; the total line counts groups apart from products (eg `8 products: 4 imported, ... ; 3 groups imported`), so the product count does not change.
- The members are reported as before.

## Export (both exporters, IFC4)

For each id in `model.json` `groups` whose group file has an `ifc_type` in the group family above (not IfcBuildingStorey, not an IfcElement class, which #324 handles):

- Write one entity of that class when IFC4 has it: IfcGroup, IfcSystem, IfcDistributionSystem, IfcDistributionCircuit, IfcBuildingSystem, IfcZone. IfcBuiltSystem becomes IfcBuildingSystem; IfcElectricalCircuit becomes IfcDistributionCircuit; any other class IfcGroup.
- GlobalId from `provenance.global_id` when valid (else a new one), Name `name`, Description `properties.ifc_description`, ObjectType `properties.ifc_object_type`, LongName `properties.ifc_long_name` (where the class has it), PredefinedType `ifc_predefined_type` when it is a value of the class's enumeration (else left unset; IfcDistributionSystem: unset is allowed).
- No placement, no representation, no spatial containment.
- One IfcRelAssignsToGroup with the group as RelatingGroup and the IFC objects of its children (products of elements, slabs, objects, spaces, openings, assembly products, and other IFC group entities) as RelatedObjects, in `children` order. Children that were not exported are left out; no relation is written when none are left. Make every group entity first, then the relations, so a group can hold a group listed after it.
- Write the group's classifications and its property sets as for an element (the reserved keys `ifc_description`, `ifc_object_type`, `ifc_long_name` are not written to a property set). Add the `OEBF_Element` property set with `OebfId` = the group id, so an OEBF re-import gets the same id.
- A group whose `ifc_type` is in the group family is no longer exported as an IfcElementAssembly (the #324 fallback for an unknown class).

## Validation

`oebf validate` (and the editor's `aiValidate.js`, which mirrors it):

- A child may be a space (or an opening), as well as an element, slab, object or group: otherwise `child-missing`.
- A group with no `parent_group_id` is valid.

## Tests

- `fixtures/ifc/groups.json`: groups keyed by GlobalId; `properties` compared exactly with `imported_from_ifc` left out; `children` compared as the GlobalIds of the child entities and groups, in order; `members` as the report note numbers; no `parent_group_id`.
- Round trip: import, export with each exporter, re-import: the same groups (by GlobalId, ifc_type IFC4 as written) with the same children (by GlobalId).
- `oebf validate` passes on each imported bundle.
- The buildingSMART Building files: Architecture has the IfcZone `house - living space` with its two spaces; Hvac the IfcSystem (IFC2X3) or IfcDistributionSystem `house - chimney flue` with its three members, in each schema version.
