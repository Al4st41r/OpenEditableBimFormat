"""#353: an import reuses the property keys of the bundle's ifc/mapping.json, keeps what that file says, and a
re-imported OEBF export gets its mapping back (from OEBF_Bundle.Mapping, or from its own property sets)."""

import json
import pathlib
import shutil
import subprocess

import ifcopenshell
import ifcopenshell.api.pset
import ifcopenshell.util.element as ifc_element
import pytest
from click.testing import CliRunner

from oebf import ifc_mapping
from oebf.cli import cli
from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _box_wall, _extrusion, _product, _rect
from test_ifc_import_shapes import _file

EXAMPLE = pathlib.Path(__file__).parent.parent.parent / "example" / "terraced-house.oebf"
WALL = "element-wall-north-gf"
STANDARD = json.loads((EXAMPLE / "ifc" / "mapping.json").read_text())["property_sets"]


def _json(path):
    return json.loads(path.read_text())


def _errors(out):
    return [f for f in validate_bundle(out) if f.severity == "error"]


def _mapping(bundle):
    return _json(bundle / "ifc" / "mapping.json")


def _set_mapping(bundle, **sections):
    (bundle / "ifc").mkdir(parents=True, exist_ok=True)
    doc = {"$schema": ifc_mapping.SCHEMA, "type": "IfcMapping", **sections}
    (bundle / "ifc" / "mapping.json").write_text(json.dumps(doc, indent=2))
    return doc


def _target(pset, name, **extra):
    return {"pset": pset, "name": name, **extra}


def _pset(ifc, product, name, **properties):
    pset = ifcopenshell.api.pset.add_pset(ifc, product=product, name=name)
    ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties=properties)


def _foreign(path, ifc_class="IfcWall", sets=None):
    ifc, context, _, storey = _file()
    if ifc_class == "IfcWall":
        product = _box_wall(ifc, storey, context)
    else:
        product = _product(ifc, storey, context, ifc_class, [_extrusion(ifc, _rect(ifc, 4, 3), 0.2)])
    for name, properties in (sets or {"Pset_WallCommon": {"FireRating": "REI 90"}}).items():
        _pset(ifc, product, name, **properties)
    ifc.write(str(path))
    return path


def _only_properties(out):
    (f,) = [*(out / "elements").glob("*.json"), *(out / "slabs").glob("*.json")]   # a rectangle IfcSlab is a Slab (#384)
    return _json(f)["properties"]


@pytest.fixture
def source(tmp_path):
    out = tmp_path / "source.oebf"
    shutil.copytree(EXAMPLE, out)
    return out


def _export(bundle, path):
    export_ifc(bundle, path)
    return path


def _bundle_set(ifc):
    return next(p for p in ifc.by_type("IfcPropertySet") if p.Name == "OEBF_Bundle")


def _edit_mapping_property(path, text):
    """Replace the text of OEBF_Bundle.Mapping in an export, or remove the property when `text` is None."""
    ifc = ifcopenshell.open(str(path))
    pset = _bundle_set(ifc)
    (prop,) = [p for p in pset.HasProperties if p.Name == "Mapping"]
    if text is None:
        pset.HasProperties = [p for p in pset.HasProperties if p != prop]
    else:
        prop.NominalValue = ifc.create_entity("IfcText", text)
    ifc.write(str(path))


def _wall_psets(path):
    return {ifc_element.get_pset(w, "OEBF_Element", "OebfId"):
            {name: {k: v for k, v in props.items() if k != "id"} for name, props in ifc_element.get_psets(w).items()}
            for w in ifcopenshell.open(str(path)).by_type("IfcWall")}


def test_the_bundle_s_custom_key_is_reused_and_the_rest_of_the_mapping_is_kept(tmp_path):
    out = tmp_path / "out.oebf"
    kept = _set_mapping(out, description="Mine", classes={"IfcWall": "IfcWallStandardCase"},
                        property_sets={"my_fire": _target("Pset_WallCommon", "FireRating")},
                        materials={"mat-elsewhere": "Brick"})
    import_ifc(_foreign(tmp_path / "in.ifc"), out)
    assert _only_properties(out)["my_fire"] == "REI 90"
    assert "fire_rating" not in _only_properties(out)
    assert _mapping(out) == kept


def test_a_common_set_property_takes_the_key_of_the_same_name_in_another_common_set(tmp_path):
    out = tmp_path / "out.oebf"
    _set_mapping(out, property_sets={"my_fire": _target("Pset_WallCommon", "FireRating")})
    import_ifc(_foreign(tmp_path / "in.ifc", "IfcSlab", {"Pset_SlabCommon": {"FireRating": "REI 30"}}), out)
    assert _only_properties(out)["my_fire"] == "REI 30"
    assert _mapping(out)["property_sets"] == {"my_fire": _target("Pset_WallCommon", "FireRating")}


def test_a_key_the_bundle_uses_for_another_property_is_not_taken(tmp_path):
    out = tmp_path / "out.oebf"
    _set_mapping(out, property_sets={"fire_rating": _target("Pset_Mine", "Rating")})
    import_ifc(_foreign(tmp_path / "in.ifc", sets={"Pset_WallCommon": {"FireRating": "REI 90"},
                                                   "Pset_Mine": {"Rating": "A"}}), out)
    props = _only_properties(out)
    assert props["fire_rating"] == "A" and props["pset_wall_common_fire_rating"] == "REI 90"
    assert _mapping(out)["property_sets"]["fire_rating"] == _target("Pset_Mine", "Rating")


def test_into_reuses_custom_keys_and_keeps_classes_materials_and_description(tmp_path):
    out = tmp_path / "existing.oebf"
    import_ifc(_foreign(tmp_path / "a.ifc", sets={"Pset_WallCommon": {"FireRating": "REI 90"}}), out)
    material = _json(out / "materials" / "library.json")["materials"][0]["id"]
    kept = _set_mapping(out, description="Mine", classes={"IfcWall": "IfcWallStandardCase"},
                        property_sets={"my_fire": _target("Pset_WallCommon", "FireRating")},
                        materials={material: "Brick"})
    second = _foreign(tmp_path / "b.ifc", sets={"Pset_WallCommon": {"FireRating": "REI 15", "Reference": "R1"}})
    result = CliRunner().invoke(cli, ["ifc-import", str(second), "--into", str(out)])
    assert result.exit_code == 0, result.output
    walls = [_json(f)["properties"] for f in (out / "elements").glob("*.json")]
    assert [w["my_fire"] for w in walls if w.get("reference") == "R1"] == ["REI 15"]
    assert not any("fire_rating" in w for w in walls if w.get("reference") == "R1")
    kept["property_sets"]["reference"] = _target("Pset_WallCommon", "Reference")
    assert _mapping(out) == kept
    assert _errors(out) == []


def test_export_carries_the_mapping_last_and_only_when_there_is_one(source, tmp_path):
    names = [p.Name for p in _bundle_set(ifcopenshell.open(str(_export(source, tmp_path / "a.ifc")))).HasProperties]
    assert names[-1] == "Mapping"
    (source / "ifc" / "mapping.json").write_text(json.dumps({"classes": {}, "property_sets": {}, "materials": {}}))
    names = [p.Name for p in _bundle_set(ifcopenshell.open(str(_export(source, tmp_path / "b.ifc")))).HasProperties]
    assert "Mapping" not in names


def test_export_import_export_keeps_the_mapping_and_the_wall_property_sets(source, tmp_path):
    first = _export(source, tmp_path / "a.ifc")
    back = tmp_path / "back.oebf"
    import_ifc(first, back)
    assert _mapping(back)["property_sets"] == STANDARD
    assert _mapping(back)["description"] == _mapping(source)["description"]
    second = _export(back, tmp_path / "b.ifc")
    assert _wall_psets(first) == _wall_psets(second)
    assert _errors(back) == []


def _add_quantity(bundle):
    doc = _mapping(bundle)
    doc["property_sets"]["net_volume"] = _target("Qto_WallBaseQuantities", "NetVolume", quantity="volume", unit="m3")
    (bundle / "ifc" / "mapping.json").write_text(json.dumps(doc))
    path = bundle / "elements" / f"{WALL}.json"
    element = _json(path)
    element["properties"]["net_volume"] = 3.25
    path.write_text(json.dumps(element))


def _volumes(path):
    return [q.VolumeValue for s in ifcopenshell.open(str(path)).by_type("IfcElementQuantity")
            if s.Name == "Qto_WallBaseQuantities" for q in s.Quantities if q.Name == "NetVolume"]


@pytest.mark.parametrize("old", [False, True])
def test_a_source_quantity_survives_a_round_trip(source, tmp_path, old):
    _add_quantity(source)
    first = _export(source, tmp_path / "a.ifc")
    if old:
        _edit_mapping_property(first, None)
    back = tmp_path / "back.oebf"
    import_ifc(first, back)
    assert _mapping(back)["property_sets"]["net_volume"]["quantity"] == "volume"
    assert _volumes(_export(back, tmp_path / "b.ifc")) == [3.25]


def test_an_export_without_the_mapping_is_recovered_from_its_property_sets(source, tmp_path):
    first = _export(source, tmp_path / "a.ifc")
    _edit_mapping_property(first, None)
    back = tmp_path / "back.oebf"
    import_ifc(first, back)
    assert _mapping(back)["property_sets"] == STANDARD   # acoustic_rating_Rw finds AcousticRating by its value
    assert _wall_psets(_export(back, tmp_path / "b.ifc")) == _wall_psets(first)
    assert _errors(back) == []


@pytest.mark.parametrize("old", [False, True])
def test_a_restored_element_takes_the_bundle_s_keys(source, tmp_path, old):
    first = _export(source, tmp_path / "a.ifc")
    if old:
        _edit_mapping_property(first, None)
    back = tmp_path / "back.oebf"
    mine = {"fire_rating": _target("Pset_Mine", "Other"), "rw": _target("Pset_WallCommon", "AcousticRating")}
    _set_mapping(back, property_sets=mine)
    import_ifc(first, back)
    original = _json(source / "elements" / f"{WALL}.json")["properties"]
    props = _json(back / "elements" / f"{WALL}.json")["properties"]
    assert props["rw"] == original["acoustic_rating_Rw"] and "acoustic_rating_Rw" not in props
    assert props["pset_wall_common_fire_rating"] == original["fire_rating"] and "fire_rating" not in props
    sets = _mapping(back)["property_sets"]
    assert {k: sets[k] for k in mine} == mine
    assert sets["pset_wall_common_fire_rating"] == _target("Pset_WallCommon", "FireRating")


def test_the_file_s_materials_are_added_only_for_materials_in_the_library(source, tmp_path):
    material = _json(source / "materials" / "library.json")["materials"][0]["id"]
    doc = _mapping(source)
    doc["classes"] = {"IfcWall": "IfcWallStandardCase"}
    doc["materials"] = {material: "Known", "mat-unknown": "Unknown"}
    (source / "ifc" / "mapping.json").write_text(json.dumps(doc))
    back = tmp_path / "back.oebf"
    import_ifc(_export(source, tmp_path / "a.ifc"), back)
    assert _mapping(back)["materials"] == {material: "Known"}
    assert _mapping(back)["classes"] == {"IfcWall": "IfcWallStandardCase"}
    assert _errors(back) == []


@pytest.mark.parametrize("text", [
    "{not json", "[1, 2]", "null", "7", "[" * 100000,
    json.dumps({"classes": [1], "property_sets": "x", "materials": {"a": 3}, "description": 4}),
    json.dumps({"property_sets": {"a": 1, "b": {"pset": 2, "name": "n"}, "c": {"pset": "p", "name": "n", "unit": []},
                                  "d": {"pset": "p", "name": "n", "quantity": {}}}, "classes": {"IfcWall": 1}}),
])
def test_a_malformed_mapping_in_the_file_is_ignored(source, tmp_path, text):
    first = _export(source, tmp_path / "a.ifc")
    _edit_mapping_property(first, text)
    back = tmp_path / "back.oebf"
    import_ifc(first, back)
    assert _errors(back) == []


def test_sanitise_keeps_only_what_the_schema_allows():
    got = ifc_mapping.sanitise({
        "description": "d", "extra": 1,
        "classes": {"IfcWall": "IfcWallStandardCase", "IfcSlab": "Slab; DROP"},
        "property_sets": {"ok": {"pset": "p", "name": "n", "quantity": "area", "unit": "m2", "more": 1},
                          "bad_unit": {"pset": "p", "name": "n", "unit": "ft"},
                          "ifc_tag": {"pset": "p", "name": "n"}},
        "materials": {"m": "Brick", "n": ""}})
    assert got == {"description": "d", "classes": {"IfcWall": "IfcWallStandardCase"},
                   "property_sets": {"ok": {"pset": "p", "name": "n", "quantity": "area", "unit": "m2"}},
                   "materials": {"m": "Brick"}}


@pytest.mark.parametrize("text", ["{oops", "[1]"])
def test_an_unreadable_mapping_is_left_untouched(tmp_path, capsys, text):
    out = tmp_path / "out.oebf"
    (out / "ifc").mkdir(parents=True)
    (out / "ifc" / "mapping.json").write_text(text)
    import_ifc(_foreign(tmp_path / "in.ifc"), out)
    assert (out / "ifc" / "mapping.json").read_text() == text
    assert "mapping.json is not a readable JSON object" in capsys.readouterr().out
    result = CliRunner().invoke(cli, ["ifc-import", str(_foreign(tmp_path / "b.ifc")), "--into", str(out)])
    assert result.exit_code == 0, result.output
    assert (out / "ifc" / "mapping.json").read_text() == text


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_python_restores_the_mapping_a_browser_export_carries(tmp_path):
    ifc = tmp_path / "browser.ifc"
    script = pathlib.Path(__file__).parent / "export_with_browser_exporter.mjs"
    subprocess.run(["node", str(script), str(EXAMPLE), str(ifc)], check=True, capture_output=True, text=True)
    import_ifc(ifc, tmp_path / "back.oebf")
    want = json.loads((EXAMPLE / "ifc" / "mapping.json").read_text())
    assert json.loads((tmp_path / "back.oebf" / "ifc" / "mapping.json").read_text()) == want
