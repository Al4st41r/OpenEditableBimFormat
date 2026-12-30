"""An object class that is not a product class of IFC4 (#386): written as an IfcBuildingElementProxy with one warning
per object, and the export goes on."""

import json

import ifcopenshell
import ifcopenshell.util.element as el
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc

from test_free_objects_316 import _by_oebf_id, _with_free_table
from test_ifc_groups import BSDL


def _export(tmp_path, ifc_class, predefined=None, mapping=None, **extra):
    """The free table, its object and symbol of `ifc_class`, exported; the IFC file."""
    bundle = _with_free_table(tmp_path, **extra)
    for path in (bundle / "objects" / "object-table.json", bundle / "symbols" / "symbol-table.json"):
        doc = json.loads(path.read_text())
        doc["ifc_type"] = ifc_class
        if path.parent.name == "symbols" and predefined is not None:
            doc["ifc_predefined_type"] = predefined
        path.write_text(json.dumps(doc))
    if mapping is not None:
        (bundle / "ifc").mkdir(exist_ok=True)
        (bundle / "ifc" / "mapping.json").write_text(json.dumps(mapping))
    export_ifc(bundle, tmp_path / "o.ifc")
    return ifcopenshell.open(str(tmp_path / "o.ifc"))


def _warnings(capsys):
    return [line for line in capsys.readouterr().out.splitlines() if "object object-table" in line]


def _proxy_warning(ifc_class):
    return f"  Warning: object object-table: {ifc_class} is not an IFC4 product class; written as an IfcBuildingElementProxy"


# IFC4X3 only, abstract, not a product, unknown
@pytest.mark.parametrize("ifc_class", ["IfcEarthworksFill", "IfcBuildingElement", "IfcWallType", "IfcNonsense"])
def test_a_class_that_is_not_an_ifc4_product_is_written_as_a_proxy(tmp_path, capsys, ifc_class):
    (item,) = _by_oebf_id(_export(tmp_path, ifc_class), "object-table")
    assert item.is_a("IfcBuildingElementProxy") and item.Name == "Table"
    assert item.Representation.Representations[0].Items
    assert el.get_container(item).is_a("IfcBuildingStorey")
    assert _warnings(capsys) == [_proxy_warning(ifc_class)]


def test_an_array_gives_one_warning_and_a_proxy_for_each_instance(tmp_path, capsys):
    ifc = _export(tmp_path, "IfcEarthworksFill", array={"count_along": 3, "spacing_along_m": 1.5})
    items = _by_oebf_id(ifc, "object-table")
    assert len(items) == 3 and all(i.is_a("IfcBuildingElementProxy") for i in items)
    assert _warnings(capsys) == [_proxy_warning("IfcEarthworksFill")]


def test_a_mapping_to_an_ifc4_class_is_used_without_a_warning(tmp_path, capsys):
    ifc = _export(tmp_path, "IfcEarthworksFill", mapping={"classes": {"IfcEarthworksFill": "IfcCivilElement"}})
    (item,) = _by_oebf_id(ifc, "object-table")
    assert item.is_a() == "IfcCivilElement"
    assert _warnings(capsys) == []


def test_a_mapping_to_a_class_not_in_ifc4_gives_a_proxy(tmp_path, capsys):
    ifc = _export(tmp_path, "IfcFurniture", mapping={"classes": {"IfcFurniture": "IfcEarthworksFill"}})
    (item,) = _by_oebf_id(ifc, "object-table")
    assert item.is_a("IfcBuildingElementProxy")
    assert _warnings(capsys) == [_proxy_warning("IfcEarthworksFill")]


def test_the_predefined_type_is_checked_against_the_proxy(tmp_path, capsys):
    (item,) = _by_oebf_id(_export(tmp_path, "IfcEarthworksFill", predefined="SUBGRADE"), "object-table")
    assert item.PredefinedType != "SUBGRADE"
    assert _warnings(capsys) == [
        _proxy_warning("IfcEarthworksFill"),
        "  Warning: object object-table: IfcBuildingElementProxy has no PredefinedType SUBGRADE; left out"]


def test_a_predefined_type_of_the_proxy_is_written(tmp_path, capsys):
    (item,) = _by_oebf_id(_export(tmp_path, "IfcEarthworksFill", predefined="ELEMENT"), "object-table")
    assert item.PredefinedType == "ELEMENT"
    assert _warnings(capsys) == [_proxy_warning("IfcEarthworksFill")]


def test_an_ifc4_product_class_gives_no_warning(tmp_path, capsys):
    (item,) = _by_oebf_id(_export(tmp_path, "IfcFurniture"), "object-table")
    assert item.is_a() == "IfcFurniture"
    assert _warnings(capsys) == []


def test_the_sand_bedding_of_the_buildingsmart_ifc4x3_house_is_exported_as_a_proxy(tmp_path):
    source = BSDL / "ifc4x3-Building-Architecture.ifc"
    import_ifc(source, tmp_path / "b.oebf")
    export_ifc(tmp_path / "b.oebf", tmp_path / "o.ifc")
    (fill,) = ifcopenshell.open(str(source)).by_type("IfcEarthworksFill")
    assert ifcopenshell.open(str(tmp_path / "o.ifc")).by_guid(fill.GlobalId).is_a("IfcBuildingElementProxy")
