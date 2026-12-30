# Plan: IFC spatial hierarchy on import (#326)

Both IFC importers (Python `ifc-tools/src/oebf/ifc_importer.py`, browser `viewer/src/ifc/ifcImporter.js`) keep the
IFC spatial structure in `model.json` `hierarchy`, with the names and GUIDs of every site, building, facility and
facility part. Both exporters write it back. The two sides must produce the same structure for the same file.

## 1. Spatial classes kept

| IFC class (checked with is_a, most specific first) | Node `type` | id prefix |
|---|---|---|
| IfcBuildingStorey | `Storey` | `storey-` (unchanged, #299) |
| IfcBuilding (in IFC4.3 a subtype of IfcFacility: Building wins) | `Building` | `building-` |
| IfcSite | `Site` | `site-` |
| IfcFacility and subtypes (IfcBridge, IfcRoad, IfcRailway, IfcMarineFacility) | `Facility` | `facility-` |
| IfcFacilityPart and subtypes (IfcBridgePart, IfcRoadPart, IfcRailwayPart, IfcMarinePart, IfcFacilityPartCommon) | `FacilityPart` | `facility-part-` |

IfcSpace, IfcSpatialZone and IfcExternalSpatialElement are not nodes (spaces stay as #302; a product in one goes up
to the nearest node above it).

## 2. `model.json` `hierarchy`

```json
{"type": "Project", "id": "project-root", "description": "<IfcProject Name, else 'Imported'>",
 "children": [
   {"type": "Site", "id": "site-environment-site", "name": "environment - site", "description": "environment - site",
    "ifc_type": "IfcSite", "global_id": "<GlobalId>",
    "children": [
      {"type": "Site", "id": "site-house-site", "name": "house - site", ...,
       "children": [
         {"type": "Building", "id": "building-single-family-house", "name": "Single-family house", "ifc_type": "IfcBuilding", "global_id": "...",
          "children": [
            {"type": "Storey", "id": "storey-00-groundfloor", "description": "00 groundfloor", "name": "00 groundfloor",
             "ifc_type": "IfcBuildingStorey", "global_id": "...", "elevation": 0.0, "children": ["<entity ids>"]}
          ]},
         "<ids of products contained directly in the house site>"
       ]}
    ]}
 ]}
```

- Nesting follows IfcRelAggregates from the IfcProject down. A kept spatial element whose parent is not a kept node
  (or the project) hangs from the nearest kept ancestor, else from the project root. Children in the order of the
  file (relations by ascending STEP id, related objects in their listed order); node children first, then product ids.
- `name`: IFC Name, else LongName, else the class without `Ifc` (eg `Site`). `description` = `name`.
- Id: prefix + slug of the name (same slug function as storeys), else prefix + `unnamed`; made unique against every
  other id in the bundle with `-2`, `-3`... Ids are deterministic, so a re-import gives the same ids.
- `ifc_type`: the entity's IFC class (`IfcBridge`, `IfcRoadPart`...). On re-import of an OEBF IFC4 export, an
  IfcBuilding whose ObjectType is the name of a facility class (see section 5) is read back as that class.
- `global_id`: the GlobalId.
- Storey nodes keep `elevation` and the storey group file as now (#299), plus `name`, `ifc_type`, `global_id`.
- No IfcProject in the file, or no kept node: `children: []`, with a storey `storey-imported` node at the root if
  anything falls to the default (see 3).
- The old fixed `site-main` / `building-main` nodes are no longer written.

## 3. Where a product goes

A product goes up IfcRelContainedInSpatialStructure, then IfcRelAggregates (as storeys do now) to the nearest kept
node of any type.

- Nearest node a Storey: as now (`parent_group_id` = storey id).
- Nearest node a Site, Building, Facility or FacilityPart: a **container group** named after it, not
  `storey-imported`. `parent_group_id` = the node id, and the node's `children` list the product id.
- No node at all: `storey-imported`, as now (written only when something is in it).

Container group: `groups/<node id>.json`

```json
{"$schema": "oebf://schema/0.1/group", "id": "site-house-site", "type": "Group", "description": "house - site",
 "ifc_type": "IfcSite", "name": "house - site", "z_m": 0.0,
 "provenance": {"source_file": "...", "ifc_class": "IfcSite", "global_id": "..."}}
```

`z_m` is the world Z of the container's placement (metres), else 0. Provenance follows the same shape the importer
already writes on entities (use the existing helper). A container group is written only for a node that holds at
least one product, and is listed in `model.json` `groups` (not in `storeys`, which stays IfcBuildingStorey only).

Assemblies (#324) and spaces: an assembly's `parent_group_id` may now be a container group. A space's `storey_id`
must stay a storey: a space whose nearest node is not a storey goes to `storey-imported`.

## 4. Validators

`validate.py` and `viewer/src/editor/aiValidate.js`: a group's `parent_group_id` may be a storey **or** a spatial
container (a hierarchy node of type Site, Building, Facility or FacilityPart, or a group whose ifc_type is IfcSite,
IfcBuilding or a facility class). Keep the `storey-missing` code; change its message to "is not a storey or a site,
building or facility in model.json".

## 5. Exporters (round trip)

Python `ifc_exporter.py` and browser `ifcExporter.js` (both write IFC4):

- When the hierarchy has Site / Building / Facility / FacilityPart nodes, write one spatial element per node with its
  `name` (Name) and `global_id` (GlobalId, when valid and not already used), nested by IfcRelAggregates as in the
  hierarchy; each Storey under its parent node. Storeys with no parent node go under the first Building, else as now.
- IFC4 has no facility classes: a Facility is written as an IfcBuilding with ObjectType = its ifc_type (eg
  `IfcBridge`); a FacilityPart as an IfcBuilding with CompositionType PARTIAL and ObjectType = its ifc_type, aggregated
  under its parent. The importers read an IfcBuilding with such an ObjectType back as the facility class (section 2).
- A product whose `parent_group_id` is a container node (or which a container node's `children` list) is contained
  in that spatial element (IfcRelContainedInSpatialStructure), not the lowest storey.
- A bundle with no named nodes (editor bundles, old imports with `site-main` / `building-main`) exports as now:
  one IfcSite "Site", one IfcBuilding "Building".
- A container group is not exported as a group or a storey (it is the spatial element).
- A bundle with named nodes but no storeys gets no fallback "Ground Floor" storey (#359). A product or assembly with no
  container of its own then goes in the first Building, else the first facility; a space is aggregated by it. The
  fallback storey is written only when the hierarchy has neither named nodes nor storeys.
- A bundle with named sites but no named building or facility gets an IfcBuilding "Building" only when something needs
  it (#387): a storey with no parent node, an unnamed building or facility node, or `building.classifications`.
  Otherwise the default container, with no storeys, is the first site.

## 6. Import report

Sites, buildings, facilities and facility parts are no longer "folded into the bundle's building". Each is reported
as imported, `as: "spatial"`, `id`: its node id. Storeys stay folded into "a storey group of its own (#299)". Update
the README in `ifc-tools/tests/fixtures/buildingsmart/` and `outcomes.json` as needed.

## 7. Schema

`spec/schema/model.schema.json` `hierarchy`: documents the node shape (type enum Project, Site, Building, Facility,
FacilityPart, Storey; id, name, description, ifc_type, global_id, elevation, children of nodes or entity ids).
Done by the coordinator.
