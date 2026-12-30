"""#382: valid JSON of the wrong type in a property of OEBF_Bundle is ignored with a warning; it never stops an
import."""

import json
import pathlib

import ifcopenshell
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

EXAMPLE = pathlib.Path(__file__).parent.parent.parent / "example" / "terraced-house.oebf"
WALL, PATH, PROFILE = "element-wall-north-gf", "path-wall-north-gf", "profile-cavity-250"
OBJECT_KEYS = ("Details", "Elements", "Slabs", "Openings", "Objects", "Symbols", "Paths", "Profiles", "Mapping")
ARRAY_KEYS = ("Grids", "Levels", "Materials")
KINDS = {**{k: "object" for k in OBJECT_KEYS}, **{k: "array" for k in ARRAY_KEYS}}
WRONG = {"object": [1, 2], "array": {"a": 1}}


def _json(path):
    return json.loads(path.read_text())


def _errors(out):
    return [f for f in validate_bundle(out) if f.severity == "error"]


def _ids(folder):
    return {f.stem for f in folder.glob("*.json")}


@pytest.fixture(scope="module")
def exported(tmp_path_factory):
    path = tmp_path_factory.mktemp("export") / "a.ifc"
    export_ifc(EXAMPLE, path)
    return path


def _bundle_set(ifc):
    return next(p for p in ifc.by_type("IfcPropertySet") if p.Name == "OEBF_Bundle")


def _read(exported, key):
    """The decoded value of one OEBF_Bundle property of the export (empty when the export has no such property)."""
    props = {p.Name: p for p in _bundle_set(ifcopenshell.open(str(exported))).HasProperties}
    if key not in props:
        return {} if KINDS[key] == "object" else []
    return json.loads(props[key].NominalValue.wrappedValue)


def _edited(exported, tmp_path, values):
    """A copy of the export with these OEBF_Bundle properties set to the JSON of the values, added when absent."""
    ifc = ifcopenshell.open(str(exported))
    pset = _bundle_set(ifc)
    props = {p.Name: p for p in pset.HasProperties}
    for key, value in values.items():
        text = ifc.create_entity("IfcText", json.dumps(value))
        if key in props:
            props[key].NominalValue = text
        else:
            new = ifc.create_entity("IfcPropertySingleValue", Name=key, NominalValue=text)
            pset.HasProperties = [*pset.HasProperties, new]
    path = tmp_path / "edited.ifc"
    ifc.write(str(path))
    return path


def _import(exported, tmp_path, capsys, values):
    source = _edited(exported, tmp_path, values)
    capsys.readouterr()
    out = tmp_path / "back.oebf"
    import_ifc(source, out)
    return out, capsys.readouterr().out


def test_an_untouched_export_warns_of_nothing_in_the_bundle_set(exported, tmp_path, capsys):
    capsys.readouterr()
    import_ifc(exported, tmp_path / "back.oebf")
    assert "OEBF_Bundle." not in capsys.readouterr().out


@pytest.mark.parametrize("key", [*OBJECT_KEYS, *ARRAY_KEYS])
def test_a_wrong_container_is_ignored(exported, tmp_path, capsys, key):
    _, printed = _import(exported, tmp_path, capsys, {key: WRONG[KINDS[key]]})
    assert f"OEBF_Bundle.{key} is not a JSON {KINDS[key]}; ignored" in printed


@pytest.mark.parametrize("key, value", [("Elements", None), ("Paths", 7), ("Profiles", "x"),
                                        ("Grids", None), ("Levels", 7), ("Materials", "x")])
def test_a_scalar_in_place_of_a_container_is_ignored(exported, tmp_path, capsys, key, value):
    _, printed = _import(exported, tmp_path, capsys, {key: value})
    assert f"OEBF_Bundle.{key} is not a JSON {KINDS[key]}; ignored" in printed


def test_with_every_key_wrong_the_walls_come_from_their_ifc_geometry(exported, tmp_path, capsys):
    out, printed = _import(exported, tmp_path, capsys, {key: WRONG[kind] for key, kind in KINDS.items()})
    for key, kind in KINDS.items():
        assert f"OEBF_Bundle.{key} is not a JSON {kind}; ignored" in printed
    assert _ids(out / "elements")
    # the junctions come from their own property sets and still name the detail, grid and level that were ignored
    dangling = {"detail-missing", "location-grid", "location-level"}
    assert [f for f in _errors(out) if f.code not in dangling] == []


@pytest.mark.parametrize("bad", [{"bad-a": 1}, {"bad-a": 1, "bad-b": "x"}], ids=["one", "two"])
@pytest.mark.parametrize("key", OBJECT_KEYS)
def test_a_wrong_entry_of_an_object_is_ignored(exported, tmp_path, capsys, key, bad):
    _, printed = _import(exported, tmp_path, capsys, {key: {**_read(exported, key), **bad}})
    if key == "Mapping":
        assert "of the wrong type ignored" not in printed
    else:
        count = "1 entry" if len(bad) == 1 else "2 entries"
        assert f"OEBF_Bundle.{key}: {count} of the wrong type ignored" in printed


@pytest.mark.parametrize("bad", [[3], [3, {"id": [1]}]], ids=["one", "two"])
@pytest.mark.parametrize("key", ARRAY_KEYS)
def test_a_wrong_entry_of_an_array_is_ignored(exported, tmp_path, capsys, key, bad):
    _, printed = _import(exported, tmp_path, capsys, {key: [*bad, *_read(exported, key)]})
    count = "1 entry" if len(bad) == 1 else "2 entries"
    assert f"OEBF_Bundle.{key}: {count} of the wrong type ignored" in printed


def test_good_entries_beside_a_bad_one_are_still_restored(exported, tmp_path, capsys):
    values = {key: {**_read(exported, key), "bad-a": 1} for key in ("Details", "Elements", "Paths", "Profiles")}
    values["Grids"] = [3, *_read(exported, "Grids")]
    out, _ = _import(exported, tmp_path, capsys, values)
    for folder in ("details", "grids"):
        assert _ids(out / folder) == _ids(EXAMPLE / folder)
    assert _json(out / "elements" / f"{WALL}.json")["properties"]["fire_rating"] == "REI 60"
    assert _json(out / "paths" / f"{PATH}.json") == _json(EXAMPLE / "paths" / f"{PATH}.json")
    assert (out / "profiles" / f"{PROFILE}.json").is_file()


@pytest.mark.parametrize("key, record, field, value", [
    ("Elements", WALL, "path_id", [PATH]),
    ("Elements", WALL, "parent_group_id", ["storey-gf"]),
    ("Profiles", PROFILE, "svg", 5),
    ("Paths", PATH, "segments", 5),
    ("Paths", PATH, "segments", [1]),
], ids=["path_id", "parent_group_id", "svg", "segments-number", "segments-entry"])
def test_a_wrong_type_inside_a_record_does_not_stop_the_import(exported, tmp_path, capsys, key, record, field, value):
    records = _read(exported, key)
    records[record][field] = value
    out, _ = _import(exported, tmp_path, capsys, {key: records})   # a path is written as recorded: errors allowed
    assert (out / "model.json").is_file()
