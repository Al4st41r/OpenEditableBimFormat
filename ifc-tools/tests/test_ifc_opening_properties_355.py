"""#355: openings keep their property sets, source quantities and IFC attributes through export and import
(docs/plans/2026-12-29-ifc-opening-properties.md). The foreign-file cases are in test_ifc_attributes.py."""

import json
import pathlib
import shutil

import ifcopenshell
import ifcopenshell.api.pset
import ifcopenshell.util.element as ifc_element
import pytest

from oebf import ifc_attributes
from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc

from test_ifc_mapping_353 import _bundle_set, _errors, _json, _mapping, _set_mapping, _target

REPO = pathlib.Path(__file__).resolve().parents[2]
EXAMPLE = REPO / "example" / "terraced-house.oebf"
WALL_OPENING, SLAB_OPENING = "opening-door-south-gf", "opening-slab-gf-soil-stack"
ADDED = {
    "purpose": _target("Pset_OpeningElementCommon", "Purpose"),
    "fire_exit": _target("Pset_OpeningElementCommon", "FireExit"),
    "lintel_mark": _target("Acme_Opening", "LintelMark"),
    "acme_opening_quantities_reveal_area_m2": _target("Acme_OpeningQuantities", "RevealArea", quantity="area", unit="m2"),
}
PROPERTIES = {
    WALL_OPENING: {"purpose": "Door", "fire_exit": True, "lintel_mark": "L-07",
                   "acme_opening_quantities_reveal_area_m2": 1.32, "ifc_description": "Structural opening",
                   "ifc_object_type": "structural opening", "ifc_tag": "O-01"},
    SLAB_OPENING: {"purpose": "Services", "lintel_mark": "L-08", "ifc_object_type": "service riser"},
}


def _opening(bundle, opening_id):
    return _json(bundle / "openings" / f"{opening_id}.json")


def _properties(bundle):
    return {i: _opening(bundle, i).get("properties") for i in PROPERTIES}


def _bundle(tmp_path, properties=PROPERTIES):
    out = tmp_path / "source.oebf"
    shutil.copytree(EXAMPLE, out)
    doc = _mapping(out)
    doc["property_sets"].update(ADDED)
    (out / "ifc" / "mapping.json").write_text(json.dumps(doc, indent=2))
    for opening_id, props in properties.items():
        path = out / "openings" / f"{opening_id}.json"
        path.write_text(json.dumps({**_json(path), "properties": props}, indent=2))
    return out


def _entity(ifc, opening_id):
    return next(e for e in ifc.by_type("IfcOpeningElement")
                if ifc_element.get_pset(e, "OEBF_Element", "OebfId") == opening_id)


def _sets(entity):
    return {name: {k: v for k, v in props.items() if k != "id"} for name, props in ifc_element.get_psets(entity).items()}


def _faults(bundle, record):
    """Validation errors. Without the record the junctions still name details and grids that only it carried."""
    return [p for p in _errors(bundle) if record or not p.path.startswith("junctions/")]


def _export(tmp_path, properties=PROPERTIES, record=True):
    path = tmp_path / "a.ifc"
    export_ifc(_bundle(tmp_path, properties), path)
    if not record:
        ifc = ifcopenshell.open(str(path))
        ifcopenshell.api.pset.remove_pset(ifc, product=ifc.by_type("IfcProject")[0], pset=_bundle_set(ifc))
        ifc.write(str(path))
    return path


def test_export_writes_attributes_property_sets_and_quantities(tmp_path):
    ifc = ifcopenshell.open(str(_export(tmp_path)))
    wall, slab = _entity(ifc, WALL_OPENING), _entity(ifc, SLAB_OPENING)
    assert (wall.Description, wall.ObjectType, wall.Tag) == ("Structural opening", "structural opening", "O-01")
    assert slab.ObjectType == "service riser"
    sets = _sets(wall)
    assert sets["Pset_OpeningElementCommon"] == {"Purpose": "Door", "FireExit": True}
    assert sets["Acme_Opening"] == {"LintelMark": "L-07"}
    assert sets["Acme_OpeningQuantities"] == {"RevealArea": 1.32}
    assert _sets(slab)["Pset_OpeningElementCommon"] == {"Purpose": "Services"}
    for entity in (wall, slab):
        assert not set(ifc_attributes.KEYS) & set(_sets(entity).get("OEBF_Properties", {}))


@pytest.mark.parametrize("record", [True, False], ids=["record", "no-record"])
def test_a_round_trip_keeps_opening_properties(tmp_path, record):
    back, again = tmp_path / "back.oebf", tmp_path / "again.oebf"
    import_ifc(_export(tmp_path, record=record), back)
    assert _properties(back) == PROPERTIES
    export_ifc(back, tmp_path / "b.ifc")
    import_ifc(tmp_path / "b.ifc", again)
    assert _properties(again) == PROPERTIES
    assert _faults(back, record) == [] and _faults(again, record) == []


@pytest.mark.parametrize("record", [True, False], ids=["record", "no-record"])
def test_type_name_and_another_class_s_common_property_use_oebf_properties(tmp_path, record):
    props = {i: {"fire_rating": "FD30", "ifc_type_name": "Door opening"} for i in PROPERTIES}
    path = _export(tmp_path, props, record)
    ifc = ifcopenshell.open(str(path))
    for opening_id in props:
        assert _sets(_entity(ifc, opening_id))["OEBF_Properties"] == props[opening_id]
        assert "Pset_WallCommon" not in _sets(_entity(ifc, opening_id))
    back = tmp_path / "back.oebf"
    import_ifc(path, back)
    assert _properties(back) == props
    assert _faults(back, record) == []


def test_an_edited_ifc_attribute_wins_over_the_restored_record(tmp_path):
    path = _export(tmp_path)
    ifc = ifcopenshell.open(str(path))
    _entity(ifc, SLAB_OPENING).ObjectType = "edited"
    ifc.write(str(path))
    back = tmp_path / "back.oebf"
    import_ifc(path, back)
    assert _opening(back, SLAB_OPENING)["properties"] == {**PROPERTIES[SLAB_OPENING], "ifc_object_type": "edited"}


def test_a_restored_slab_opening_takes_the_bundle_s_keys(tmp_path):
    back = tmp_path / "back.oebf"
    _set_mapping(back, property_sets={"why": _target("Pset_OpeningElementCommon", "Purpose")})
    import_ifc(_export(tmp_path), back)
    for opening_id, props in PROPERTIES.items():
        expected = {("why" if k == "purpose" else k): v for k, v in props.items()}
        assert _opening(back, opening_id)["properties"] == expected
    assert _mapping(back)["property_sets"]["why"] == _target("Pset_OpeningElementCommon", "Purpose")
    assert _errors(back) == []


@pytest.mark.parametrize("record", [True, False], ids=["record", "no-record"])
def test_an_opening_with_nothing_to_keep_has_no_properties(tmp_path, record):
    back = tmp_path / "back.oebf"
    import_ifc(_export(tmp_path, {}, record), back)
    for opening_id in PROPERTIES:
        assert "properties" not in _opening(back, opening_id)


def test_a_boolean_cut_has_no_properties(tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(REPO / "fixtures" / "ifc" / "wall-box-cut.ifc", out)
    openings = [_json(f) for f in (out / "openings").glob("*.json")]
    assert openings and not any("properties" in o for o in openings)
