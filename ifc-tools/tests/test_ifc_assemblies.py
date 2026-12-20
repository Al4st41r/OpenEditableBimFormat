"""IFC assemblies kept as groups with their parts (#324): rules in docs/plans/2026-12-19-ifc-assemblies.md, expected
results in fixtures/ifc/assemblies.json (shared with the browser importer)."""
import json
import shutil
import subprocess
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.element
import pytest

from oebf.ifc_exporter import export_ifc, is_group_class
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

REPO = Path(__file__).resolve().parents[2]
CASES = json.loads((REPO / "fixtures" / "ifc" / "assemblies.json").read_text())["cases"]
BSDL = Path(__file__).parent / "fixtures" / "buildingsmart"
BROWSER_EXPORTER = Path(__file__).with_name("export_with_browser_exporter.mjs")
FOLDERS = ("elements", "slabs", "objects", "groups")
ids = lambda c: Path(c["file"]).name


def _docs(out):
    """id -> (folder, doc) for every entity and group of a bundle."""
    found = {}
    for folder in FOLDERS:
        for f in sorted((out / folder).glob("*.json")) if (out / folder).is_dir() else []:
            doc = json.loads(f.read_text())
            found[doc["id"]] = (folder, doc)
    return found


def _gid(doc):
    return (doc.get("provenance") or {}).get("global_id")


def _groups(out):
    """GlobalId -> {doc, children (GlobalIds), storey name} of the assembly groups of a bundle (not the storey groups,
    nor the IFC groups and systems of #325, nor the container groups of sites and buildings of #326)."""
    docs = _docs(out)
    result = {}
    for folder, doc in docs.values():
        if folder != "groups" or doc.get("ifc_type") in ("IfcBuildingStorey", "IfcSite", "IfcBuilding") \
                or is_group_class(doc.get("ifc_type")):
            continue
        result[_gid(doc)] = {
            "doc": doc,
            "children": [_gid(docs[c][1]) for c in doc["children"]],
            "storey": docs[doc["parent_group_id"]][1]["name"],
        }
    return result


def _errors(out):
    return [p for p in validate_bundle(out) if p.severity == "error"]


@pytest.fixture(scope="module")
def imported(tmp_path_factory):
    out = {}
    for case in CASES:
        bundle = tmp_path_factory.mktemp("asm") / "out.oebf"
        report = import_ifc(REPO / case["file"], bundle)
        out[ids(case)] = (bundle, report)
    return out


# ----- import -----

@pytest.mark.parametrize("case", CASES, ids=ids)
def test_import_gives_the_expected_groups(case, imported):
    bundle, _ = imported[ids(case)]
    found = _groups(bundle)
    assert set(found) == set(case["groups"])
    for gid, expected in case["groups"].items():
        doc = found[gid]["doc"]
        assert doc["ifc_type"] == expected["ifc_type"]
        assert doc["name"] == expected["name"] and doc["description"] == expected["name"]
        assert doc.get("ifc_predefined_type") == expected.get("ifc_predefined_type")
        assert found[gid]["storey"] == expected["storey"]
        assert found[gid]["children"] == expected["children"]
        assert {k: v for k, v in doc["properties"].items() if k != "imported_from_ifc"} == expected["properties"]
        assert doc["properties"]["imported_from_ifc"] is True
        assert doc["provenance"]["ifc_class"] == expected["ifc_type"] and doc["provenance"]["format"] == "ifc"
    model = json.loads((bundle / "model.json").read_text())
    assert sorted(model["groups"]) == sorted(d["doc"]["id"] for d in found.values())
    # a nested group is listed after the group that holds it
    for entry in found.values():
        for child in entry["doc"]["children"]:
            if child in model["groups"]:
                assert model["groups"].index(child) > model["groups"].index(entry["doc"]["id"])
    assert _errors(bundle) == []


@pytest.mark.parametrize("case", CASES, ids=ids)
def test_report_and_parts(case, imported):
    bundle, report = imported[ids(case)]
    by_gid = {p["global_id"]: p for p in report.to_dict()["products"]}
    for gid, outcome in case["report"].items():
        assert by_gid[gid]["outcome"] == "imported" and by_gid[gid]["as"] == outcome
    docs = _docs(bundle)
    kinds = {"elements": "element", "slabs": "slab", "objects": "object"}
    for gid, accepted in case["parts_kind"].items():
        folder, doc = next(v for v in docs.values() if _gid(v[1]) == gid)
        assert kinds[folder] in accepted
        assert doc["parent_group_id"] == "storey-ground"   # a part stays on its storey
    text = report.table()
    assert "3 group" not in text and "folded" in text
    assert "group" in text


# ----- round trips -----

def _browser_export(bundle, out):
    if shutil.which("node") is None:
        pytest.skip("node is not installed")
    subprocess.run(["node", str(BROWSER_EXPORTER), str(bundle), str(out)], check=True, capture_output=True, text=True)


EXPORTERS = {"python": lambda bundle, out: export_ifc(bundle, out), "browser": _browser_export}


@pytest.mark.parametrize("exporter", sorted(EXPORTERS))
@pytest.mark.parametrize("case", CASES, ids=ids)
def test_round_trip_keeps_groups_children_and_containment(case, exporter, imported, tmp_path):
    bundle, _ = imported[ids(case)]
    ifc_path = tmp_path / "round.ifc"
    EXPORTERS[exporter](bundle, ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    contained = {p for rel in ifc.by_type("IfcRelContainedInSpatialStructure") for p in rel.RelatedElements}
    nested = {c for g in case["groups"].values() for c in g["children"]}
    for gid, expected in case["groups"].items():
        whole = ifc.by_guid(gid)
        assert whole.is_a() == expected["ifc_type"] and whole.Name == expected["name"]
        assert whole.Representation is None
        assert (whole in contained) == (gid not in nested)   # a nested whole is aggregated, not contained
        parts = ifcopenshell.util.element.get_parts(whole)
        assert [p.GlobalId for p in parts] == expected["children"]
        assert not contained & set(parts)
        assert ifcopenshell.util.element.get_pset(whole, "OEBF_Element", "OebfId")
    again = tmp_path / "again.oebf"
    import_ifc(ifc_path, again)
    first, second = _groups(bundle), _groups(again)
    assert set(second) == set(first)
    for gid in first:
        assert second[gid]["children"] == first[gid]["children"]
        assert second[gid]["storey"] == first[gid]["storey"]
        assert second[gid]["doc"]["ifc_type"] == first[gid]["doc"]["ifc_type"]
        assert second[gid]["doc"]["id"] == first[gid]["doc"]["id"]
        assert second[gid]["doc"].get("ifc_predefined_type") == first[gid]["doc"].get("ifc_predefined_type")
    assert _errors(again) == []


def test_python_round_trip_keeps_the_predefined_type_and_attributes(imported, tmp_path):
    case = next(c for c in CASES if c["file"].endswith("ifc4.ifc"))
    ifc_path = tmp_path / "round.ifc"
    export_ifc(imported[ids(case)][0], ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    roof = ifc.by_guid("1aRoof0000000000000000")
    assert (roof.PredefinedType, roof.Description, roof.Tag) == ("GABLE_ROOF", "Two roof slabs", "R-01")
    assert ifc.by_guid("1aGirder00000000000006").PredefinedType == "GIRDER"


# ----- validation -----

def test_validate_flags_a_listed_group_with_no_file_and_a_parent_that_is_not_a_storey(imported, tmp_path):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(imported[ids(CASES[0])][0], bundle)
    model = json.loads((bundle / "model.json").read_text())
    model["groups"].append("no-such-group")
    (bundle / "model.json").write_text(json.dumps(model))
    path = bundle / "groups" / "1aroof0000000000000000.json"
    doc = json.loads(path.read_text())
    doc["parent_group_id"] = "1adeck0000000000000004"
    path.write_text(json.dumps(doc))
    codes = {(p.code, p.path) for p in validate_bundle(bundle)}
    assert ("missing-file", "model.json") in codes
    assert ("storey-missing", "groups/1aroof0000000000000000.json") in codes


# ----- real files -----

def test_building_architecture_gives_one_roof_group_of_two_slabs(tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(BSDL / "ifc4-Building-Architecture.ifc", out)
    groups = _groups(out)
    assert [g["doc"]["ifc_type"] for g in groups.values()] == ["IfcRoof"]
    (group,) = groups.values()
    docs = _docs(out)
    assert len(group["doc"]["children"]) == 2
    assert [docs[c][1]["provenance"]["ifc_class"] for c in group["doc"]["children"]] == ["IfcSlab", "IfcSlab"]
    assert _errors(out) == []


def test_building_structural_roof_group_holds_the_parts_that_were_imported(tmp_path):
    out = tmp_path / "out.oebf"
    report = import_ifc(BSDL / "ifc2x3-Building-Structural.ifc", out)
    groups = _groups(out)
    assert [g["doc"]["ifc_type"] for g in groups.values()] == ["IfcRoof"]
    (group,) = groups.values()
    ifc = ifcopenshell.open(str(BSDL / "ifc2x3-Building-Structural.ifc"))
    roof = ifc.by_guid(next(iter(groups)))
    imported_parts = [p.GlobalId for p in ifcopenshell.util.element.get_parts(roof)
                      if report._outcomes[p.id()]["outcome"] == "imported"]
    assert len(imported_parts) == 8
    assert group["children"] == imported_parts
    assert _errors(out) == []
