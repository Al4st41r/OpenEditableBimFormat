# IFC import: keep quantity sets (IfcElementQuantity)

Shared specification for both importers and both exporters. Source: `docs/research/2026-12-14-ifc-import-certification-gaps.md` (quantities criterion).

## What is read

On import, every `IfcElementQuantity` tied to a product by an `IfcRelDefinesByProperties` (the occurrence only, not its type), on any entity whose properties are rebuilt from property sets (elements, slabs, objects, openings: wherever `Rebuilt.properties` in Python or `PropertyRebuilder.properties` in the browser is called today). Spaces are not changed (they keep only `OEBF_Properties`). A set whose name starts with `OEBF_` is skipped.

Each simple quantity in the set with a finite numeric value:

| IFC class | `quantity` | value attribute (index) | `unit` | stored value |
|---|---|---|---|---|
| IfcQuantityLength | `length` | LengthValue (3) | `m` | value x length scale |
| IfcQuantityArea | `area` | AreaValue (3) | `m2` | value x area scale |
| IfcQuantityVolume | `volume` | VolumeValue (3) | `m3` | value x volume scale |
| IfcQuantityCount | `count` | CountValue (3) | none | value |
| IfcQuantityWeight | `weight` | WeightValue (3) | `kg` | value x mass scale |
| IfcQuantityTime | `time` | TimeValue (3) | `s` | value x time scale |

Attributes are the same in IFC2X3 and IFC4/4.3 (Name 0, Description 1, Unit 2, value 3; IFC4 adds Formula 4). IfcPhysicalComplexQuantity and a quantity's own `Unit` attribute are ignored (the project unit applies).

### Unit scales (identical code path in both importers)

From the project's `IfcUnitAssignment` (the first `IfcProject.UnitsInContext`; fall back to any `IfcUnitAssignment`), find the unit whose UnitType is LENGTHUNIT / AREAUNIT / VOLUMEUNIT / MASSUNIT / TIMEUNIT:

- `IfcSIUnit`: prefix multiplier (EXA 1e18 ... MILLI 1e-3, MICRO 1e-6, NANO 1e-9 ...; none = 1) raised to the dimension power (area 2, volume 3, otherwise 1). For mass, the base is the kilogram: GRAM with prefix KILO gives 1, GRAM with no prefix gives 0.001 (so multiplier / 1000).
- `IfcConversionBasedUnit`: ConversionFactor (an IfcMeasureWithUnit) ValueComponent x the scale of its UnitComponent (computed by the same rule).
- No unit of that type: 1.

Length uses the same scale the importer already uses for geometry if it is equal; otherwise use this helper for all five. The stored value is `raw * scale` computed in that order, with no rounding, so both importers produce the same floats.

## Where it goes

Each quantity becomes one key in the entity's `properties`:

    <propertyKey(set name)>_<propertyKey(quantity name)>_<unit>      e.g. qto_wall_base_quantities_net_side_area_m2
    <propertyKey(set name)>_<propertyKey(quantity name)>             for a count

(`propertyKey` = `ifc_reconstruct._key` / `ifcPsets.propertyKey`.) The key always carries the set name, so a quantity never collides with or replaces a property. If the bundle's existing mapping already sends a key to this exact set and name, that key is reused (as for properties). If the key is already mapped to something else, the set's key is put in front again (the existing clash rule for properties). A key already taken on this entity is skipped.

Each key is recorded in `ifc/mapping.json` `property_sets` with:

    "qto_wall_base_quantities_net_side_area_m2": {"pset": "Qto_WallBaseQuantities", "name": "NetSideArea", "quantity": "area", "unit": "m2"}

(`unit` omitted for a count.) The schema `spec/schema/ifc-mapping.schema.json` already allows `quantity` and `unit`. The `quantity` field is what marks the value as a source quantity from the IFC, not one OEBF derived: the quantities panel (#117) derives its own and can show the source value beside it.

## Export (both exporters)

`split_properties` / `splitProperties` stays as it is for ordinary properties. A mapped key whose mapping entry has `quantity` is not written to a property set; instead all such keys with the same `pset` on the entity become one `IfcElementQuantity` of that name, tied by an `IfcRelDefinesByProperties`, with one `IfcQuantity<Kind>` per key (Kind from `quantity`: Length, Area, Volume, Count, Weight, Time), named by the mapping's `name`, value = the stored SI value (both exporters write metres, square metres and cubic metres; a non-numeric value is skipped). Quantity sets are not touched by the common-set fitting (`_fit_common_psets` / `fitCommonPsets`). Order: property sets first (as now), then quantity sets, then `OEBF_Properties`, or whatever order keeps the existing output unchanged for bundles with no quantities.

Python: create the quantities directly (`ifc.create_entity("IfcQuantityArea", Name=..., AreaValue=...)`) and the set with `ifcopenshell.api.pset.add_qto`, then set `qto.Quantities`; do not rely on `edit_qto` guessing types.

Browser: generalise `IfcGen.quantitySet` (ifcExporter.js) to take explicit kinds, keeping the existing space call's output unchanged. IFC4 simple quantities take 5 attributes (Name, Description, Unit, value, Formula); IfcQuantityCount is the same shape.

## Round trip

Import an IFC with quantity sets, export, import again: the same keys and values (within float equality) come back through the mapping, in both importers. An OEBF file re-imported through the browser with the bundle's mapping reuses the mapped keys.

## Parity

The Python and browser importers give the same quantity keys, values and mapping entries for every entity of `ifc-tools/tests/fixtures/buildingsmart/ifc4-Building-Architecture.ifc` (and the IFC2X3 and IFC4X3 copies), which hold 7 quantity sets of length, area and volume quantities with millimetre length units.
