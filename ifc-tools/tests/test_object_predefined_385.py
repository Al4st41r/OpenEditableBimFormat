"""A symbol's ifc_predefined_type on export (#385): written only when the class's enumeration has it, else one warning
per object and the export goes on."""

import json

import ifcopenshell
import pytest

from oebf.ifc_exporter import export_ifc

from test_free_objects_316 import _by_oebf_id, _with_free_table


def _export(tmp_path, ifc_class, value, mapping=None, **extra):
    """The free table, its object and symbol of `ifc_class` with `value`, exported; the table's products."""
    bundle = _with_free_table(tmp_path, **extra)
    for path in (bundle / "objects" / "object-table.json", bundle / "symbols" / "symbol-table.json"):
        doc = json.loads(path.read_text())
        doc["ifc_type"] = ifc_class
        if path.parent.name == "symbols":
            doc["ifc_predefined_type"] = value
        path.write_text(json.dumps(doc))
    if mapping is not None:
        (bundle / "ifc").mkdir(exist_ok=True)
        (bundle / "ifc" / "mapping.json").write_text(json.dumps(mapping))
    export_ifc(bundle, tmp_path / "o.ifc")
    return _by_oebf_id(ifcopenshell.open(str(tmp_path / "o.ifc")), "object-table")


def _warnings(capsys):
    return [line for line in capsys.readouterr().out.splitlines() if "PredefinedType" in line]


def test_a_value_outside_the_enumeration_is_left_out_with_one_warning_per_object(tmp_path, capsys):
    doors = _export(tmp_path, "IfcDoor", " nope ", array={"count_along": 3, "spacing_along_m": 1.5})
    assert len(doors) == 3
    assert all(d.PredefinedType != "NOPE" for d in doors)
    assert _warnings(capsys) == ["  Warning: object object-table: IfcDoor has no PredefinedType NOPE; left out"]


def test_a_class_without_predefined_type_is_exported_with_a_warning(tmp_path, capsys):
    (item,) = _export(tmp_path, "IfcFurnishingElement", "TABLE")
    assert item.is_a("IfcFurnishingElement")
    assert _warnings(capsys) == ["  Warning: object object-table: IfcFurnishingElement has no PredefinedType TABLE; left out"]


@pytest.mark.parametrize("value, written", [(" table ", "TABLE"), ("USERDEFINED", "USERDEFINED"), ("notdefined", "NOTDEFINED")])
def test_a_value_of_the_enumeration_is_written_upper_case(tmp_path, capsys, value, written):
    (table,) = _export(tmp_path, "IfcFurniture", value)
    assert table.PredefinedType == written
    assert _warnings(capsys) == []


@pytest.mark.parametrize("value", [None, "", "  "])
def test_no_value_gives_no_warning(tmp_path, capsys, value):
    assert len(_export(tmp_path, "IfcFurnishingElement", value)) == 1
    assert _warnings(capsys) == []


def test_the_value_is_checked_against_the_mapped_class(tmp_path, capsys):
    (item,) = _export(tmp_path, "IfcFurniture", "TABLE", mapping={"classes": {"IfcFurniture": "IfcDoor"}})
    assert item.is_a("IfcDoor") and item.PredefinedType != "TABLE"
    assert _warnings(capsys) == ["  Warning: object object-table: IfcDoor has no PredefinedType TABLE; left out"]
