"""BimDown in the benchmark (#301), checked offline. No model is called. The `bimdown validate` gate needs the CLI
(Node): tests that run it are skipped when neither `bimdown` nor `npx` is on the path."""

import json
import shutil
import subprocess

import pytest

from bench import bimdown_facts as BF
from bench import fixtures
from bench.oracle_bimdown import BIMDOWN_ORACLE
from bench.protocol import SCHEMAS, bimdown_command, system_blocks
from bench.score import score
from bench.tasks import TASKS, format_tasks

HAVE_CLI = shutil.which("bimdown") is not None or shutil.which("npx") is not None
cli = pytest.mark.skipif(not HAVE_CLI, reason="the BimDown CLI (bimdown or npx) is not installed")


def _failed(r):
    return {c["label"] for c in r["checks"] if not c["ok"]}


def test_the_fixtures_are_as_built():
    fixtures.check()
    assert "bimdown" in json.loads(fixtures.SUMS.read_text())


def test_tasks_that_need_content_bimdown_cannot_hold_are_left_out():
    left_out = {t.id for t in TASKS} - {t.id for t in format_tasks("bimdown")}
    assert left_out == {"T3", "T5", "T10"}
    assert {t.id for t in format_tasks("ifc")} == {t.id for t in TASKS}
    assert set(BIMDOWN_ORACLE) == {t.id for t in format_tasks("bimdown")}


def test_the_bimdown_facts_agree_with_the_ifc_ones_where_both_hold_the_element():
    from bench import facts as F
    ifc, bd = F.read(fixtures.IFC), BF.read(fixtures.BIMDOWN)
    pairs = [(("IfcWall", "South external wall — ground floor"), ("IfcWall", "South external wall")),
             (("IfcWall", "East party wall — ground floor"), ("IfcWall", "East party wall")),
             (("IfcOpeningElement", "Front door opening — south wall, ground floor"), ("IfcOpeningElement", "Front door FD30")),
             (("IfcSlab", next(k[1] for k in ifc if k[0] == "IfcSlab")), ("IfcSlab", "Ground floor slab"))]
    for a, b in pairs:
        assert all(abs(p - q) < 1e-6 for p, q in zip(ifc[a].lo + ifc[a].hi, bd[b].lo + bd[b].hi)), (a, ifc[a].lo, bd[b].lo)
    # the layer thicknesses and order are the same; the names are the enum's
    assert [t for _, t in ifc[pairs[0][0]].layers] == [t for _, t in bd[pairs[0][1]].layers]


@cli
def test_the_bimdown_fixture_validates():
    from bench.protocol import bimdown_validate
    assert bimdown_validate(fixtures.BIMDOWN) == []


@cli
@pytest.mark.parametrize("task_id", sorted(BIMDOWN_ORACLE))
def test_a_correct_bimdown_edit_succeeds(task_id):
    r = score("bimdown", task_id, BIMDOWN_ORACLE[task_id]())
    assert r["success"], (r["problems"], _failed(r), r["changed"])


@cli
def test_moving_the_door_the_wrong_way_along_the_wall_fails():
    s = BIMDOWN_ORACLE["T1"]()
    s["write"][0]["content"] = s["write"][0]["content"].replace("w-1,2.4,", "w-1,3.0,")   # position grows westward: x = 2.4 is not east
    r = score("bimdown", "T1", s)
    assert r["gate"] and not r["success"]


@cli
def test_widening_the_house_without_holding_the_door_moves_it():
    s = BIMDOWN_ORACLE["T8"]()
    s["write"] = [w for w in s["write"] if w["path"] != "lv-gf/door.csv"]
    r = score("bimdown", "T8", s)
    assert r["gate"] and not r["success"] and "door opening did not move" in _failed(r)


@cli
def test_an_unknown_column_fails_the_gate():
    # fire rating cannot be stored: this is why T3 is left out
    s = {"write": [{"path": "lv-gf/wall.csv", "content": "id,number,type_id,top_level_id,fire_rating\nw-1,South external wall,wt-cavity-290,lv-gf,REI 90\n"}],
         "delete": [], "answer": ""}
    r = score("bimdown", "T4", s)
    assert r["gate"] is False and r["problems"]


@cli
def test_a_path_outside_the_project_is_refused_and_a_dangling_reference_fails_the_gate():
    r = score("bimdown", "T1", {"write": [{"path": "../x.csv", "content": ""}], "delete": [], "answer": ""})
    assert r["gate"] is False
    r = score("bimdown", "T1", {"write": [], "delete": ["global/wall_type.csv"], "answer": ""})
    assert r["gate"] is False


def test_the_prompt_has_the_same_shape_as_the_others():
    blocks = system_blocks("bimdown")
    assert len(blocks) == 3 and blocks[-1]["cache_control"] == {"type": "ephemeral"}
    assert SCHEMAS["bimdown"]["additionalProperties"] is False
    assert "=== lv-gf/wall.csv ===" in blocks[-1]["text"] and "=== global/type_layer.csv ===" in blocks[-1]["text"]


@cli
def test_the_derived_facts_match_bimdown_query():
    """The CLI's own lengths and levels agree with the facts reader (the CLI gives centrelines, so only those)."""
    p = subprocess.run(bimdown_command() + ["query", str(fixtures.BIMDOWN), "select id, length, height from wall order by id"],
                       capture_output=True, text=True, timeout=120)
    assert p.returncode == 0, p.stderr
    rows = {ln.split("|")[0].strip(): [float(x) for x in ln.split("|")[1:]] for ln in p.stdout.splitlines() if ln.startswith("w-")}
    facts = {f.name: f for f in BF.read(fixtures.BIMDOWN).values() if f.cls == "IfcWall"}
    names = {"w-1": "South external wall", "w-2": "North external wall", "w-3": "East party wall", "w-4": "West party wall"}
    for wid, (length, height) in rows.items():
        f = facts[names[wid]]
        assert f.size[2] == pytest.approx(height)
        assert max(f.size[:2]) == pytest.approx(length, abs=0.3)      # the box is the centreline widened by the thickness
