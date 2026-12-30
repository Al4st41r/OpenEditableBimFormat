"""Several IFC files imported into one bundle (#327): `oebf ifc-import A.ifc B.ifc -o OUT` and `--into BUNDLE`.

A product whose GlobalId is already in the bundle keeps its first copy (reported as a duplicate, never overwritten);
an assembly group takes the children of both files; storeys merge by GlobalId or by name and elevation; any other id
taken with different content (a profile, say) gets a fresh id and every reference follows. Rules in
`ifc-tools/src/oebf/ifc_merge.py`. The small files are built here; the Simple-Scene check uses the committed
buildingSMART fixtures (CC BY 4.0)."""

import json
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.ifc_importer import import_ifc
from oebf.ifc_merge import merge_bundle
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _box_wall, _extrusion, _product, _rect
from test_ifc_import_shapes import _file

BSDL = Path(__file__).parent / "fixtures" / "buildingsmart"
WALL_GID = "1wAllSharedGlobalId0_1"
ROOF_GID = "2rOofSharedGlobalId0_2"
STOREY_GID = "3sToreyGlobalIdShared3"


def _json(path):
    return json.loads(Path(path).read_text())


def _errors(out):
    return [p for p in validate_bundle(out) if p.severity == "error"]


def _by_gid(out, folder):
    return {(d.get("provenance") or {}).get("global_id"): d
            for d in (_json(f) for f in sorted((out / folder).glob("*.json")))}


def _storey(ifc, name, elevation, gid=None):
    """A storey in the file's building, placed by its Elevation."""
    building = ifc.by_type("IfcBuilding")[0]
    storey = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingStorey", name=name)
    storey.Elevation = elevation
    if gid:
        storey.GlobalId = gid
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=building, products=[storey])
    return storey


def _write(ifc, path):
    ifc.write(str(path))
    return path


def _roof(ifc, storey, context, parts):
    """An IfcRoof with no body of its own, made of `parts` (slabs or beams), in `storey`."""
    roof = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcRoof", name="roof")
    roof.GlobalId = ROOF_GID
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[roof])
    for p in parts:
        ifcopenshell.api.spatial.unassign_container(ifc, products=[p])
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=roof, products=parts)
    return roof


@pytest.fixture
def pair(tmp_path):
    """architecture.ifc and structure.ifc: a shared wall (same GlobalId, different length), a roof assembly with two
    slabs in one and two beams in the other, storeys matched by GlobalId (G) and by name and elevation (L1), one
    storey only in the second (L2), and a wall of the same name but a different thickness in each (so the same
    profile id with different content)."""
    a, context, _, ga = _file()
    ga.Name = "G"
    ga.GlobalId = STOREY_GID
    l1a = _storey(a, "L1", 3.0)
    shared = _box_wall(a, ga, context, length=5.0, name="shared wall")
    shared.GlobalId = WALL_GID
    _box_wall(a, l1a, context, length=4.0, thickness=0.2, name="party")
    s1 = _product(a, ga, context, "IfcSlab", [_extrusion(a, _rect(a, 4, 3, (2, 1.5)), 0.2)], "roof slab 1")
    s2 = _product(a, ga, context, "IfcSlab", [_extrusion(a, _rect(a, 4, 3, (2, 4.5)), 0.2)], "roof slab 2")
    _roof(a, ga, context, [s1, s2])

    b, context, _, gb = _file()
    gb.Name = "G"
    gb.GlobalId = STOREY_GID
    l1b = _storey(b, "L1", 3.0)
    l2b = _storey(b, "L2", 6.0)
    shared_b = _box_wall(b, gb, context, length=9.0, name="shared wall (structure)")
    shared_b.GlobalId = WALL_GID
    _box_wall(b, l1b, context, length=4.0, thickness=0.35, name="party")
    _box_wall(b, l2b, context, length=3.0, name="upper")
    b1 = _product(b, gb, context, "IfcBeam", [_extrusion(b, _rect(b, 0.2, 0.3, (0, 0)), 4.0)], "rafter 1")
    b2 = _product(b, gb, context, "IfcBeam", [_extrusion(b, _rect(b, 0.2, 0.3, (1, 0)), 4.0)], "rafter 2")
    _roof(b, gb, context, [b1, b2])
    return _write(a, tmp_path / "architecture.ifc"), _write(b, tmp_path / "structure.ifc")


@pytest.fixture
def merged(pair, tmp_path):
    a, b = pair
    out = tmp_path / "merged.oebf"
    result = CliRunner().invoke(cli, ["ifc-import", str(a), str(b), "-o", str(out), "--json"])
    assert result.exit_code == 0, result.output
    return out, json.loads(result.stdout)


def test_a_shared_global_id_keeps_the_first_file_and_is_reported(merged):
    out, doc = merged
    walls = _by_gid(out, "elements")
    wall = walls[WALL_GID]
    assert wall["provenance"]["file"] == "architecture.ifc"
    assert wall["description"] == "shared wall"   # not overwritten by the structure file
    assert sum(1 for f in (out / "elements").glob("*.json")
               if _json(f)["provenance"].get("global_id") == WALL_GID) == 1
    dup = [d for d in doc["merge"]["duplicates"] if d["global_id"] == WALL_GID]
    assert dup == [{"global_id": WALL_GID, "id": wall["id"], "ifc_class": "IfcWall",
                    "kept_from": "architecture.ifc", "dropped_from": "structure.ifc"}]
    # the dropped copy's path is not left behind as an orphan, and the kept wall's path is the first file's
    path = _json(out / "paths" / f"{wall['path_id']}.json")
    assert path["segments"][0]["end"]["x"] == pytest.approx(5.0, abs=0.01)
    # one path each for the elements and the slabs (the roof's rectangle IfcSlabs, #384)
    assert len(list((out / "paths").glob("*.json"))) == sum(len(list((out / f).glob("*.json"))) for f in ("elements", "slabs"))


def test_the_assembly_group_holds_the_children_of_both_files(merged):
    out, doc = merged
    roofs = [d for d in _by_gid(out, "groups").values() if d.get("ifc_type") == "IfcRoof"]
    assert len(roofs) == 1
    roof = roofs[0]
    assert roof["provenance"]["file"] == "architecture.ifc"
    docs = {f.stem: f for folder in ("elements", "slabs") for f in (out / folder).glob("*.json")}
    kinds = sorted(_json(docs[c])["ifc_type"] for c in roof["children"])
    assert kinds == ["IfcBeam", "IfcBeam", "IfcSlab", "IfcSlab"]
    assert any(d["global_id"] == ROOF_GID for d in doc["merge"]["duplicates"])


def test_storeys_merge_by_global_id_and_by_name_and_elevation(merged):
    out, _ = merged
    model = _json(out / "model.json")
    storeys = {_json(out / "groups" / f"{s}.json")["name"]: s for s in model["storeys"]}
    assert sorted(storeys) == ["G", "L1", "L2"]
    assert len(model["storeys"]) == 3
    nodes = []

    def walk(n):
        for c in n.get("children", []):
            if isinstance(c, dict):
                nodes.append(c)
                walk(c)

    walk(model["hierarchy"])
    assert sorted(n["name"] for n in nodes if n["type"] == "Storey") == ["G", "L1", "L2"]
    assert len([n for n in nodes if n["type"] == "Site"]) == 1 and len([n for n in nodes if n["type"] == "Building"]) == 1
    # each storey's walls hang from the one storey node, from both files
    l1 = next(n for n in nodes if n.get("name") == "L1")
    files = sorted(_json(out / "elements" / f"{c}.json")["provenance"]["file"] for c in l1["children"] if isinstance(c, str))
    assert files == ["architecture.ifc", "structure.ifc"]
    for c in l1["children"]:
        assert _json(out / "elements" / f"{c}.json")["parent_group_id"] == storeys["L1"]


def test_a_profile_with_the_same_id_and_other_content_is_renamed(merged):
    out, doc = merged
    renamed = [r for r in doc["merge"]["renamed"] if r["kind"] == "profiles"]
    assert renamed, doc["merge"]
    for r in renamed:
        assert r["to"].startswith(r["from"] + "-") and r["file"] == "structure.ifc"
        new = _json(out / "profiles" / f"{r['to']}.json")
        old = _json(out / "profiles" / f"{r['from']}.json")
        assert new["id"] == r["to"] and new != old
        assert new["svg_file"] == f"profiles/{r['to']}.svg" and (out / new["svg_file"]).is_file()
        users = [_json(f) for f in (out / "elements").glob("*.json") if _json(f).get("profile_id") == r["to"]]
        assert users and all(u["provenance"]["file"] == "structure.ifc" for u in users)
        assert all(_json(f)["provenance"]["file"] == "architecture.ifc"
                   for f in (out / "elements").glob("*.json") if _json(f).get("profile_id") == r["from"])


def test_every_entity_names_its_own_file_and_the_bundle_validates(merged):
    out, doc = merged
    files = {}
    for folder in ("elements", "groups"):
        for f in (out / folder).glob("*.json"):
            prov = _json(f).get("provenance")
            if prov:
                files.setdefault(prov["file"], 0)
                files[prov["file"]] += 1
    assert set(files) == {"architecture.ifc", "structure.ifc"}
    assert _errors(out) == []
    assert [r["source"] for r in doc["imports"]] == ["architecture.ifc", "structure.ifc"]
    assert set(doc["merge"]) == {"duplicates", "renamed", "georeference_differs"}
    assert doc["output"] == str(out)
    manifest = _json(out / "manifest.json")
    assert manifest["description"] == "Imported from IFC: architecture.ifc, structure.ifc"


def test_into_an_existing_bundle(pair, tmp_path):
    a, b = pair
    out = tmp_path / "existing.oebf"
    import_ifc(a, out)
    before = {f.name: f.read_text() for f in (out / "elements").glob("*.json")}
    result = CliRunner().invoke(cli, ["ifc-import", str(b), "--into", str(out)])
    assert result.exit_code == 0, result.output
    assert "duplicate product(s) kept from the first file" in result.output
    assert "id(s) renamed" in result.output
    after = {f.name: f.read_text() for f in (out / "elements").glob("*.json")}
    assert all(after[name] == text for name, text in before.items())   # nothing in the bundle is overwritten
    assert len(after) > len(before)
    assert _errors(out) == []


def test_importing_the_same_file_again_changes_nothing(pair, tmp_path):
    a, _ = pair
    out = tmp_path / "again.oebf"
    import_ifc(a, out)
    snapshot = {p.relative_to(out): p.read_bytes() for p in out.rglob("*") if p.is_file() and p.name != "manifest.json"}
    with_tmp = tmp_path / "second.oebf"
    import_ifc(a, with_tmp)
    report = merge_bundle(with_tmp, out)
    assert report["renamed"] == [] and report["georeference_differs"] == []
    assert report["duplicates"] and all(d["kept_from"] == d["dropped_from"] == "architecture.ifc"
                                        for d in report["duplicates"])
    assert {p.relative_to(out): p.read_bytes() for p in out.rglob("*")
            if p.is_file() and p.name != "manifest.json"} == snapshot


def test_one_file_with_output_is_unchanged(pair, tmp_path):
    a, _ = pair
    out = tmp_path / "one.oebf"
    result = CliRunner().invoke(cli, ["ifc-import", str(a), "-o", str(out), "--json"])
    assert result.exit_code == 0, result.output
    doc = json.loads(result.stdout)
    assert doc["output"] == str(out) and "imports" not in doc and "merge" not in doc and doc["source"] == "architecture.ifc"
    text = CliRunner().invoke(cli, ["ifc-import", str(a), "-o", str(tmp_path / "two.oebf")])
    assert text.exit_code == 0 and "Merged" not in text.output and text.output.rstrip().endswith("two.oebf")


@pytest.mark.parametrize("args, message", [
    ([], "not both"),
    (["-o", "OUT", "--into", "INTO"], "not both"),
    (["--into", "MISSING"], "not an OEBF bundle"),
])
def test_output_and_into_are_one_or_the_other(pair, tmp_path, args, message):
    a, _ = pair
    args = [x.replace("OUT", str(tmp_path / "o.oebf")).replace("INTO", str(tmp_path)).replace("MISSING", str(tmp_path / "none"))
            for x in args]
    result = CliRunner().invoke(cli, ["ifc-import", str(a), *args])
    assert result.exit_code == 2
    assert message in result.output


def test_simple_scene_architecture_and_structure(tmp_path):
    """The buildingSMART Simple-Scene files share two proxies, the roof assembly, both sites, the building and the
    storey; the roof holds the architecture's two slabs and the structure's six beams and two beam shoes."""
    out = tmp_path / "scene.oebf"
    files = [BSDL / f"ifc4-Building-{n}.ifc" for n in ("Architecture", "Structural", "Hvac")]
    result = CliRunner().invoke(cli, ["ifc-import", *map(str, files), "-o", str(out), "--json"])
    assert result.exit_code == 0, result.output
    doc = json.loads(result.stdout)
    dups = {(d["global_id"], d["dropped_from"]) for d in doc["merge"]["duplicates"]}
    for gid in ("2F44QMqSH3TOkM$SZoqCBe", "3Fit2Fad92zf2f6aWdJtF5", "2iPwJwpPDCSgMheXwk9cBT"):
        assert (gid, "ifc4-Building-Structural.ifc") in dups
    roof = _json(out / "groups" / "2ipwjwppdcsgmhexwk9cbt.json")
    # the roof's parts are faceted bodies no sweep reproduces, so they are mesh objects (#328)
    kinds = sorted(_json(next(out / d / f"{c}.json" for d in ("elements", "objects") if (out / d / f"{c}.json").exists()))["ifc_type"]
                   for c in roof["children"])
    assert kinds.count("IfcSlab") == 2 and kinds.count("IfcBeam") == 6 and kinds.count("IfcDiscreteAccessory") == 2
    model = _json(out / "model.json")
    assert model["storeys"] == ["storey-00-groundfloor"]
    # 27 swept products before #328: now the floor is a slab and the faceted ones mesh objects (with the kitchen)
    assert len(model["elements"]) == len(set(model["elements"])) == 2
    assert len(model["slabs"]) == 1
    assert len(model["objects"]) == len(set(model["objects"])) == 25
    assert _errors(out) == []


def test_a_storey_with_the_same_name_at_another_height_gets_a_fresh_id(tmp_path):
    a, context, _, ga = _file()
    ga.Name = "L1"
    ga.Elevation = 3.0
    _box_wall(a, ga, context, name="lower")
    b, context, _, gb = _file()
    gb.Name = "L1"
    gb.Elevation = 3.5
    _box_wall(b, gb, context, name="upper")
    out, second = tmp_path / "out.oebf", tmp_path / "b.oebf"
    import_ifc(_write(a, tmp_path / "a.ifc"), out)
    import_ifc(_write(b, tmp_path / "b.ifc"), second)
    report = merge_bundle(second, out)
    model = _json(out / "model.json")
    assert len(model["storeys"]) == 2
    old, new = model["storeys"]
    assert {"kind": "hierarchy", "from": old, "to": new, "file": "b.ifc"} in report["renamed"]
    assert _json(out / "groups" / f"{new}.json")["z_m"] == pytest.approx(3.5)
    upper = next(d for d in _by_gid(out, "elements").values() if d["description"] == "upper")
    assert upper["parent_group_id"] == new
    assert _errors(out) == []
