"""The IFC round trip of free-standing objects (#349): the Object and its Symbol are recorded in OEBF_Bundle and
restored from it, whatever the product's class, with the array kept."""

import json
import math

import ifcopenshell
import ifcopenshell.api.feature
import ifcopenshell.api.pset
import ifcopenshell.api.root
import ifcopenshell.util.element as el
import ifcopenshell.util.placement as placement
import numpy as np
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc

from test_free_objects_316 import _by_oebf_id, _errors, _place, _with_free_table
from test_ifc_import_gaps import _extrusion, _rect

SCHEMA = "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json"
ARRAY = {"count_along": 3, "spacing_along_m": 1.5, "count_up": 2, "spacing_up_m": 1.0}


def _doc(path):
    return json.loads(path.read_text())


def _materials(bundle):
    return [m["id"] for m in _doc(bundle / "materials" / "library.json")["materials"]]


def _parts_symbol(bundle, symbol_id="symbol-table"):
    a, b = _materials(bundle)[:2]
    return {"$schema": SCHEMA, "id": symbol_id, "type": "Symbol", "description": "Table", "ifc_type": "IfcFurniture",
            "geometry_definition": "parts", "parameters": {},
            "parts": [{"name": "top", "shape": "box", "material_id": a, "offset_m": {"x": 0, "y": 0, "z": 0.72},
                       "size_m": {"x": 1.2, "y": 0.6, "z": 0.06}},
                      {"name": "leg", "shape": "cylinder", "material_id": b, "offset_m": {"x": 0, "y": 0, "z": 0.345},
                       "radius_m": 0.05, "length_m": 0.69, "axis": "z"}]}


def _bundle(tmp_path, symbol=None, **extra):
    bundle = _with_free_table(tmp_path, **extra)
    (bundle / "symbols" / "symbol-table.json").write_text(json.dumps(symbol or _parts_symbol(bundle), indent=2))
    assert _errors(bundle) == []
    return bundle


def _export(bundle, tmp_path, name="o.ifc"):
    export_ifc(bundle, tmp_path / name)
    return ifcopenshell.open(str(tmp_path / name))


def _import(ifc, tmp_path, name="back"):
    ifc.write(str(tmp_path / f"{name}.ifc"))
    out = tmp_path / f"{name}.oebf"
    return import_ifc(tmp_path / f"{name}.ifc", out).to_dict(), out


def _table(out):
    return _doc(out / "objects" / "object-table.json")


def _instance(ifc, n):
    return next(p for p in _by_oebf_id(ifc, "object-table") if el.get_psets(p)["OEBF_Element"].get("Instance", 1) == n)


def _record(ifc, key):
    return json.loads(el.get_psets(ifc.by_type("IfcProject")[0])["OEBF_Bundle"][key])


def _set_record(ifc, key, value):
    pset = next(p for p in ifc.by_type("IfcPropertySet") if p.Name == "OEBF_Bundle")
    prop = next(p for p in pset.HasProperties if p.Name == key)
    prop.NominalValue = ifc.create_entity("IfcText", wrappedValue=value if isinstance(value, str) else json.dumps(value))


def test_an_array_of_a_multi_part_symbol_round_trips(tmp_path, capsys):
    bundle = _bundle(tmp_path, array=ARRAY)
    # without the hosted wall ties, whose arrayed instances an import does not read back
    model = _doc(bundle / "model.json")
    model["objects"] = [i for i in model["objects"] if "tie" not in i]
    (bundle / "model.json").write_text(json.dumps(model))
    ifc = _export(bundle, tmp_path)
    assert set(_record(ifc, "Objects")) == {"object-table"}   # no hosted door or tie
    assert set(_record(ifc, "Symbols")) == {"symbol-table"}
    capsys.readouterr()
    report, out = _import(ifc, tmp_path)
    assert "object-table" not in capsys.readouterr().out

    got, want = _table(out), _doc(bundle / "objects" / "object-table.json")
    assert got.pop("provenance")["global_id"] == _instance(ifc, 1).GlobalId
    assert got == want
    assert _doc(out / "symbols" / "symbol-table.json") == _doc(bundle / "symbols" / "symbol-table.json")
    assert set(_materials(bundle)[:2]) <= set(_materials(out))
    assert _doc(out / "model.json")["objects"].count("object-table") == 1
    furniture = {c["ifc_class"]: c for c in report["classes"]}["IfcFurniture"]
    assert furniture["imported"] == {"object": 1} and furniture["folded"] == 5 and not furniture["skipped"]
    assert {p["into"] for p in report["products"] if p["ifc_class"] == "IfcFurniture" and p["outcome"] == "folded"} == {
        f"object object-table (instance {n} of its array)" for n in range(2, 7)}
    assert _errors(out) == []

    again = _export(out, tmp_path, "again.ifc")
    assert len(again.by_type("IfcProduct")) == len(ifc.by_type("IfcProduct"))
    assert len(_by_oebf_id(again, "object-table")) == 6


@pytest.mark.parametrize("ifc_class", ["IfcColumn", "IfcSanitaryTerminal", "IfcDoor", "IfcBuildingElementProxy"])
def test_an_object_of_any_class_is_restored_as_an_object(tmp_path, ifc_class):
    ifc = _export(_bundle(tmp_path, ifc_type=ifc_class), tmp_path)
    assert _by_oebf_id(ifc, "object-table")[0].is_a(ifc_class)
    report, out = _import(ifc, tmp_path)
    assert _table(out)["ifc_type"] == ifc_class and _table(out)["symbol_id"] == "symbol-table"
    assert not (out / "elements" / "object-table.json").exists()
    assert [p["outcome"] for p in report["products"] if p.get("id") == "object-table"] == ["imported"]
    assert _doc(out / "model.json")["objects"].count("object-table") == 1
    assert _errors(out) == []


def test_a_mesh_symbol_round_trips(tmp_path):
    mesh = {"vertices": [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]],
            "triangles": [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]]}
    symbol = {"$schema": SCHEMA, "id": "symbol-table", "type": "Symbol", "ifc_type": "IfcFurniture",
              "geometry_definition": "mesh", "parameters": {"width_m": 1, "depth_m": 1, "height_m": 1}, "mesh": mesh}
    report, out = _import(_export(_bundle(tmp_path, symbol=symbol), tmp_path), tmp_path)
    assert _doc(out / "symbols" / "symbol-table.json") == symbol
    assert not list((out / "symbols").glob("symbol-mesh-*"))
    assert report["totals"]["meshes"] == 1
    assert _errors(out) == []


def test_a_move_and_turn_of_every_instance_is_taken_and_the_array_kept(tmp_path, capsys):
    ifc = _export(_bundle(tmp_path, array=ARRAY), tmp_path)
    for n in range(1, 7):
        j, i = divmod(n - 1, 3)
        _place(ifc, _instance(ifc, n), (7, 8 + 1.5 * i, 0.5 + j), 90)
    _, out = _import(ifc, tmp_path)
    obj = _table(out)
    assert obj["position"] == {"x": 7.0, "y": 8.0, "z": 0.5} and obj["rotation_deg"] == 90.0
    assert obj["array"] == ARRAY
    printed = capsys.readouterr().out
    assert "object-table was moved or turned in the other tool" in printed and "differ from its array" not in printed


def test_without_the_first_instance_the_position_still_comes_out(tmp_path, capsys):
    ifc = _export(_bundle(tmp_path, array=ARRAY), tmp_path)
    ifcopenshell.api.root.remove_product(ifc, product=_instance(ifc, 1))
    report, out = _import(ifc, tmp_path)
    assert _table(out)["position"] == {"x": 2.0, "y": 3.0, "z": 0.1} and _table(out)["rotation_deg"] == 30
    printed = capsys.readouterr().out
    assert printed.count("differ from its array") == 1 and "moved or turned" not in printed
    assert [p["id"] for p in report["products"] if p.get("id") == "object-table"] == ["object-table"]


def test_one_moved_instance_only_warns(tmp_path, capsys):
    ifc = _export(_bundle(tmp_path, array=ARRAY), tmp_path)
    m = placement.get_local_placement(_instance(ifc, 5).ObjectPlacement)
    _place(ifc, _instance(ifc, 5), m[:3, 3] + np.array((0, 0, 0.2)), 30)
    _, out = _import(ifc, tmp_path)
    assert _table(out)["position"] == {"x": 2.0, "y": 3.0, "z": 0.1}
    printed = capsys.readouterr().out
    assert printed.count("differ from its array") == 1 and "moved or turned" not in printed


def test_drift_within_the_tolerance_keeps_the_recorded_values(tmp_path, capsys):
    ifc = _export(_bundle(tmp_path), tmp_path)
    _place(ifc, _instance(ifc, 1), (2.0005, 3.0, 0.1), 390.005)
    _, out = _import(ifc, tmp_path)
    assert _table(out)["position"] == {"x": 2.0, "y": 3.0, "z": 0.1} and _table(out)["rotation_deg"] == 30
    assert "moved or turned" not in capsys.readouterr().out


def test_a_copy_made_in_another_tool_is_not_claimed(tmp_path):
    ifc = _export(_bundle(tmp_path), tmp_path)
    copy = ifcopenshell.api.root.copy_class(ifc, product=_instance(ifc, 1))
    copy.Representation = _instance(ifc, 1).Representation
    report, out = _import(ifc, tmp_path)
    assert _table(out)["symbol_id"] == "symbol-table"
    assert _doc(out / "symbols" / "symbol-table.json")["geometry_definition"] == "parts"
    ids = [p.get("id") for p in report["products"] if p["ifc_class"] == "IfcFurniture" and p["outcome"] == "imported"]
    assert sorted(ids) == ["object-table", "object-table-2"]
    assert copy.GlobalId != _instance(ifc, 1).GlobalId


def test_a_generated_symbol_does_not_take_a_restored_id(tmp_path):
    bundle = _bundle(tmp_path)
    taken = "symbol-imported-furniture-500x500x900"
    (bundle / "symbols" / "symbol-table.json").unlink()
    (bundle / "symbols" / f"{taken}.json").write_text(json.dumps(_parts_symbol(bundle, taken)))
    obj = bundle / "objects" / "object-table.json"
    obj.write_text(json.dumps({**_doc(obj), "symbol_id": taken}))
    ifc = _export(bundle, tmp_path)
    context = _instance(ifc, 1).Representation.Representations[0].ContextOfItems
    chair = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcFurniture", name="Chair")
    chair.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
        RepresentationType="SweptSolid", Items=[_extrusion(ifc, _rect(ifc, 0.5, 0.5), 0.9)])])
    _place(ifc, chair, (9, 9, 0), 0)
    _, out = _import(ifc, tmp_path)
    assert _doc(out / "symbols" / f"{taken}.json") == _parts_symbol(bundle, taken)
    assert _doc(out / "symbols" / f"{taken}-2.json")["geometry_definition"] == "box"


def test_a_void_in_a_restored_object_names_its_symbol(tmp_path):
    ifc = _export(_bundle(tmp_path), tmp_path)
    hole = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement", name="Hole")
    ifcopenshell.api.feature.add_feature(ifc, feature=hole, element=_instance(ifc, 1))
    report, _ = _import(ifc, tmp_path)
    entry = next(p for p in report["products"] if p["global_id"] == hole.GlobalId)
    assert entry["into"] == "free-standing object object-table (its recorded symbol; the void is not cut)"


HOSTILE = {
    "objects-list": ("Objects", lambda r, s: [r]),
    "objects-not-json": ("Objects", lambda r, s: "not json {"),
    "record-list": ("Objects", lambda r, s: {"object-table": [1]}),
    "symbol-path": ("Objects", lambda r, s: {"object-table": {**r, "symbol_id": "../../x"}}),
    "symbol-id-list": ("Objects", lambda r, s: {"object-table": {**r, "symbol_id": ["x"]}}),
    "id-path": ("Objects", lambda r, s: {"object-table": {**r, "id": "../../x"}}),
    "nan": ("Objects", lambda r, s: {"object-table": {**r, "position": {"x": float("nan"), "y": 0, "z": 0}}}),
    "bool": ("Objects", lambda r, s: {"object-table": {**r, "position": {"x": True, "y": 0, "z": 0}}}),
    "huge": ("Objects", lambda r, s: {"object-table": {**r, "position": {"x": 10 ** 400, "y": 0, "z": 0}}}),
    "position-list": ("Objects", lambda r, s: {"object-table": {**r, "position": [1, 2, 3]}}),
    "turn-inf": ("Objects", lambda r, s: {"object-table": {**r, "rotation_deg": float("inf")}}),
    "count-huge": ("Objects", lambda r, s: {"object-table": {**r, "array": {"count_along": 10 ** 9}}}),
    "count-zero": ("Objects", lambda r, s: {"object-table": {**r, "array": {"count_up": 0}}}),
    "spacing": ("Objects", lambda r, s: {"object-table": {**r, "array": {"spacing_along_m": -1}}}),
    "array-list": ("Objects", lambda r, s: {"object-table": {**r, "array": [2]}}),
    "symbols-list": ("Symbols", lambda r, s: [s]),
    "symbol-other-id": ("Symbols", lambda r, s: {"symbol-table": {**s, "id": "../../x"}}),
}


@pytest.mark.parametrize("case", sorted(HOSTILE))
def test_a_malformed_record_is_ignored(tmp_path, case):
    ifc = _export(_bundle(tmp_path), tmp_path)
    key, make = HOSTILE[case]
    _set_record(ifc, key, make(_record(ifc, "Objects")["object-table"], _record(ifc, "Symbols")["symbol-table"]))
    _, out = _import(ifc, tmp_path)
    assert _table(out)["symbol_id"] != "symbol-table"   # as a file with no record
    assert not (out / "symbols" / "symbol-table.json").exists()
    assert not list(tmp_path.rglob("x.json"))


def test_without_the_bundle_set_the_product_is_read_as_before(tmp_path):
    ifc = _export(_bundle(tmp_path, array=ARRAY), tmp_path)
    pset = next(p for p in ifc.by_type("IfcPropertySet") if p.Name == "OEBF_Bundle")
    ifcopenshell.api.pset.remove_pset(ifc, product=ifc.by_type("IfcProject")[0], pset=pset)
    report, out = _import(ifc, tmp_path)
    assert _table(out)["symbol_id"] != "symbol-table"
    furniture = {c["ifc_class"]: c for c in report["classes"]}["IfcFurniture"]
    assert furniture["imported"] == {"object": 1} and furniture["skipped"] == 5
