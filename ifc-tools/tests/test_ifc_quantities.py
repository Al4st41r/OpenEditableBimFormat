"""IfcElementQuantity sets are kept on import, recorded in the mapping, and written back on export."""

import json
import math
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.pset
import ifcopenshell.api.root
import ifcopenshell.guid
import ifcopenshell.util.element
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.ifc_reconstruct import quantities, quantity_unit_scale

FIXTURES = Path(__file__).parent / "fixtures" / "buildingsmart"
SCHEMAS = ["ifc2x3", "ifc4", "ifc4x3"]


def _file_with_units():
    """An IFC4 file with a project whose unit assignment starts empty (tests set .Units with the units they need)."""
    ifc = ifcopenshell.file(schema="IFC4")
    placeholder = ifc.create_entity("IfcSIUnit", UnitType="TIMEUNIT", Name="SECOND")
    ifc.create_entity("IfcProject", GlobalId=ifcopenshell.guid.new(), Name="p",
                      UnitsInContext=ifc.create_entity("IfcUnitAssignment", Units=[placeholder]))
    return ifc


def _si(ifc, kind, prefix=None, name=None):
    return ifc.create_entity("IfcSIUnit", UnitType=kind, Prefix=prefix, Name=name)


def test_unit_scale_millimetre_length_and_si_area_and_volume():
    ifc = _file_with_units()
    ifc.by_type("IfcProject")[0].UnitsInContext.Units = [
        _si(ifc, "LENGTHUNIT", "MILLI", "METRE"), _si(ifc, "AREAUNIT", None, "SQUARE_METRE"),
        _si(ifc, "VOLUMEUNIT", "MILLI", "CUBIC_METRE")]
    assert quantity_unit_scale(ifc, "LENGTHUNIT") == 0.001
    assert quantity_unit_scale(ifc, "AREAUNIT") == 1.0
    assert quantity_unit_scale(ifc, "VOLUMEUNIT") == pytest.approx(1e-9)


def test_unit_scale_mass_base_is_the_kilogram():
    ifc = _file_with_units()
    units = ifc.by_type("IfcProject")[0].UnitsInContext
    units.Units = [_si(ifc, "MASSUNIT", "KILO", "GRAM")]
    assert quantity_unit_scale(ifc, "MASSUNIT") == 1.0
    units.Units = [_si(ifc, "MASSUNIT", None, "GRAM")]
    assert quantity_unit_scale(ifc, "MASSUNIT") == 0.001


def test_unit_scale_conversion_based_unit_and_missing_unit():
    ifc = _file_with_units()
    metre = _si(ifc, "LENGTHUNIT", None, "METRE")
    foot = ifc.create_entity("IfcConversionBasedUnit", UnitType="LENGTHUNIT", Name="foot",
                             ConversionFactor=ifc.create_entity(
                                 "IfcMeasureWithUnit", ValueComponent=ifc.create_entity("IfcLengthMeasure", 0.3048),
                                 UnitComponent=metre))
    ifc.by_type("IfcProject")[0].UnitsInContext.Units = [foot]
    assert quantity_unit_scale(ifc, "LENGTHUNIT") == pytest.approx(0.3048)
    assert quantity_unit_scale(ifc, "AREAUNIT") == 1.0   # no unit of that type


def test_quantities_of_a_wall_with_a_conversion_unit_and_a_count():
    ifc = _file_with_units()
    ifc.by_type("IfcProject")[0].UnitsInContext.Units = [_si(ifc, "LENGTHUNIT", "MILLI", "METRE")]
    wall = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcWall")
    qto = ifcopenshell.api.pset.add_qto(ifc, product=wall, name="Qto_WallBaseQuantities")
    qto.Quantities = [ifc.create_entity("IfcQuantityLength", Name="Length", LengthValue=2500.0),
                      ifc.create_entity("IfcQuantityCount", Name="Fixings", CountValue=4.0)]
    got = quantities(wall)
    assert got["qto_wall_base_quantities_length_m"][0] == 2.5
    assert got["qto_wall_base_quantities_length_m"][1] == {
        "pset": "Qto_WallBaseQuantities", "name": "Length", "quantity": "length", "unit": "m"}
    assert got["qto_wall_base_quantities_fixings"] == (4.0, {
        "pset": "Qto_WallBaseQuantities", "name": "Fixings", "quantity": "count"})


def _raw_wall_quantities(path):
    """{GlobalId: {(set, name): (class, raw value)}} straight from the IFC."""
    out = {}
    for wall in ifcopenshell.open(str(path)).by_type("IfcWall"):
        for rel in wall.IsDefinedBy:
            if rel.is_a("IfcRelDefinesByProperties") and rel.RelatingPropertyDefinition.is_a("IfcElementQuantity"):
                q = rel.RelatingPropertyDefinition
                out.setdefault(wall.GlobalId, {}).update({(q.Name, x.Name): (x.is_a(), x[3]) for x in q.Quantities})
    return out


def _quantity_keys(bundle):
    """{key: value} of every quantity key across the bundle's entities, and the mapping's quantity entries."""
    values = {}
    for folder in ("elements", "slabs", "objects", "openings"):
        for f in sorted((bundle / folder).glob("*.json")) if (bundle / folder).is_dir() else []:
            for k, v in (json.loads(f.read_text()).get("properties") or {}).items():
                if k.startswith("qto_"):
                    values.setdefault(f.stem, {})[k] = v
    path = bundle / "ifc" / "mapping.json"
    mapping = json.loads(path.read_text())["property_sets"] if path.exists() else {}
    return values, {k: v for k, v in mapping.items() if "quantity" in v}


@pytest.mark.parametrize("schema", SCHEMAS)
def test_buildingsmart_architecture_quantities_come_in_as_si(schema, tmp_path):
    src = FIXTURES / f"{schema}-Building-Architecture.ifc"
    bundle = tmp_path / "b.oebf"
    import_ifc(src, bundle)
    values, mapping = _quantity_keys(bundle)
    assert len(values) == 7
    assert mapping and all(v["pset"].startswith("Qto_") for v in mapping.values())
    assert mapping["qto_wall_base_quantities_length_m"] == {
        "pset": "Qto_WallBaseQuantities", "name": "Length", "quantity": "length", "unit": "m"}
    assert mapping["qto_wall_base_quantities_net_side_area_m2"]["quantity"] == "area"
    assert mapping["qto_wall_base_quantities_net_volume_m3"]["unit"] == "m3"
    raw = _raw_wall_quantities(src)
    scale = quantity_unit_scale(ifcopenshell.open(str(src)), "LENGTHUNIT")
    assert scale == 0.001
    lengths = sorted(v["qto_wall_base_quantities_length_m"] for v in values.values()
                     if "qto_wall_base_quantities_length_m" in v)
    want = sorted(q[("Qto_WallBaseQuantities", "Length")][1] * scale for q in raw.values()
                  if ("Qto_WallBaseQuantities", "Length") in q)
    assert lengths
    assert lengths == pytest.approx(want)
    assert all(math.isfinite(x) for v in values.values() for x in v.values())


def _first_wall_with_quantities(bundle):
    values, _ = _quantity_keys(bundle)
    return next(iter(sorted(values.items())))


def test_export_writes_element_quantities_with_the_right_classes(minimal_oebf_bundle, tmp_path):
    elem_file = next((minimal_oebf_bundle / "elements").glob("*.json"))
    elem = json.loads(elem_file.read_text())
    elem["properties"] = {"a_len": 2.5, "a_area": 6.0, "a_vol": 1.5, "a_n": 3, "a_kg": 40.0, "a_s": 60.0,
                          "a_bad": "x", "plain": "y"}
    elem_file.write_text(json.dumps(elem))
    entry = lambda name, q, unit=None: {"pset": "Qto_WallBaseQuantities", "name": name, "quantity": q,
                                        **({"unit": unit} if unit else {})}
    (minimal_oebf_bundle / "ifc").mkdir(exist_ok=True)
    (minimal_oebf_bundle / "ifc" / "mapping.json").write_text(json.dumps({"property_sets": {
        "a_len": entry("Length", "length", "m"), "a_area": entry("NetSideArea", "area", "m2"),
        "a_vol": entry("NetVolume", "volume", "m3"), "a_n": entry("Fixings", "count"),
        "a_kg": entry("Weight", "weight", "kg"), "a_s": entry("Duration", "time", "s"),
        "a_bad": entry("Bad", "length", "m")}}))
    out = tmp_path / "o.ifc"
    export_ifc(minimal_oebf_bundle, out)
    ifc = ifcopenshell.open(str(out))
    qtos = [q for q in ifc.by_type("IfcElementQuantity") if q.Name == "Qto_WallBaseQuantities"]
    assert len(qtos) == 1
    got = {q.Name: (q.is_a(), q[3]) for q in qtos[0].Quantities}
    assert got == {"Length": ("IfcQuantityLength", 2.5), "NetSideArea": ("IfcQuantityArea", 6.0),
                   "NetVolume": ("IfcQuantityVolume", 1.5), "Fixings": ("IfcQuantityCount", 3.0),
                   "Weight": ("IfcQuantityWeight", 40.0), "Duration": ("IfcQuantityTime", 60.0)}
    assert qtos[0].is_a("IfcElementQuantity") and ifc.by_type("IfcRelDefinesByProperties")
    wall_props = {n: v for p in ifc.by_type("IfcPropertySet") if p.Name == "OEBF_Properties"
                  for n, v in ((s.Name, s.NominalValue.wrappedValue) for s in p.HasProperties)}
    assert wall_props == {"plain": "y"}


def _without_bundle(path):
    """Drop OEBF_Bundle so the import reads the IFC itself, as it does for a file from another tool."""
    model = ifcopenshell.open(str(path))
    project = model.by_type("IfcProject")[0]
    for rel in list(project.IsDefinedBy):
        if rel.is_a("IfcRelDefinesByProperties") and rel.RelatingPropertyDefinition.Name == "OEBF_Bundle":
            ifcopenshell.api.pset.remove_pset(model, product=project, pset=rel.RelatingPropertyDefinition)
    model.write(str(path))


@pytest.mark.parametrize("schema", ["ifc4", "ifc2x3"])
@pytest.mark.parametrize("keep_bundle", [False, True])
def test_import_export_import_keeps_the_quantities(schema, keep_bundle, tmp_path):
    src = FIXTURES / f"{schema}-Building-Architecture.ifc"
    first = tmp_path / "a.oebf"
    import_ifc(src, first)
    out = tmp_path / "o.ifc"
    export_ifc(first, out)
    if not keep_bundle:
        _without_bundle(out)
    second = tmp_path / "b.oebf"
    import_ifc(out, second)
    v1, m1 = _quantity_keys(first)
    v2, m2 = _quantity_keys(second)
    assert v1 and v1.keys() == v2.keys()
    for ident, props in v1.items():
        assert props.keys() == v2[ident].keys()
        assert [props[k] for k in sorted(props)] == pytest.approx([v2[ident][k] for k in sorted(props)])
    if not keep_bundle:   # a bundle import restores the entities as saved and does not rebuild the mapping
        assert m1 == m2


# ── shared expectation with the browser importer (viewer/src/ifc/ifcQuantities.test.js) ──

_SHARED = json.loads((Path(__file__).parent / "fixtures" / "buildingsmart" / "quantities.json").read_text())["files"]


@pytest.mark.parametrize("name", sorted(_SHARED))
def test_a_buildingsmart_file_keeps_the_shared_quantities(name):
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
    from build_quantities import BSI, kept_quantities
    assert kept_quantities(BSI / name) == _SHARED[name]
