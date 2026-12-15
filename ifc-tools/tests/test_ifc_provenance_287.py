"""IFC provenance on imported entities (#287)."""

import json
import re
import shutil
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.pset
import ifcopenshell.util.element
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

from test_ifc_import_281 import _without_bundle
from test_ifc_import_gaps import _box_wall, _door, _extrusion, _only, _place, _product, _rect
from test_ifc_import_shapes import _file, _import

EXAMPLE = Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf"


def _docs(out, folder):
    return {f.stem: json.loads(f.read_text()) for f in (out / folder).glob("*.json")}


def _by_oebf_id(ifc):
    found = {}
    for p in ifc.by_type("IfcProduct"):
        oid = (ifcopenshell.util.element.get_psets(p).get("OEBF_Element") or {}).get("OebfId")
        if oid:
            found.setdefault(oid, p)
    return found


def test_a_foreign_wall_gets_provenance(tmp_path):
    ifc, context, _, storey = _file()
    wall = _box_wall(ifc, storey, context)
    out = _import(ifc, tmp_path)
    doc = _only(out, "elements")
    assert doc["provenance"] == {"format": "ifc", "file": "in.ifc", "global_id": wall.GlobalId, "ifc_class": "IfcWall"}
    assert list(doc["provenance"]) == ["format", "file", "global_id", "ifc_class"]
    assert doc["properties"]["imported_from_ifc"] is True
    assert validate_bundle(out) == []


def test_a_global_id_that_is_not_22_characters_is_left_out(tmp_path):
    ifc, context, _, storey = _file()
    wall = _box_wall(ifc, storey, context)
    wall.GlobalId = "short"
    doc = _only(_import(ifc, tmp_path), "elements")
    assert doc["provenance"] == {"format": "ifc", "file": "in.ifc", "ifc_class": "IfcWall"}


def test_a_boolean_cut_opening_has_no_global_id(tmp_path):
    ifc, context, _, storey = _file()
    body = _extrusion(ifc, _rect(ifc, 5.0, 0.3, (2.5, 0)), 2.7)
    cutter = _extrusion(ifc, _rect(ifc, 1.0, 0.5, (2.5, 0)), 1.2, _place(ifc, (0, 0, 0.9)))
    cut = ifc.create_entity("IfcBooleanResult", Operator="DIFFERENCE", FirstOperand=body, SecondOperand=cutter)
    _product(ifc, storey, context, "IfcWall", [cut], rep_type="CSG")
    out = _import(ifc, tmp_path)
    assert _only(out, "openings")["provenance"] == {"format": "ifc", "file": "in.ifc"}
    assert validate_bundle(out) == []


def test_a_door_in_no_opening_gets_provenance(tmp_path):
    ifc, context, _, storey = _file()
    _box_wall(ifc, storey, context)
    door = _door(ifc, storey, context, (1.0, 0.0, 0.0))
    out = _import(ifc, tmp_path)
    assert _only(out, "objects")["provenance"] == {
        "format": "ifc", "file": "in.ifc", "global_id": door.GlobalId, "ifc_class": "IfcDoor"}
    assert validate_bundle(out) == []


@pytest.mark.parametrize("with_bundle", [True, False])
def test_an_oebf_round_trip_records_the_exported_products(tmp_path, with_bundle):
    src = tmp_path / "src.oebf"
    shutil.copytree(EXAMPLE, src)
    ifc_path = tmp_path / "house.ifc"
    export_ifc(src, ifc_path)
    if not with_bundle:
        _without_bundle(ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    out = tmp_path / "back.oebf"
    import_ifc(ifc_path, out)
    products = _by_oebf_id(ifc)
    seen = 0
    for folder in ("elements", "slabs", "openings", "objects"):
        for oid, doc in _docs(out, folder).items():
            prov = doc["provenance"]
            assert prov["format"] == "ifc" and prov["file"] == "house.ifc"
            product = products.get(oid)
            if product is not None:
                assert prov["global_id"] == product.GlobalId and prov["ifc_class"] == product.is_a()
                seen += 1
            assert doc["id"] == oid
    assert seen >= 3
    assert _docs(out, "slabs") and _docs(out, "openings") and _docs(out, "objects")
    problems = validate_bundle(out)
    if with_bundle:
        assert problems == []
    else:   # without the record, junction details are not restored; that is not a provenance matter
        assert not [p for p in problems if "provenance" in (p.path + p.message + p.pointer)]
        assert not [p for p in problems if p.code == "schema"]


def test_a_restored_record_with_old_provenance_is_overwritten(tmp_path):
    src = tmp_path / "src.oebf"
    shutil.copytree(EXAMPLE, src)
    ifc_path = tmp_path / "second.ifc"
    export_ifc(src, ifc_path)
    first = tmp_path / "first.oebf"
    import_ifc(ifc_path, first)
    second_ifc = tmp_path / "third.ifc"
    export_ifc(first, second_ifc)
    out = tmp_path / "out.oebf"
    import_ifc(second_ifc, out)
    for doc in _docs(out, "elements").values():
        assert doc["provenance"]["file"] == "third.ifc"


def test_arrayed_objects_sharing_an_oebf_id_do_not_overwrite_each_other(tmp_path, capsys):
    ifc, context, _, storey = _file()
    _box_wall(ifc, storey, context)
    for x in (1.0, 3.0):
        door = _door(ifc, storey, context, (x, 0.0, 0.0))
        pset = ifcopenshell.api.pset.add_pset(ifc, product=door, name="OEBF_Element")
        ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={"OebfId": "object-door-a"})
    out = _import(ifc, tmp_path)
    objects = _docs(out, "objects")
    assert len(objects) == 2 and "object-door-a" in objects
    assert "already used" in capsys.readouterr().out
    assert validate_bundle(out) == []



def test_door_properties_come_back_from_its_property_sets(tmp_path):
    """A door's property sets become object properties, as a wall's do (#287, as the browser importer)."""
    ifc, context, _, storey = _file()
    _box_wall(ifc, storey, context)
    door = _door(ifc, storey, context, (1.0, 0.0, 0.0))
    pset = ifcopenshell.api.pset.add_pset(ifc, product=door, name="OEBF_Properties")
    ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={"door_type": "D1"})
    props = _only(_import(ifc, tmp_path), "objects")["properties"]
    assert props["door_type"] == "D1" and props["imported_from_ifc"] is True


def test_object_properties_survive_a_round_trip(tmp_path):
    """An Object's properties are written to its IFC product and read back (OEBF -> IFC -> OEBF)."""
    ifc, context, _, storey = _file()
    _box_wall(ifc, storey, context)
    door = _door(ifc, storey, context, (1.0, 0.0, 0.0))
    pset = ifcopenshell.api.pset.add_pset(ifc, product=door, name="OEBF_Properties")
    ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={"door_type": "D1", "fire_rating_min": 30})
    first = _import(ifc, tmp_path)
    ifc_path = tmp_path / "back.ifc"
    export_ifc(first, ifc_path)
    written = ifcopenshell.open(str(ifc_path))
    exported = next(p for p in written.by_type("IfcDoor"))
    assert ifcopenshell.util.element.get_psets(exported)["OEBF_Properties"]["door_type"] == "D1"
    second = tmp_path / "second.oebf"
    import_ifc(ifc_path, second)
    props = _only(second, "objects")["properties"]
    assert props["door_type"] == "D1" and props["fire_rating_min"] == 30
