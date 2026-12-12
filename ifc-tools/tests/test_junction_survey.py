"""Junction survey and detail assignment (#129). The fixture is shared with viewer/src/detail/junctionSurvey.js."""
import json
import shutil
from pathlib import Path

import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.junction_survey import (
    assign_detail, classify_pair, detect_junctions, junction_key, load_bundle_inputs, survey_junctions, type_label,
)

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "fixtures" / "junction-survey"
EXAMPLE = ROOT / "example" / "terraced-house.oebf"
PROFILES = {"p300": {"width": 0.3}, "p100": {"width": 0.1}}


def wall(eid, pts, profile="p100", ifc="IfcWall"):
    return {"id": eid, "ifc_type": ifc, "profile_id": profile,
            "points": [{"x": x, "y": y, "z": z} for x, y, z in pts]}


def fixture():
    return json.loads((FIXTURE / "input.json").read_text()), json.loads((FIXTURE / "expected.json").read_text())


def test_fixture_matches_expected():
    inp, exp = fixture()
    found = detect_junctions(inp["elements"], inp["profiles"], inp["junctions"])
    keys = ("id", "topology", "elements", "priority", "point", "angle_deg", "key")
    assert [{k: f[k] for k in keys} for f in found] == exp["detected"]
    entities = inp["junctions"] + [f["entity"] for f in found]
    assert survey_junctions(entities, inp["elements"], inp["profiles"]) == exp["groups"]


def test_straight_joint():
    c = classify_pair(wall("a", [(0, 0, 0), (4, 0, 0)]), wall("b", [(4, 0, 0), (9, 0, 0)]), PROFILES)
    assert c["topology"] == "I" and c["angle_deg"] == 180
    assert c["priority"] == ["b"] and c["point"] == {"x": 4, "y": 0, "z": 0}


def test_crossing():
    c = classify_pair(wall("a", [(0, 0, 0), (4, 0, 0)]), wall("b", [(2, -2, 0), (2, 2, 0)]), PROFILES)
    assert c["topology"] == "X" and c["angle_deg"] == 90 and c["point"] == {"x": 2, "y": 0, "z": 0}
    assert c["elements"] == ["a", "b"]


def test_obtuse_corner():
    c = classify_pair(wall("a", [(0, 0, 0), (4, 0, 0)]), wall("b", [(4, 0, 0), (6, 2, 0)]), PROFILES)
    assert c["topology"] == "L" and c["angle_deg"] == 135


def test_base_level_skip():
    assert classify_pair(wall("a", [(0, 0, 0), (4, 0, 0)]), wall("b", [(4, 0, 3), (4, 4, 3)]), PROFILES) is None


def test_existing_pair_skip_and_id_collision():
    els = [wall("a", [(0, 0, 0), (4, 0, 0)]), wall("b", [(4, 0, 0), (4, 4, 0)]), wall("c", [(0, 0, 0), (0, 4, 0)])]
    assert len(detect_junctions(els, PROFILES, [])) == 2
    existing = [{"id": "junction-l-1", "elements": ["b", "a"]}]
    found = detect_junctions(els, PROFILES, existing)
    assert [f["elements"] for f in found] == [["a", "c"]]
    assert found[0]["id"] == "junction-l-2"


def test_unmatched_key():
    els = {"a": wall("a", [(0, 0, 0), (4, 0, 0)]), "b": wall("b", [(10, 10, 0), (14, 10, 0)])}
    key = junction_key({"elements": ["a", "b"]}, els, PROFILES)
    assert key == "?:wall+wall:p100+p100:-"
    g = survey_junctions([{"id": "j", "elements": ["a", "b"]}], list(els.values()), PROFILES)[0]
    assert g["angle_deg"] is None and type_label(g) == "Unclassified"


def test_labels():
    inp, exp = fixture()
    labels = {g["key"]: type_label(g) for g in exp["groups"]}
    assert labels["T:wall+wall:profile-ext-300>profile-int-100:90"] == \
        "T junction: profile-ext-300 (through) and profile-int-100, 90°"
    assert labels["L:wall+wall:profile-ext-300+profile-ext-300:90"].startswith("L corner: ")


def test_assign_detail():
    js = [{"id": "j1", "detail_id": "d0"}, {"id": "j2"}, {"id": "j3"}]
    g = {"junction_ids": ["j1", "j2"]}
    assert [j["id"] for j in assign_detail(js, g, "d1")] == ["j2"]
    assert [j["id"] for j in assign_detail(js, g, "d1", overwrite=True)] == ["j1", "j2"]
    assert "detail_id" not in js[1]  # inputs are not mutated


def run(*args):
    return CliRunner().invoke(cli, [str(a) for a in args])


def test_cli_survey_example(tmp_path):
    b = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, b)
    r = run("junctions", b)
    assert r.exit_code == 0, r.output
    assert "junctions in the bundle" in r.output and "distinct types" in r.output
    j = json.loads(run("junctions", b, "--json").output)
    assert j["existing"] == 5 and isinstance(j["groups"], list)


def test_cli_write_validates_and_assign(tmp_path):
    b = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, b)
    before = json.loads((b / "model.json").read_text())["junctions"]
    data = json.loads(run("junctions", b, "--json").output)
    found = data["found"]
    r = run("junctions", b, "--write")
    assert r.exit_code == 0, r.output
    after = json.loads((b / "model.json").read_text())["junctions"]
    assert after == before + [f["id"] for f in found]
    assert run("validate", b).exit_code == 0
    group = max(json.loads(run("junctions", b, "--json").output)["groups"], key=lambda g: len(g["junction_ids"]))
    detail = json.loads((b / "model.json").read_text())["details"][0]
    r = run("junctions", b, "--assign", f"{group['key']}={detail}", "--overwrite")
    assert r.exit_code == 0, r.output
    for jid in group["junction_ids"]:
        assert json.loads((b / "junctions" / f"{jid}.json").read_text())["detail_id"] == detail
    assert run("validate", b).exit_code == 0


def test_cli_bad_assign(tmp_path):
    b = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, b)
    detail = json.loads((b / "model.json").read_text())["details"][0]
    assert run("junctions", b, "--assign", f"nope:x={detail}").exit_code != 0
    key = json.loads(run("junctions", b, "--json").output)["groups"][0]["key"]
    assert run("junctions", b, "--assign", f"{key}=no-such-detail").exit_code != 0


def test_cli_write_from_fixture_bundle(tmp_path):
    inp, exp = fixture()
    b = tmp_path / "f.oebf"
    for d in ("elements", "paths", "profiles", "junctions"):
        (b / d).mkdir(parents=True)
    for pid, p in inp["profiles"].items():
        (b / "profiles" / f"{pid}.json").write_text(json.dumps({"id": pid, "width": p["width"]}))
    for e in inp["elements"]:
        pts = e["points"]
        segs = [{"type": "line", "start": pts[i], "end": pts[i + 1]} for i in range(len(pts) - 1)]
        (b / "paths" / f"path-{e['id']}.json").write_text(json.dumps({"segments": segs}))
        (b / "elements" / f"{e['id']}.json").write_text(json.dumps(
            {"id": e["id"], "ifc_type": e["ifc_type"], "profile_id": e["profile_id"], "path_id": f"path-{e['id']}"}))
    for j in inp["junctions"]:
        (b / "junctions" / f"{j['id']}.json").write_text(json.dumps(j))
    (b / "model.json").write_text(json.dumps(
        {"elements": [e["id"] for e in inp["elements"]], "junctions": [j["id"] for j in inp["junctions"]],
         "details": ["detail-corner"]}))
    els, profs, js = load_bundle_inputs(b)
    assert len(els) == 8 and len(js) == 1
    r = run("junctions", b, "--write")
    assert r.exit_code == 0, r.output
    written = sorted(p.stem for p in (b / "junctions").glob("*.json"))
    assert written == sorted([d["id"] for d in exp["detected"]] + ["junction-ne-gf"])
    assert len(json.loads((b / "model.json").read_text())["junctions"]) == 1 + len(exp["detected"])
