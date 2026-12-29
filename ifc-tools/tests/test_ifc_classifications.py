"""IFC classification references kept as `classifications` (#322, #354): rules in
docs/plans/2026-12-19-ifc-classifications.md and docs/plans/2026-12-29-ifc-classifications-354.md, expected lists in
fixtures/ifc/classifications.json (shared with the browser importer)."""
import json
import shutil
from pathlib import Path

import ifcopenshell
import ifcopenshell.guid
import ifcopenshell.util.element
import pytest

from oebf import ifc_classifications
from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.ifc_merge import merge_bundle
from oebf.validate import validate_bundle

REPO = Path(__file__).resolve().parents[2]
CASES = json.loads((REPO / "fixtures" / "ifc" / "classifications.json").read_text())["cases"]
IFC4 = REPO / "fixtures" / "ifc" / "classification-ifc4.ifc"
WALL_ID = "18a5wkkgD1HvggCfKqoAmV"
FOLDERS = ("elements", "slabs", "objects", "openings", "spaces")


def _by_global_id(out):
    found = {}
    for folder in FOLDERS:
        for f in sorted((out / folder).glob("*.json")) if (out / folder).is_dir() else []:
            doc = json.loads(f.read_text())
            gid = (doc.get("provenance") or {}).get("global_id")
            if gid:
                found[gid] = doc
    return found


def _storeys(out):
    docs = [json.loads(f.read_text()) for f in sorted((out / "groups").glob("*.json"))]
    return {d["name"]: d for d in docs if d.get("ifc_type") == "IfcBuildingStorey"}


def _model(out):
    return json.loads((out / "model.json").read_text())


def _nodes(node):
    yield node
    for child in node.get("children", []):
        if isinstance(child, dict):
            yield from _nodes(child)


def _library(out):
    return json.loads((out / "materials" / "library.json").read_text())["materials"]


def _lists(out):
    """Every classified thing of a bundle, keyed as the cases of classifications.json."""
    hierarchy = _model(out)["hierarchy"]
    return {
        "entities": {gid: d["classifications"] for gid, d in _by_global_id(out).items() if "classifications" in d},
        "storeys": {n: g["classifications"] for n, g in _storeys(out).items() if "classifications" in g},
        "project": hierarchy.get("classifications"),
        "nodes": {n["name"]: n["classifications"] for n in list(_nodes(hierarchy))[1:] if "classifications" in n},
        "materials": {m["name"]: m["classifications"] for m in _library(out) if "classifications" in m},
    }


def _expected(case):
    return {key: case[key] for key in ("entities", "storeys", "project", "nodes", "materials")}


def _case(name):
    return next(c for c in CASES if c["file"].endswith(name))


def _errors(out):
    return [p for p in validate_bundle(out) if p.severity == "error"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: Path(c["file"]).name)
def test_import_gives_the_expected_lists(case, tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(REPO / case["file"], out)
    assert _lists(out) == _expected(case)
    model = _model(out)
    assert "site" not in model and "building" not in model
    assert _errors(out) == []


def test_old_classification_properties_are_not_written(tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(IFC4, out)
    props = _by_global_id(out)[WALL_ID]["properties"]
    assert not {"classification", "classification_system", "archicad_classification"} & set(props)


@pytest.mark.parametrize("name", ["classification-ifc4.ifc", "classification-ifc2x3.ifc"])
def test_round_trip_keeps_the_lists(name, tmp_path):
    first = tmp_path / "first.oebf"
    import_ifc(REPO / "fixtures" / "ifc" / name, first)
    ifc_path = tmp_path / "round.ifc"
    export_ifc(first, ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    refs = [r for r in ifc.by_type("IfcClassificationReference") if r.Location]
    assert "https://uniclass.thenbs.com/taxon/ef_25_10" in {r.Location for r in refs}

    second = tmp_path / "second.oebf"
    import_ifc(ifc_path, second)
    case = _case(name)
    got, want = _lists(second), _expected(case)
    walls = [d for d in _by_global_id(second).values() if d["provenance"]["ifc_class"] == "IfcWall"]
    assert len(walls) == 1
    assert walls[0]["classifications"] == want.pop("entities")[WALL_ID]
    assert list(got.pop("entities").values()) == [walls[0]["classifications"]]
    assert got == want
    assert _errors(second) == []


def _used_material(bundle):
    """The id of a material the export of the terraced house writes."""
    profile = json.loads((bundle / "profiles" / "profile-cavity-250.json").read_text())
    return profile["assembly"][0]["material_id"]


def _house(tmp_path):
    bundle = tmp_path / "house.oebf"
    shutil.copytree(REPO / "example" / "terraced-house.oebf", bundle)
    return bundle


def _edit(path, change):
    doc = json.loads(path.read_text())
    change(doc)
    path.write_text(json.dumps(doc))


NEW = {"system": "Uniclass 2015", "system_edition": "v1.33", "system_edition_date": "2023-07-01", "identification": "A"}
OLD = {"system": "Uniclass 2015", "system_edition": "v1.10", "system_edition_date": "2018-07-01", "identification": "B"}


def test_materials_and_two_editions_of_a_system_are_written(tmp_path):
    bundle = _house(tmp_path)
    mid = _used_material(bundle)
    _edit(bundle / "materials" / "library.json",
          lambda d: next(m for m in d["materials"] if m["id"] == mid).update(classifications=[NEW, OLD]))
    _edit(bundle / "model.json", lambda d: d["hierarchy"].update(classifications=[NEW]))
    out = tmp_path / "a.ifc"
    export_ifc(bundle, out)
    ifc = ifcopenshell.open(str(out))
    assert sorted((c.Name, c.Edition, c.EditionDate) for c in ifc.by_type("IfcClassification")) == [
        ("Uniclass 2015", "v1.10", "2018-07-01"), ("Uniclass 2015", "v1.33", "2023-07-01")]
    assert len(ifc.by_type("IfcClassificationReference")) == 2   # the project and the material share one
    rels = ifc.by_type("IfcExternalReferenceRelationship")
    assert [r.RelatingReference.Identification for r in rels] == ["A", "B"]
    named = {m for m in ifc.by_type("IfcMaterial") if m.Name == rels[0].RelatedResourceObjects[0].Name}
    assert all(set(r.RelatedResourceObjects) == named and r.Name is None and r.Description is None for r in rels)
    [rel] = ifc.by_type("IfcRelAssociatesClassification")
    assert [e.is_a() for e in rel.RelatedObjects] == ["IfcProject"]


def test_an_older_bundles_site_and_building_lists_are_exported(tmp_path):
    bundle = _house(tmp_path)
    _edit(bundle / "model.json",
          lambda d: d.update(site={"classifications": [NEW]}, building={"classifications": [OLD]}))
    out = tmp_path / "a.ifc"
    export_ifc(bundle, out)
    ifc = ifcopenshell.open(str(out))
    got = {rel.RelatingClassification.Identification: [e.is_a() for e in rel.RelatedObjects]
           for rel in ifc.by_type("IfcRelAssociatesClassification")}
    assert got == {"A": ["IfcSite"], "B": ["IfcBuilding"]}


def test_merging_unites_the_project_node_and_material_lists(tmp_path):
    ifc = ifcopenshell.open(str(IFC4))
    source = ifc.create_entity("IfcClassification", Name="Extra")
    ref = ifc.create_entity("IfcClassificationReference", Identification="X", ReferencedSource=source)
    site = next(s for s in ifc.by_type("IfcSite") if s.Name == "Site")
    ifc.create_entity("IfcRelAssociatesClassification", GlobalId=ifcopenshell.guid.new(),
                      RelatedObjects=[ifc.by_type("IfcProject")[0], site], RelatingClassification=ref)
    brick = next(m for m in ifc.by_type("IfcMaterial") if m.Name == "Brick")
    ifc.create_entity("IfcExternalReferenceRelationship", RelatingReference=ref, RelatedResourceObjects=[brick])
    ifc.write(str(tmp_path / "other.ifc"))

    dest, src = tmp_path / "dest.oebf", tmp_path / "src.oebf"
    import_ifc(IFC4, dest)
    import_ifc(tmp_path / "other.ifc", src)
    merge_bundle(src, dest)
    want = _expected(_case("classification-ifc4.ifc"))
    extra = {"system": "Extra", "identification": "X"}
    want["project"] = want["project"] + [extra]
    want["nodes"] = {**want["nodes"], "Site": want["nodes"]["Site"] + [extra]}
    want["materials"] = {**want["materials"], "Brick": want["materials"]["Brick"] + [extra]}
    assert _lists(dest) == want
    merge_bundle(src, dest)
    assert _lists(dest) == want
    assert _errors(dest) == []


@pytest.mark.parametrize("field", ["system_source", "system_edition", "system_edition_date", "system_uri"])
def test_the_schema_refuses_a_system_field_without_system(field, tmp_path):
    bundle = _house(tmp_path)
    mid = _used_material(bundle)
    _edit(bundle / "materials" / "library.json",
          lambda d: next(m for m in d["materials"] if m["id"] == mid)
          .update(classifications=[{"identification": "A", field: "x"}]))
    assert _errors(bundle)
    assert ifc_classifications.clean_items([{"identification": "A", field: "x"}]) == [{"identification": "A"}]


def test_a_file_with_no_classifications_leaves_nothing(tmp_path):
    first = tmp_path / "plain.ifc"
    export_ifc(REPO / "example" / "terraced-house.oebf", first)
    out = tmp_path / "out.oebf"
    import_ifc(first, out)
    files = [f for f in out.rglob("*.json") if "schema" not in f.parts]
    assert files and not [f for f in files if '"classifications"' in f.read_text()]


def test_recorded_materials_are_dropped_when_an_export_fails(tmp_path):
    bundle = _house(tmp_path)
    (bundle / "model.json").write_text(json.dumps({**_model(bundle), "elements": [], "slabs": 1}))
    with pytest.raises(TypeError):
        export_ifc(bundle, tmp_path / "a.ifc")
    assert ifc_classifications.written_materials() == {}
    assert ifc_classifications._WRITTEN.get() is None


def test_no_classifications_means_no_classification_entities(tmp_path):
    out = tmp_path / "plain.ifc"
    export_ifc(REPO / "example" / "terraced-house.oebf", out)
    ifc = ifcopenshell.open(str(out))
    for cls in ("IfcClassification", "IfcClassificationReference", "IfcRelAssociatesClassification",
                "IfcExternalReferenceRelationship"):
        assert ifc.by_type(cls) == []


def test_archicad_target_does_not_repeat_an_archicad_classification(tmp_path):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(REPO / "example" / "terraced-house.oebf", bundle)
    path = next(p for p in sorted((bundle / "elements").glob("*.json")) if json.loads(p.read_text()).get("ifc_type") == "IfcWall")
    doc = json.loads(path.read_text())
    doc["classifications"] = [{"system": "ARCHICAD Classification", "identification": "Wall", "name": "Wall"}]
    path.write_text(json.dumps(doc))
    out = tmp_path / "a.ifc"
    export_ifc(bundle, out, target="archicad")
    ifc = ifcopenshell.open(str(out))
    wall = next(w for w in ifc.by_type("IfcWall")
                if ifcopenshell.util.element.get_pset(w, "OEBF_Element", "OebfId") == doc["id"])
    rels = [r for r in wall.HasAssociations if r.is_a("IfcRelAssociatesClassification")
            and "archicad" in (r.RelatingClassification.ReferencedSource.Name or "").lower()]
    assert len(rels) == 1
    other = [w for w in ifc.by_type("IfcWall") if w != wall][0]
    assert sum(1 for r in other.HasAssociations if r.is_a("IfcRelAssociatesClassification")) == 1


def test_materials_that_share_an_item_each_keep_their_own_order(tmp_path):
    ifc = ifcopenshell.file(schema="IFC4")
    a, b = {"identification": "A"}, {"identification": "B"}
    first, second = ifc.create_entity("IfcMaterial", Name="First"), ifc.create_entity("IfcMaterial", Name="Second")
    ifc_classifications.write_classifications(ifc, [], [([first], [b]), ([second], [a, b])])
    assert ifc_classifications.material_classifications(ifc) == {first.id(): [b], second.id(): [a, b]}
    assert len(ifc.by_type("IfcExternalReferenceRelationship")) == 2
