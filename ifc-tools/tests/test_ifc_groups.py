"""IFC groups and systems (IfcGroup, IfcZone, IfcSystem, IfcDistributionSystem...) kept as groups with their members
(#325): rules in docs/plans/2026-12-20-ifc-groups.md, expected results in fixtures/ifc/groups.json (shared with the
browser importer)."""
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
CASES = json.loads((REPO / "fixtures" / "ifc" / "groups.json").read_text())["cases"]
BSDL = Path(__file__).parent / "fixtures" / "buildingsmart"
BROWSER_EXPORTER = Path(__file__).with_name("export_with_browser_exporter.mjs")
FOLDERS = ("elements", "slabs", "objects", "openings", "spaces", "groups")
SCHEMAS = ("ifc2x3", "ifc4", "ifc4x3")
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
    """GlobalId -> {doc, children (GlobalIds)} of the IFC groups and systems of a bundle."""
    docs = _docs(out)
    return {_gid(doc): {"doc": doc, "children": [_gid(docs[c][1]) for c in doc["children"]]}
            for folder, doc in docs.values() if folder == "groups" and is_group_class(doc.get("ifc_type"))}


def _errors(out):
    return [p for p in validate_bundle(out) if p.severity == "error"]


@pytest.fixture(scope="module")
def imported(tmp_path_factory):
    out = {}
    for case in CASES:
        bundle = tmp_path_factory.mktemp("grp") / "out.oebf"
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
        assert "parent_group_id" not in doc   # a system may span storeys
        assert found[gid]["children"] == expected["children"]
        assert {k: v for k, v in doc["properties"].items() if k != "imported_from_ifc"} == expected["properties"]
        assert doc["properties"]["imported_from_ifc"] is True
        assert doc["provenance"]["ifc_class"] == expected["ifc_type"] and doc["provenance"]["format"] == "ifc"
    model = json.loads((bundle / "model.json").read_text())
    # listed in model.json in file order
    assert model["groups"] == [found[g]["doc"]["id"] for g in case["groups"]]
    assert _errors(bundle) == []


@pytest.mark.parametrize("case", CASES, ids=ids)
def test_ifc_long_name_is_not_in_the_mapping(case, imported):
    bundle, _ = imported[ids(case)]
    mapping = json.loads((bundle / "ifc" / "mapping.json").read_text())["property_sets"]
    assert "ifc_long_name" not in mapping
    assert mapping["reference"] == {"pset": "Fixture_SystemCommon", "name": "Reference"}


@pytest.mark.parametrize("case", CASES, ids=ids)
def test_report_lists_groups_apart_from_products(case, imported):
    _, report = imported[ids(case)]
    data = report.to_dict()
    by_gid = {g["global_id"]: g for g in data["groups"]}
    assert set(by_gid) == set(case["report"])
    for gid, kind in case["report"].items():
        entry = by_gid[gid]
        assert entry["outcome"] == "imported" and entry["as"] == kind
        found, kept = case["groups"][gid]["members"]
        assert entry["members"] == [found, kept]
        assert entry["note"] == f"{kept} of {found} members kept"
    assert not {p["global_id"] for p in data["products"]} & set(by_gid)
    assert data["totals"]["found"] == 8 and data["totals"]["groups"] == 3
    classes = {c["ifc_class"]: c for c in data["classes"]}
    for expected in case["groups"].values():
        assert classes[expected["ifc_type"]]["imported"] == {"group": 1}
    assert "8 products: 6 imported, 1 folded in, 1 skipped; 3 groups imported" in report.table()


# ----- round trips -----

def _browser_export(bundle, out):
    if shutil.which("node") is None:
        pytest.skip("node is not installed")
    subprocess.run(["node", str(BROWSER_EXPORTER), str(bundle), str(out)], check=True, capture_output=True, text=True)


EXPORTERS = {"python": lambda bundle, out: export_ifc(bundle, out), "browser": _browser_export}


@pytest.mark.parametrize("exporter", sorted(EXPORTERS))
@pytest.mark.parametrize("case", CASES, ids=ids)
def test_round_trip_keeps_groups_and_members(case, exporter, imported, tmp_path):
    bundle, _ = imported[ids(case)]
    ifc_path = tmp_path / "round.ifc"
    EXPORTERS[exporter](bundle, ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    assert not ifc.by_type("IfcElementAssembly")   # a group is not the #324 fallback
    for gid, expected in case["groups"].items():
        group = ifc.by_guid(gid)
        assert group.is_a() == expected["ifc_type"] and group.Name == expected["name"]
        assert not group.is_a("IfcProduct")
        rels = [r for r in ifc.by_type("IfcRelAssignsToGroup") if r.RelatingGroup == group]
        assert len(rels) == 1
        assert [o.GlobalId for o in rels[0].RelatedObjects] == expected["children"]
        assert ifcopenshell.util.element.get_pset(group, "OEBF_Element", "OebfId")
    again = tmp_path / "again.oebf"
    import_ifc(ifc_path, again)
    first, second = _groups(bundle), _groups(again)
    assert set(second) == set(first)
    for gid in first:
        assert second[gid]["doc"]["ifc_type"] == first[gid]["doc"]["ifc_type"]
        assert second[gid]["doc"]["id"] == first[gid]["doc"]["id"]
        assert second[gid]["doc"].get("ifc_predefined_type") == first[gid]["doc"].get("ifc_predefined_type")
        # every member comes back, in order, the two spaces of the zone that stand in no walls included (#358)
        assert second[gid]["children"] == first[gid]["children"]
    assert _errors(again) == []


@pytest.mark.parametrize("schema", SCHEMAS)
def test_round_trip_keeps_both_zone_members_of_the_buildingsmart_house(schema, tmp_path):
    """The spaces stand in no walls that enclose them; they keep their seed through the export (#358)."""
    bundle, ifc_path, again = tmp_path / "first.oebf", tmp_path / "round.ifc", tmp_path / "again.oebf"
    import_ifc(BSDL / f"{schema}-Building-Architecture.ifc", bundle)
    # the export is IFC4, which has no IfcEarthworksFill (the ifc4x3 house's sand bedding): leave that object out
    model = json.loads((bundle / "model.json").read_text())
    model["objects"] = [o for o in model.get("objects", [])
                        if json.loads((bundle / "objects" / f"{o}.json").read_text()).get("ifc_type") != "IfcEarthworksFill"]
    (bundle / "model.json").write_text(json.dumps(model))
    export_ifc(bundle, ifc_path)
    import_ifc(ifc_path, again)
    first, second = _groups(bundle), _groups(again)
    zone = "2Cv3e8z_D5hxYOcR$bfTHG"
    assert len(first[zone]["children"]) == 2
    assert second[zone]["children"] == first[zone]["children"]
    assert _errors(again) == []


def test_python_export_writes_attributes_predefined_type_and_property_sets(imported, tmp_path):
    case = next(c for c in CASES if c["file"].endswith("ifc4.ifc"))
    ifc_path = tmp_path / "round.ifc"
    export_ifc(imported[ids(case)][0], ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    zone = ifc.by_guid("1aZone0000000000000000")
    assert (zone.Description, zone.ObjectType, zone.LongName) == ("Two rooms", "living space", "Living and hall")
    system = ifc.by_guid("1aFlueSystem0000000000")
    assert (system.PredefinedType, system.LongName) == ("EXHAUST", "Flue")
    assert ifcopenshell.util.element.get_pset(system, "Fixture_SystemCommon", "Reference") == "SYS-1"
    for group in (zone, system, ifc.by_guid("1aServices000000000000")):
        assert "ifc_long_name" not in (ifcopenshell.util.element.get_pset(group, "OEBF_Properties") or {})
        assert getattr(group, "ObjectPlacement", None) is None and getattr(group, "Representation", None) is None


def test_python_round_trip_of_ifc2x3_keeps_ifc_system(imported, tmp_path):
    case = next(c for c in CASES if c["file"].endswith("ifc2x3.ifc"))
    ifc_path = tmp_path / "round.ifc"
    export_ifc(imported[ids(case)][0], ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    system = ifc.by_guid("1aFlueSystem0000000000")
    assert ifc.schema == "IFC4" and system.is_a() == "IfcSystem"


# ----- export rules -----

def test_export_maps_other_schema_classes_and_leaves_out_children_not_exported(imported, tmp_path):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(imported[ids(CASES[0])][0], bundle)
    groups = _groups(bundle)

    def edit(gid, **changes):
        path = bundle / "groups" / f"{groups[gid]['doc']['id']}.json"
        doc = json.loads(path.read_text())
        doc.update(changes)
        path.write_text(json.dumps(doc))

    edit("1aZone0000000000000000", ifc_type="IfcBuiltSystem")
    edit("1aFlueSystem0000000000", ifc_type="IfcElectricalCircuit", ifc_predefined_type="NOT_A_VALUE")
    edit("1aServices000000000000", children=["no-such-entity"])
    ifc_path = tmp_path / "round.ifc"
    export_ifc(bundle, ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    assert ifc.by_guid("1aZone0000000000000000").is_a() == "IfcBuildingSystem"
    circuit = ifc.by_guid("1aFlueSystem0000000000")
    assert circuit.is_a() == "IfcDistributionCircuit" and circuit.PredefinedType is None
    services = ifc.by_guid("1aServices000000000000")
    assert not [r for r in ifc.by_type("IfcRelAssignsToGroup") if r.RelatingGroup == services]


# ----- validation -----

def test_validate_accepts_space_children_and_flags_a_missing_child(imported, tmp_path):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(imported[ids(CASES[0])][0], bundle)
    zone = _groups(bundle)["1aZone0000000000000000"]["doc"]
    path = bundle / "groups" / f"{zone['id']}.json"
    assert not [p for p in validate_bundle(bundle) if p.code == "child-missing"]
    zone["children"].append("no-such-space")
    path.write_text(json.dumps(zone))
    codes = {(p.code, p.path) for p in validate_bundle(bundle)}
    assert ("child-missing", f"groups/{zone['id']}.json") in codes


# ----- real files -----

@pytest.mark.parametrize("schema", SCHEMAS)
def test_building_architecture_living_space_zone(schema, tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(BSDL / f"{schema}-Building-Architecture.ifc", out)
    groups = _groups(out)
    assert [g["doc"]["ifc_type"] for g in groups.values()] == ["IfcZone"]
    (group,) = groups.values()
    assert group["doc"]["name"] == "house - living space"
    docs = _docs(out)
    assert [docs[c][0] for c in group["doc"]["children"]] == ["spaces", "spaces"]
    assert _errors(out) == []


@pytest.mark.parametrize("schema", SCHEMAS)
def test_building_hvac_chimney_flue_system(schema, tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(BSDL / f"{schema}-Building-Hvac.ifc", out)
    groups = _groups(out)
    expected_type = "IfcSystem" if schema == "ifc2x3" else "IfcDistributionSystem"
    assert [g["doc"]["ifc_type"] for g in groups.values()] == [expected_type]
    (group,) = groups.values()
    assert group["doc"]["name"] == "house - chimney flue"
    assert len(group["doc"]["children"]) == 3
    if schema != "ifc2x3":
        assert group["doc"]["ifc_predefined_type"] == "EXHAUST"
    assert _errors(out) == []
