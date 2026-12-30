"""The IFC import report (#298): every IfcProduct gets exactly one outcome (imported, folded or skipped with a reason),
checked against the buildingSMART certification files (CC BY 4.0, committed) and, when present, local files that have no
licence and are never committed (`tests/fixtures/unlicensed/`, or the folder in OEBF_IFC_SAMPLES).

The slow Revit files need OEBF_SLOW=1: they take minutes and about 1 GB of memory."""

import json
import os
import pathlib

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.ifc_import_report import WARNINGS_PER_REASON
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _extrusion, _product, _rect
from test_ifc_import_shapes import _file
from test_ifc_storeys_299 import nodes_of

FIXTURES = pathlib.Path(__file__).parent / "fixtures"
BSMART = sorted((FIXTURES / "buildingsmart").glob("*.ifc"))
SAMPLES = pathlib.Path(os.environ.get("OEBF_IFC_SAMPLES") or FIXTURES / "unlicensed")
FALLBACK = "the importer does not read this class"
KIND_FOLDER = {"element": "elements", "slab": "slabs", "object": "objects", "opening": "openings", "space": "spaces", "group": "groups"}

slow = pytest.mark.skipif(os.environ.get("OEBF_SLOW") != "1", reason="slow and memory-hungry: set OEBF_SLOW=1")


def local(name):
    return pytest.param(SAMPLES / name, marks=pytest.mark.skipif(not (SAMPLES / name).exists(),
                                                                 reason=f"{name} not in {SAMPLES}"))


def run_import(ifc_path, tmp_path):
    out = tmp_path / "out.oebf"
    return import_ifc(ifc_path, out).to_dict(), out


def by_class(report):
    return {c["ifc_class"]: c for c in report["classes"]}


def check_complete(ifc_path, report, out):
    model = ifcopenshell.open(str(ifc_path))
    products = model.by_type("IfcProduct")
    entries = {}
    for p in report["products"]:
        assert p["global_id"] not in entries, f"{p['global_id']} reported twice"
        entries[p["global_id"]] = p
    assert len(entries) == len(report["products"]) == len(products)
    expected_counts = {}
    for product in products:
        entry = entries[product.GlobalId]
        assert entry["ifc_class"] == product.is_a()
        expected_counts[product.is_a()] = expected_counts.get(product.is_a(), 0) + 1

    classes = by_class(report)
    # IFC groups and systems are not products: they have rows of their own and are counted apart (#325)
    group_classes = {g["ifc_class"] for g in report["groups"]}
    assert {k: c["found"] for k, c in classes.items() if k not in group_classes} == expected_counts
    assert totals_groups(report) == len(report["groups"])
    for g in report["groups"]:
        assert g["outcome"] == "imported" and g["as"] == "group"
        found, kept = g["members"]
        assert 0 <= kept <= found and g["note"].startswith(f"{kept} of {found} member")
    for c in classes.values():
        assert sum(c["imported"].values()) + c["folded"] + c["skipped"] == c["found"]
        assert sum(c["reasons"].values()) == c["skipped"]
    totals = report["totals"]
    assert totals["found"] == len(products)
    assert totals["imported"] + totals["folded"] + totals["skipped"] == totals["found"]
    for key in ("imported", "folded", "skipped"):
        assert totals[key] == sum(1 for e in entries.values() if e["outcome"] == key)

    imported = [e for e in entries.values() if e["outcome"] == "imported"]
    # sites, buildings and facilities are hierarchy nodes (#326); one that holds products has a container group
    spatial = {e["global_id"] for e in imported if e["as"] == "spatial"}
    ids = [(e["as"], e["id"]) for e in imported]
    assert len(set(ids)) == len(ids), "two imported products share an OEBF id"
    for kind, folder in KIND_FOLDER.items():
        files = list((out / folder).glob("*.json")) if (out / folder).exists() else []
        gids = [json.loads(f.read_text()).get("provenance", {}).get("global_id") for f in files]
        gids = [g for g in gids if g and g not in spatial]
        wanted = {e["global_id"] for e in imported + report["groups"] if e["as"] == kind}
        # one file per imported product: a product read twice (IfcWall also lists each IfcWallStandardCase) would
        # write a second file under `<id>-2`
        assert set(gids) == wanted, kind
        assert len(gids) == len(wanted), kind

    nodes = {n["id"]: n for n in nodes_of(json.loads((out / "model.json").read_text()))}
    for entry in entries.values():
        if entry["outcome"] == "skipped":
            assert entry["reason"].strip(), f"{entry['ifc_class']} skipped with no reason"
            assert entry["reason"] != FALLBACK, f"{entry['ifc_class']} {entry['name']} dropped with no specific reason"
        elif entry["outcome"] == "folded":
            assert entry["into"]
        elif entry["as"] == "spatial":
            node = nodes[entry["id"]]
            assert node["global_id"] == entry["global_id"] and node["ifc_type"] == entry["ifc_class"]
            group = out / "groups" / f"{entry['id']}.json"
            if group.exists():
                assert json.loads(group.read_text())["provenance"]["global_id"] == entry["global_id"]
        else:
            doc_path = out / KIND_FOLDER[entry["as"]] / f"{entry['id']}.json"
            assert doc_path.exists(), doc_path
            provenance = json.loads(doc_path.read_text()).get("provenance", {})
            assert provenance.get("global_id") == entry["global_id"]
            assert provenance.get("ifc_class") == entry["ifc_class"]
    return classes


def totals_groups(report):
    return report["totals"]["groups"]


def check_valid(out):
    problems = [p for p in validate_bundle(out) if getattr(p, "severity", "error") == "error"]
    assert problems == []


@pytest.mark.parametrize("ifc_path", BSMART, ids=lambda p: p.stem)
def test_buildingsmart_report_accounts_for_every_product(ifc_path, tmp_path):
    report, out = run_import(ifc_path, tmp_path)
    check_complete(ifc_path, report, out)
    check_valid(out)


def test_all_nine_buildingsmart_files_are_present():
    assert len(BSMART) == 9


def summary(report, cls):
    c = by_class(report)[cls]
    return c["found"], c["imported"], c["folded"], c["skipped"], c["reasons"]


@pytest.mark.parametrize("schema", ["ifc2x3", "ifc4", "ifc4x3"])
def test_architecture_outcomes(schema, tmp_path):
    report, _ = run_import(FIXTURES / "buildingsmart" / f"{schema}-Building-Architecture.ifc", tmp_path)
    classes = by_class(report)
    assert report["totals"]["found"] == (19 if schema == "ifc2x3" else 20)
    space = classes["IfcSpace"]
    assert space["found"] == 2 and space["imported"] == {"space": 2} and not space["skipped"]   # #302
    assert classes["IfcRoof"]["imported"] == {"group": 1} and not classes["IfcRoof"]["folded"]   # an assembly (#324)
    # faceted bodies (#328): the flat floor is a slab; the roof slabs and the walls under it no sweep reproduces exactly,
    # so they are kept as mesh objects
    assert classes["IfcSlab"]["imported"] == {"object": 2, "slab": 1}
    assert classes["IfcWall"]["imported"] == {"object": 4}
    assert classes["IfcZone"]["imported"] == {"group": 1}   # a group, not a product (#325)
    (zone,) = report["groups"]
    assert zone["name"] == "house - living space" and zone["note"] == "2 of 2 members kept"
    if schema == "ifc2x3":
        assert classes["IfcFurnishingElement"]["imported"] == {"object": 1}   # free-standing (#316)
        proxy = classes["IfcBuildingElementProxy"]
        assert proxy["found"] == 5 and proxy["imported"] == {"element": 1, "object": 3} and proxy["skipped"] == 1
        assert list(proxy["reasons"]) == ["it has no body shape"]
    else:
        assert classes["IfcFurniture"]["imported"] == {"object": 1}   # free-standing (#316)
        chimney = classes["IfcChimney"]
        assert chimney["skipped"] == 1 and not chimney["imported"] and list(chimney["reasons"]) == ["it has no body shape"]
        zone = classes["IfcSpatialZone"]
        assert zone["skipped"] == 1 and all("#302" in r for r in zone["reasons"])
    if schema == "ifc4x3":
        assert classes["IfcEarthworksFill"]["imported"] == {"object": 1}


@pytest.mark.parametrize("schema", ["ifc2x3", "ifc4", "ifc4x3"])
def test_structural_footing_is_imported_with_its_class(schema, tmp_path):
    report, out = run_import(FIXTURES / "buildingsmart" / f"{schema}-Building-Structural.ifc", tmp_path)
    classes = by_class(report)
    # the ring footing is faceted and no sweep reproduces it, so it is kept as a mesh object (#328)
    assert classes["IfcFooting"]["imported"] == {"object": 1}
    entry = next(p for p in report["products"] if p["ifc_class"] == "IfcFooting")
    assert entry["mesh"] is True
    obj = json.loads((out / "objects" / f"{entry['id']}.json").read_text())
    assert obj["provenance"]["ifc_class"] == "IfcFooting"
    assert obj["ifc_type"] == "IfcFooting"
    if schema != "ifc2x3":
        assert classes["IfcDiscreteAccessory"]["imported"] == {"object": 2}
        assert classes["IfcChimney"]["imported"] == {"object": 1}


def test_cli_json_matches_the_report(tmp_path):
    src = FIXTURES / "buildingsmart" / "ifc4-Building-Architecture.ifc"
    out = tmp_path / "cli.oebf"
    result = CliRunner().invoke(cli, ["ifc-import", str(src), "-o", str(out), "--json"])
    assert result.exit_code == 0, result.output
    data = json.loads(result.stdout)
    assert data["output"] == str(out)
    assert data["totals"] == {"found": 20, "imported": 17, "folded": 1, "skipped": 2, "groups": 1, "meshes": 9}   # meshes: #328
    assert len(data["products"]) == 20
    assert "Warning: skipped IfcSpatialZone" in result.stderr   # warnings stay off stdout so the JSON parses
    expected, _ = run_import(src, tmp_path / "again")
    assert {k: data[k] for k in expected if k != "source"} == {k: v for k, v in expected.items() if k != "source"}


def test_cli_table_and_warnings(tmp_path):
    src = FIXTURES / "buildingsmart" / "ifc4-Building-Architecture.ifc"
    result = CliRunner().invoke(cli, ["ifc-import", str(src), "-o", str(tmp_path / "t.oebf")])
    assert result.exit_code == 0, result.output
    assert "IFC class" in result.stdout
    assert "20 products: 17 imported, 1 folded in, 2 skipped; 1 group imported" in result.stdout
    assert not [line for line in result.stdout.splitlines() if line.startswith("  Warning: skipped IfcSpace ")]
    zone_warnings = [line for line in result.stdout.splitlines() if line.startswith("  Warning: skipped IfcSpatialZone ")]
    assert len(zone_warnings) == 1 and all("#302" in line for line in zone_warnings)


# Synthetic models

def _import_synthetic(ifc, tmp_path):
    path = tmp_path / "in.ifc"
    ifc.write(str(path))
    out = tmp_path / "out.oebf"
    return import_ifc(path, out).to_dict(), out


def test_a_stair_with_no_body_is_a_group_and_its_flight_imported(tmp_path, capsys):
    ifc, context, _, storey = _file()
    stair = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcStair", name="Stair")
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[stair])
    flight = _product(ifc, storey, context, "IfcStairFlight", [_extrusion(ifc, _rect(ifc, 1.0, 3.0), 2.7)], "Flight")
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=stair, products=[flight])
    report, out = _import_synthetic(ifc, tmp_path)
    classes = by_class(report)
    assert classes["IfcStair"]["imported"] == {"group": 1} and not classes["IfcStair"]["folded"]   # an assembly (#324)
    assert classes["IfcStairFlight"]["imported"] == {"object": 1}   # a free-standing object (#316)
    entry = next(p for p in report["products"] if p["ifc_class"] == "IfcStairFlight")
    obj = json.loads((out / "objects" / f"{entry['id']}.json").read_text())
    assert obj["ifc_type"] == "IfcStairFlight"
    assert obj["provenance"]["global_id"] == flight.GlobalId
    assert "Warning" not in capsys.readouterr().out
    check_valid(out)


def test_a_space_with_no_footprint_is_skipped_with_a_warning(tmp_path, capsys):
    ifc, _, _, storey = _file()
    space = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSpace", name="Lounge")
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=storey, products=[space])
    report, _ = _import_synthetic(ifc, tmp_path)
    assert by_class(report)["IfcSpace"]["skipped"] == 1
    assert ("  Warning: skipped IfcSpace Lounge: its footprint could not be read, so it has no seed point"
            in capsys.readouterr().out)


def test_warnings_for_one_class_and_reason_are_capped(tmp_path, capsys):
    ifc, context, _, storey = _file()
    count = WARNINGS_PER_REASON + 5
    for i in range(count):
        _product(ifc, storey, context, "IfcReinforcingBar", [_extrusion(ifc, _rect(ifc, 0.02, 0.02), 1.0)], f"Bar{i}")
    report, _ = _import_synthetic(ifc, tmp_path)
    assert by_class(report)["IfcReinforcingBar"]["skipped"] == count
    assert len(report["products"]) == count + 3   # the bars, the storey and its parents (site, building)
    lines = capsys.readouterr().out.splitlines()
    assert sum(1 for line in lines if line.startswith("  Warning: skipped IfcReinforcingBar ")) == WARNINGS_PER_REASON
    assert [line for line in lines if "more IfcReinforcingBar" in line] == [
        "  Warning: skipped 5 more IfcReinforcingBar: reinforcement (bars, mesh, tendons) is not imported"]


# Local files with no licence

@pytest.mark.parametrize("ifc_path", [local("Ifc2x3_Duplex_Architecture.ifc"), local("Ifc4_SampleHouse.ifc")],
                         ids=lambda p: p.stem)
def test_local_sample_report_is_complete(ifc_path, tmp_path):
    report, out = run_import(ifc_path, tmp_path)
    classes = check_complete(ifc_path, report, out)
    check_valid(out)
    if ifc_path.stem.startswith("Ifc2x3_Duplex"):
        # the 10 voids in kitchen cabinets and worktops are folded into their free-standing objects (#316); the site
        # and the building are hierarchy nodes (#326), the four storeys folded into their storey groups
        assert report["totals"] == {"found": 295, "imported": 279, "folded": 14, "skipped": 2, "groups": 0, "meshes": 67}
        assert classes["IfcSite"]["imported"] == {"spatial": 1} and classes["IfcBuilding"]["imported"] == {"spatial": 1}
        assert classes["IfcStairFlight"]["imported"] == {"object": 2}   # free-standing (#316)
        assert classes["IfcStair"]["imported"] == {"group": 2}   # assemblies of flights (#324)
        assert classes["IfcMember"]["imported"] == {"element": 4}
        assert classes["IfcRailing"]["imported"] == {"object": 4}
        assert classes["IfcCovering"]["imported"] == {"element": 2, "slab": 11}   # flat faceted coverings are slabs (#328)
        assert classes["IfcFooting"]["imported"] == {"element": 7}
        assert classes["IfcFurnishingElement"]["imported"] == {"object": 61}
        assert classes["IfcSpace"]["imported"] == {"space": 21} and classes["IfcSpace"]["skipped"] == 0   # #302
        assert classes["IfcDoor"]["imported"] == {"object": 14}
        # two windows fill openings in rectangle-profile roof slabs, which are Slabs (#384): not imported yet
        assert classes["IfcWindow"]["imported"] == {"object": 22} and classes["IfcWindow"]["skipped"] == 2
        assert classes["IfcOpeningElement"]["imported"] == {"opening": 40} and classes["IfcOpeningElement"]["skipped"] == 0
        assert classes["IfcOpeningElement"]["folded"] == 10
        assert classes["IfcSlab"]["imported"] == {"slab": 21}   # rectangle profiles too (#384)
        assert classes["IfcWallStandardCase"]["imported"] == {"element": 56}


@slow
@pytest.mark.slow
@pytest.mark.parametrize("ifc_path", [local("Ifc4_Revit_STR.ifc")], ids=lambda p: p.stem)
def test_revit_structural(ifc_path, tmp_path):
    report, out = run_import(ifc_path, tmp_path)
    classes = check_complete(ifc_path, report, out)
    assert report["totals"]["found"] == 4152
    assert classes["IfcReinforcingBar"]["skipped"] == 3680
    assert classes["IfcElementAssembly"]["imported"] == {"group": 16}   # assemblies (#324)
    assert classes["IfcStair"]["imported"] == {"group": 1}
    assert classes["IfcStairFlight"]["imported"] == {"object": 1}
    assert classes["IfcFooting"]["imported"] == {"element": 4}


@slow
@pytest.mark.slow
@pytest.mark.parametrize("ifc_path", [local("Ifc4_Revit_ARC.ifc")], ids=lambda p: p.stem)
def test_revit_architecture(ifc_path, tmp_path):
    report, out = run_import(ifc_path, tmp_path)
    classes = check_complete(ifc_path, report, out)
    assert report["totals"]["found"] == 560
    assert classes["IfcDistributionPort"]["skipped"] == 60
    assert classes["IfcCurtainWall"]["imported"] == {"group": 9}   # assemblies of plates and members (#324)
    assert classes["IfcMember"]["imported"] == {"element": 144}
    assert classes["IfcPlate"]["imported"] == {"element": 44}
