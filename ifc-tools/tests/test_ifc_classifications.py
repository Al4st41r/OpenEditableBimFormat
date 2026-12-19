"""IFC classification references kept as `classifications` (#322): rules in docs/plans/2026-12-19-ifc-classifications.md,
expected lists in fixtures/ifc/classifications.json (shared with the browser importer)."""
import json
import shutil
from pathlib import Path

import ifcopenshell
import ifcopenshell.guid
import ifcopenshell.util.element
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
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


@pytest.mark.parametrize("case", CASES, ids=lambda c: Path(c["file"]).name)
def test_import_gives_the_expected_lists(case, tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(REPO / case["file"], out)
    entities = _by_global_id(out)
    for gid, expected in case["entities"].items():
        assert entities[gid].get("classifications") == expected
    classified = {gid for gid, d in entities.items() if d.get("classifications")}
    assert classified == set(case["entities"])
    storeys = _storeys(out)
    for name, expected in case["storeys"].items():
        assert storeys[name].get("classifications") == expected
    assert {n for n, g in storeys.items() if g.get("classifications")} == set(case["storeys"])
    model = _model(out)
    for key in ("site", "building"):
        expected = case[key]
        got = (model.get(key) or {}).get("classifications")
        assert got == expected if expected is not None else got is None
    assert [p for p in validate_bundle(out) if p.severity == "error"] == []


def test_old_classification_properties_are_not_written(tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(IFC4, out)
    props = _by_global_id(out)[WALL_ID]["properties"]
    assert not {"classification", "classification_system", "archicad_classification"} & set(props)


def test_round_trip_keeps_the_lists(tmp_path):
    first = tmp_path / "first.oebf"
    import_ifc(IFC4, first)
    ifc_path = tmp_path / "round.ifc"
    export_ifc(first, ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    refs = [r for r in ifc.by_type("IfcClassificationReference") if r.Location]
    assert "https://uniclass.thenbs.com/taxon/ef_25_10" in {r.Location for r in refs}
    assert {c.Name for c in ifc.by_type("IfcClassification")} == {"Uniclass 2015", "CCI Construction"}

    second = tmp_path / "second.oebf"
    import_ifc(ifc_path, second)
    case = next(c for c in CASES if c["file"].endswith("classification-ifc4.ifc"))
    walls = [d for d in _by_global_id(second).values() if d["provenance"]["ifc_class"] == "IfcWall"]
    assert len(walls) == 1
    assert walls[0]["classifications"] == case["entities"][WALL_ID]
    assert _storeys(second)["Ground"]["classifications"] == case["storeys"]["Ground"]
    model = _model(second)
    assert model["site"]["classifications"] == case["site"]
    assert model["building"]["classifications"] == case["building"]
    assert [p for p in validate_bundle(second) if p.severity == "error"] == []


def test_no_classifications_means_no_classification_entities(tmp_path):
    out = tmp_path / "plain.ifc"
    export_ifc(REPO / "example" / "terraced-house.oebf", out)
    ifc = ifcopenshell.open(str(out))
    for cls in ("IfcClassification", "IfcClassificationReference", "IfcRelAssociatesClassification"):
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
