"""Junction survey and detail assignment (#129). The fixture is shared with viewer/src/detail/junctionSurvey.js."""
import json
import shutil
from pathlib import Path

import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.junction_survey import (
    assign_detail, classify_junction, classify_pair, detect_junctions, junction_key, load_bundle_inputs,
    survey_junctions, type_label,
)

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "fixtures" / "junction-survey"
EXAMPLE = ROOT / "example" / "terraced-house.oebf"
PROFILES = {"p300": {"width": 0.3}, "p100": {"width": 0.1}, "ps": {"width": 0.2, "height": 2.7}}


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


def slab(sid, rect, elevation=0.0, thickness=0.2, ifc="IfcSlab", profile=None):
    x0, y0, x1, y1 = rect
    return {"id": sid, "ifc_type": ifc, "profile_id": profile, "elevation_m": elevation, "thickness_m": thickness,
            "points": [{"x": x, "y": y, "z": elevation} for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]}


def test_base_level_skip():
    # Bases 3 m apart: not the same level, and the gap (0.3) is within the stacking limit, but the walls are perpendicular.
    assert classify_pair(wall("a", [(0, 0, 0), (4, 0, 0)]), wall("b", [(4, 0, 3), (4, 4, 3)]), PROFILES) is None


def test_same_level_by_height_overlap():
    c = classify_pair(wall("a", [(0, 0, 0), (4, 0, 0)]), wall("b", [(4, 0, 1.0), (4, 4, 1.0)]), PROFILES)
    assert c["topology"] == "L"


def test_stacked_wall_on_wall():
    low = wall("a", [(0, 0, 0), (4, 0, 0)], "ps")
    c = classify_pair(low, wall("b", [(0, 0, 2.7), (4, 0, 2.7)], "ps"), PROFILES)
    assert c["topology"] == "S" and c["angle_deg"] is None
    assert c["elements"] == ["a", "b"] and c["priority"] == ["a"]
    assert c["point"] == {"x": 2, "y": 0, "z": 2.7}
    # Order of arguments does not matter: the lower wall comes first.
    up = wall("b", [(0, 0, 3.0), (4, 0, 3.0)], "ps")
    assert classify_pair(up, low, PROFILES)["elements"] == ["a", "b"]
    assert classify_pair(low, up, PROFILES)["elements"] == ["a", "b"]
    # Gap 0.7 is too large; a perpendicular upper wall does not share a run.
    assert classify_pair(low, wall("b", [(0, 0, 3.4), (4, 0, 3.4)], "ps"), PROFILES) is None
    assert classify_pair(low, wall("b", [(2, -2, 2.7), (2, 2, 2.7)], "ps"), PROFILES) is None


def test_stacked_column_on_upstand():
    upstand = wall("a", [(0, 0, 0), (4, 0, 0)], "ps")
    col = wall("c", [(2, 0, 2.7), (2.5, 0, 2.7)], "ps", ifc="IfcColumn")
    c = classify_pair(upstand, col, PROFILES)
    assert c["topology"] == "S" and c["elements"] == ["a", "c"]
    assert junction_key({"elements": ["a", "c"]}, {"a": upstand, "c": col}, PROFILES) == "S:column+wall:ps>ps:-"


def test_wall_on_slab():
    w = wall("w", [(1, 1, 0), (3, 1, 0)], "ps")
    c = classify_pair(slab("s", (0, 0, 4, 4)), w, PROFILES)
    assert c["topology"] == "ON" and c["elements"] == ["w", "s"] and c["priority"] == ["s"]
    assert c["point"] == {"x": 2.05, "y": 1, "z": 0} and c["angle_deg"] is None
    assert classify_pair(slab("s", (10, 10, 14, 14)), w, PROFILES) is None


def test_slab_on_wall_and_roof():
    w = wall("w", [(1, 1, 0), (3, 1, 0)], "ps")
    c = classify_pair(w, slab("s", (0, 0, 4, 4), elevation=2.9, thickness=0.2), PROFILES)
    assert c["topology"] == "UNDER" and c["priority"] == ["s"] and c["point"]["z"] == 2.7
    r = classify_pair(w, slab("r", (0, 0, 4, 4), elevation=2.9, thickness=0.2, ifc="IfcRoof"), PROFILES)
    assert r["topology"] == "UNDER" and r["elements"] == ["w", "r"]


def test_slab_edge_at_wall():
    w = wall("w", [(0, 0, 0.5), (4, 0, 0.5)], "ps")
    c = classify_pair(w, slab("s", (0, 0, 4, 4), elevation=1.5, thickness=0.2), PROFILES)
    assert c["topology"] == "EDGE" and c["priority"] == ["w"] and c["elements"] == ["w", "s"]
    assert c["point"] == {"x": 2, "y": 0, "z": 1.5}
    # Slab range clear of the wall range: no junction.
    assert classify_pair(w, slab("s", (0, 0, 4, 4), elevation=5, thickness=0.2), PROFILES) is None


def test_section_keys_and_labels():
    w = wall("w", [(1, 1, 0), (3, 1, 0)], "ps")
    cases = [
        (slab("s", (0, 0, 4, 4)), "ON:slab+wall:ps>-:-", "Wall on slab (section): ps"),
        (slab("s", (0, 0, 4, 4), elevation=2.9, profile="pf"), "UNDER:slab+wall:ps>pf:-",
         "Slab on wall (section): ps under pf"),
    ]
    for s, key, label in cases:
        els = {"w": w, "s": s}
        assert junction_key({"elements": ["w", "s"]}, els, PROFILES) == key
        g = survey_junctions([{"id": "j", "elements": ["w", "s"]}], list(els.values()), PROFILES)[0]
        assert g["plane"] == "section" and g["angle_deg"] is None and type_label(g) == label
    edge = wall("e", [(0, 0, 0.5), (4, 0, 0.5)], "ps")
    els = {"e": edge, "s": slab("s", (0, 0, 4, 4), elevation=1.5, profile="pf")}
    g = survey_junctions([{"id": "j", "elements": ["e", "s"]}], list(els.values()), PROFILES)[0]
    assert g["key"] == "EDGE:slab+wall:ps>pf:-" and type_label(g) == "Slab edge at wall (section): ps and pf"
    low = wall("a", [(0, 0, 0), (4, 0, 0)], "p300")
    up = wall("b", [(0, 0, 2.7), (4, 0, 2.7)], "p100")
    g = survey_junctions([{"id": "j", "elements": ["a", "b"]}], [low, up], PROFILES)[0]
    assert g["key"] == "S:wall+wall:p300>p100:-" and type_label(g) == "Stacked (section): p100 on p300"


def test_detect_section_junctions_and_ids():
    els = [wall("w", [(1, 1, 0), (3, 1, 0)], "ps"), slab("s", (0, 0, 4, 4)), slab("t", (0, 0, 4, 4), elevation=5)]
    found = detect_junctions(els, PROFILES, [])
    assert [(f["id"], f["topology"]) for f in found] == [("junction-on-1", "ON")]
    assert found[0]["entity"]["description"] == "Detected wall on slab between w and s (section detail)"
    g = survey_junctions([f["entity"] for f in found], els, PROFILES)
    assert g[0]["plane"] == "section"


def test_plane_in_groups():
    inp, exp = fixture()
    assert all(g["plane"] == ("plan" if g["topology"] in "LTXI" else "section") for g in exp["groups"] if "plane" in g)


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
    assert g["angle_deg"] is None and type_label(g) == "Unclassified: wall + wall (p100, p100)"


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


def layer(sid, elevation, thickness, path="pb", ifc="IfcSlab", profile=None, rect=(0, 0, 4, 4)):
    return {**slab(sid, rect, elevation, thickness, ifc, profile), "boundary_path_id": path}


# A floor: finish 0.02 and screed 0.08 over a 0.2 structural layer whose top is at z = 0.
FLOOR = [layer("fin", 0.1, 0.02, profile="pfin"), layer("scr", 0.08, 0.08, profile="pscr"),
         layer("str", 0.0, 0.2, profile="pstr")]


def one(w, slabs, junctions=()):
    return detect_junctions([w, *slabs], PROFILES, list(junctions))


def test_buildup_on_structural_layer():
    [f] = one(wall("w", [(1, 1, 0), (3, 1, 0)], "ps"), FLOOR)
    assert f["topology"] == "ON" and f["elements"] == ["w", "fin", "scr", "str"] and f["priority"] == ["str"]
    assert f["point"]["z"] == 0 and f["key"] == "ON:slab+slab+slab+wall:ps>pstr:-"
    assert f["entity"]["description"] == \
        "Detected wall on slab between w and str in a build-up of 3 slabs (section detail)"
    assert set(f) == {"id", "topology", "elements", "priority", "point", "angle_deg", "key", "entity"}


def test_buildup_under_and_edge():
    under = wall("w", [(1, 1, -2.9), (3, 1, -2.9)], "ps")  # top -0.2: the underside of the structure
    [f] = one(under, FLOOR)
    assert f["topology"] == "UNDER" and f["priority"] == ["str"] and f["point"]["z"] == -0.2
    # Running past the floor to the finished level: not UNDER, but an edge at the top of the build-up.
    past = wall("w", [(0, 0, -2.6), (4, 0, -2.6)], "ps")
    [f] = one(past, FLOOR)
    assert f["topology"] == "EDGE" and f["priority"] == ["w"] and f["point"]["z"] == 0.1
    assert f["key"].split(":")[2] == "ps>pstr"  # the main (thickest) layer


def test_buildup_gap_and_boundary_path():
    w = wall("w", [(1, 1, 0.2), (3, 1, 0.2)], "ps")
    top = layer("t", 0.2, 0.1)
    assert [f["elements"] for f in one(w, [top, layer("u", 0.0995, 0.1)])] == [["w", "t", "u"]]
    edge = wall("w", [(0, 0, 0), (4, 0, 0)], "ps")
    split = [
        [top, layer("u", 0.098, 0.1)],                        # gap of 2 mm
        [top, layer("u", 0.1, 0.1, path="other")],            # another boundary path
        [layer("t", 0.2, 0.1, path=None), layer("u", 0.1, 0.1, path=None)],
    ]
    for slabs in split:
        assert [f["elements"] for f in one(edge, slabs)] == [["w", "t"], ["w", "u"]]


def test_buildup_roof_and_overlap():
    w = wall("w", [(1, 1, -2.7), (3, 1, -2.7)], "ps")  # top 0
    [f] = one(w, [layer("deck", 0.2, 0.2), layer("cover", 0.25, 0.1, ifc="IfcRoof")])  # overlapping
    assert f["topology"] == "UNDER" and f["elements"] == ["w", "cover", "deck"] and f["priority"] == ["deck"]


def test_buildup_existing_junctions():
    w = wall("w", [(1, 1, 0), (3, 1, 0)], "ps")
    assert one(w, FLOOR, [{"id": "j", "elements": ["w", "fin"]}]) == []
    els = {e["id"]: e for e in [w, *FLOOR]}
    # A junction listing one layer is classified on that layer alone.
    c = classify_junction(["w", "fin"], els, PROFILES)
    assert c is None
    c = classify_junction(["w", "str"], els, PROFILES)
    assert c["topology"] == "ON" and c["elements"] == ["w", "str"]
    assert junction_key({"elements": ["w", "fin"]}, els, PROFILES) == "?:slab+wall:pfin+ps:-"
    assert junction_key({"elements": ["w", "fin", "scr", "str"]}, els, PROFILES) == \
        "ON:slab+slab+slab+wall:ps>pstr:-"


def test_nmb_one_junction_per_wall_and_buildup():
    els, profs, js = load_bundle_inputs(ROOT / "example" / "nmb-two-storey.oebf")
    slabs = [e for e in els if "thickness_m" in e]
    stack_of = {}
    for path in {e["boundary_path_id"] for e in slabs}:
        low, n = None, 0
        for e in sorted((s for s in slabs if s["boundary_path_id"] == path), key=lambda s: -s["elevation_m"]):
            if low is None or low - e["elevation_m"] > 0.001:
                n, low = n + 1, e["elevation_m"]
            low = min(low, e["elevation_m"] - e["thickness_m"])
            stack_of[e["id"]] = (path, n)
    pairs = [(f["elements"][0], stack_of[f["elements"][1]])
             for f in detect_junctions(els, profs, js) if f["topology"] in ("ON", "UNDER", "EDGE")]
    assert pairs and len(pairs) == len(set(pairs))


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
    for d in ("elements", "slabs", "paths", "profiles", "junctions"):
        (b / d).mkdir(parents=True)
    for pid, p in inp["profiles"].items():
        data = {"id": pid, "width": p["width"]}
        if "height" in p:
            data["height_limit_m"] = p["height"]
        (b / "profiles" / f"{pid}.json").write_text(json.dumps(data))
    walls, slabs = [], []
    for e in inp["elements"]:
        pts = e["points"]
        segs = [{"type": "line", "start": pts[i], "end": pts[i + 1]} for i in range(len(pts) - 1)]
        path_id = e.get("boundary_path_id") or f"path-{e['id']}"
        (b / "paths" / f"{path_id}.json").write_text(json.dumps({"segments": segs}))
        if "thickness_m" in e:
            slabs.append(e["id"])
            (b / "slabs" / f"{e['id']}.json").write_text(json.dumps(
                {"id": e["id"], "ifc_type": e["ifc_type"], "boundary_path_id": path_id,
                 "elevation_m": e.get("elevation_m", 0), "thickness_m": e["thickness_m"]}))
        else:
            walls.append(e["id"])
            (b / "elements" / f"{e['id']}.json").write_text(json.dumps(
                {"id": e["id"], "ifc_type": e["ifc_type"], "profile_id": e["profile_id"], "path_id": f"path-{e['id']}"}))
    for j in inp["junctions"]:
        (b / "junctions" / f"{j['id']}.json").write_text(json.dumps(j))
    (b / "model.json").write_text(json.dumps(
        {"elements": walls, "slabs": slabs, "junctions": [j["id"] for j in inp["junctions"]],
         "details": ["detail-corner"]}))
    els, profs, js = load_bundle_inputs(b)
    assert len(els) == len(inp["elements"]) and len(js) == 1
    assert profs["profile-ext-300"]["height"] == 2.7
    r = run("junctions", b, "--write")
    assert r.exit_code == 0, r.output
    written = sorted(p.stem for p in (b / "junctions").glob("*.json"))
    assert written == sorted([d["id"] for d in exp["detected"]] + [j["id"] for j in inp["junctions"]])
    assert len(json.loads((b / "model.json").read_text())["junctions"]) == 1 + len(exp["detected"])


# -- pitched slabs (#371) -----------------------------------------------------

PITCHED = json.loads((FIXTURE / "pitched.json").read_text())


@pytest.mark.parametrize("case", PITCHED["cases"], ids=lambda c: c["name"])
def test_pitched_fixture(case):
    found = detect_junctions(case["elements"], PITCHED["profiles"], [])
    keys = ("id", "topology", "elements", "priority", "point", "angle_deg", "key")
    assert [{k: d[k] for k in keys} for d in found] == case["detected"]


@pytest.mark.parametrize("segment, kept", [("line", True), ("arc", False)])
def test_load_bundle_inputs_passes_slopes_and_top_attach(tmp_path, segment, kept):
    def write(rel, data):
        (tmp_path / rel).parent.mkdir(exist_ok=True)
        (tmp_path / rel).write_text(json.dumps(data))

    write("model.json", {"elements": ["w"], "slabs": ["r"]})
    write("elements/w.json", {"ifc_type": "IfcWall", "top_attach": "r"})
    write("paths/p.json", {"segments": [{"type": segment, "start": {"x": 0, "y": 0}, "end": {"x": 1, "y": 0}}]})
    write("slabs/r.json", {"boundary_path_id": "p", "thickness_m": 0.2, "edge_slopes_deg": [45]})
    wall, slab = load_bundle_inputs(tmp_path)[0]
    assert wall["top_attach"] == "r"
    assert slab.get("edge_slopes_deg") == ([45] if kept else None)
