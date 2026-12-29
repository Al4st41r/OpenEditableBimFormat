"""oebf query (#303): a bundle loaded into SQLite, with derived lengths, areas, volumes, mass and carbon."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from click.testing import CliRunner

from oebf import query
from oebf.cli import cli
from oebf.query import GROSS_NOTE, QueryError, build_database, describe, run_query

ROOT = Path(__file__).resolve().parents[2]
TH = ROOT / "example" / "terraced-house.oebf"
NMB = ROOT / "example" / "nmb-two-storey.oebf"


def one(bundle, sql):
    rows = run_query(bundle, sql)["rows"]
    assert len(rows) == 1, rows
    return rows[0][0] if len(rows[0]) == 1 else rows[0]


@pytest.fixture(scope="module")
def th():
    con, notes = build_database(TH)
    yield con
    con.close()


def test_path_length_and_profile_thickness(th):
    assert th.execute("SELECT length_m, plan_length_m FROM paths WHERE id='path-wall-south-gf'").fetchone() \
        == pytest.approx((5.4, 5.4))
    assert th.execute("SELECT total_thickness_m, height_m FROM profiles WHERE id='profile-cavity-250'").fetchone() \
        == pytest.approx((0.29, 2.7))


def test_south_wall_areas_and_volume(th):
    row = th.execute("SELECT length_m, height_m, width_m, face_area_m2, opening_area_m2, net_face_area_m2, volume_m3, "
                     "opening_count, storey_id FROM elements WHERE id='element-wall-south-gf'").fetchone()
    length, height, width, face, opening, net, volume, count, storey = row
    assert (length, height, width) == pytest.approx((5.4, 2.7, 0.29))
    assert face == pytest.approx(5.4 * 2.7)
    assert opening == pytest.approx(0.9 * 2.1)
    assert net == pytest.approx(5.4 * 2.7 - 0.9 * 2.1)
    assert volume == pytest.approx((5.4 * 2.7 - 0.9 * 2.1) * 0.29)
    assert (count, storey) == (1, "storey-gf")


def test_wall_quantities_by_layer(th):
    rows = th.execute("SELECT layer_name, material_id, volume_m3, mass_kg, carbon_kgco2e FROM quantities "
                      "WHERE entity_id='element-wall-south-gf' ORDER BY layer").fetchall()
    assert [r[0] for r in rows] == ["External Brick Leaf", "Cavity + PIR", "Dense Aggregate Block", "Gypsum Plaster Skim"]
    brick = rows[0]
    v = (5.4 * 2.7 - 0.9 * 2.1) * 0.102
    assert brick[2] == pytest.approx(v)
    assert brick[3] == pytest.approx(v * 1800)
    assert brick[4] == pytest.approx(v * 430)
    assert rows[1][4] is None   # PIR has no carbon factor
    # the element's totals are the sums of its rows; carbon sums the rows that have a factor
    total = th.execute("SELECT mass_kg, carbon_kgco2e FROM elements WHERE id='element-wall-south-gf'").fetchone()
    assert total[0] == pytest.approx(sum(r[3] for r in rows))
    assert total[1] == pytest.approx(sum(r[4] for r in rows if r[4] is not None))


def test_slab_area_less_its_opening(th):
    area, gross, perimeter, volume, storey = th.execute(
        "SELECT area_m2, gross_area_m2, perimeter_m, volume_m3, storey_id FROM slabs WHERE id='slab-gf'").fetchone()
    assert gross == pytest.approx(5.4 * 8.5)
    assert area == pytest.approx(5.4 * 8.5 - 0.3 * 0.3)
    assert perimeter == pytest.approx(2 * (5.4 + 8.5))
    assert volume == pytest.approx(area * 0.15)
    assert storey == "storey-gf"


def test_openings(th):
    door = th.execute("SELECT host_type, storey_id, area_m2, x, y, z, min_z, max_z FROM openings "
                      "WHERE id='opening-door-south-gf'").fetchone()
    assert door[:2] == ("element", "storey-gf")
    assert door[2:] == pytest.approx((0.9 * 2.1, 5.4 - 2.25, 0.0, 0.0, 0.0, 2.1))
    assert th.execute("SELECT host_type, area_m2 FROM openings WHERE id='opening-slab-gf-soil-stack'").fetchone() \
        == ("slab", pytest.approx(0.09))
    assert th.execute("SELECT storey_id, count(*) FROM openings WHERE ifc_type='IfcDoor' GROUP BY 1").fetchall() \
        == [("storey-gf", 1)]


def test_objects_storeys_spaces_materials(th):
    assert th.execute("SELECT count, x, z FROM objects WHERE id='object-wall-ties-south-gf'").fetchone() \
        == (24, pytest.approx(5.4 - 0.45), pytest.approx(0.3))
    assert th.execute("SELECT volume_m3 FROM objects WHERE id='object-door-south-gf'").fetchone()[0] \
        == pytest.approx(0.9 * 0.045 * 2.1)
    assert th.execute("SELECT name, elevation_m, height_m, element_count, space_count FROM storeys").fetchall() \
        == [("Ground Floor", 0.0, 2.7, 4, 1)]
    status, net, volume = th.execute("SELECT status, net_area_m2, volume_m3 FROM spaces").fetchone()
    assert status == "ok" and volume == pytest.approx(net * 2.7)
    assert th.execute("SELECT density_kg_m3, carbon_kgco2e_m3 FROM materials WHERE id='mat-brick-common'").fetchone() \
        == (1800.0, 430.0)
    assert th.execute("SELECT count FROM arrays").fetchone()[0] == 4


def test_flattened_columns_keep_their_types(th):
    row = th.execute("SELECT typeof(length_m), typeof(face_area_m2), typeof(properties_u_value_W_m2K), "
                     "typeof(properties_load_bearing), properties_load_bearing, typeof(properties_acoustic_rating_Rw), "
                     "typeof(start_offset) FROM elements WHERE id='element-wall-south-gf'").fetchone()
    assert row == ("real", "real", "real", "integer", 1, "integer", "real")
    assert th.execute("SELECT json_extract(json, '$.properties.fire_rating') FROM elements "
                      "WHERE id='element-wall-south-gf'").fetchone()[0] == "REI 60"
    cols = [r[1] for r in th.execute("PRAGMA table_info(elements)")]
    assert "$schema" not in cols and cols[0] == "id" and cols[-1] == "json"


def test_nmb_doors_per_storey_and_columns():
    r = run_query(NMB, "SELECT storey_id, count(*) FROM openings WHERE ifc_type='IfcDoor' GROUP BY 1 ORDER BY 1")
    assert r["rows"] == [["storey-ff", 2], ["storey-gf", 1]]
    assert r["notes"][0] == GROSS_NOTE
    # a parapet's negative offsets lengthen it; a column is its profile's height and its layers' width
    length = one(NMB, "SELECT length_m FROM elements WHERE id='element-parapet-east'")
    path = one(NMB, "SELECT p.length_m FROM elements e JOIN paths p ON p.id = e.path_id WHERE e.id='element-parapet-east'")
    assert length == pytest.approx(path + 2 * 0.291)
    h, w = one(NMB, "SELECT height_m, width_m FROM elements WHERE id='element-column-int-gf'")
    assert (h, w) == pytest.approx((2.747, 0.36))
    assert one(NMB, "SELECT count(*) FROM storeys") == 3


def test_sloping_top_and_top_attach(tmp_path):
    b = tmp_path / "b.oebf"
    shutil.copytree(TH, b)
    f = b / "elements" / "element-wall-north-gf.json"
    e = json.loads(f.read_text())
    e["top"] = {"type": "plane", "height_at_start_m": 2.7, "height_at_end_m": 3.7}
    f.write_text(json.dumps(e))
    assert one(b, "SELECT height_m FROM elements WHERE id='element-wall-north-gf'") == pytest.approx(3.2, abs=1e-6)
    assert one(b, "SELECT max_z FROM elements WHERE id='element-wall-north-gf'") == pytest.approx(3.7, abs=1e-6)
    # attached to a slab whose underside is at 2.4 m: the lower plane wins
    s = json.loads((b / "slabs" / "slab-gf.json").read_text())
    s.update({"id": "slab-ff", "elevation_m": 2.6, "thickness_m": 0.2})
    (b / "slabs" / "slab-ff.json").write_text(json.dumps(s))
    e["top_attach"] = "slab-ff"
    f.write_text(json.dumps(e))
    assert one(b, "SELECT height_m FROM elements WHERE id='element-wall-north-gf'") == pytest.approx(2.4, abs=1e-6)


def test_read_only_and_one_statement():
    with pytest.raises(QueryError, match="read-only"):
        run_query(TH, "DELETE FROM elements")
    with pytest.raises(QueryError, match="read-only"):
        run_query(TH, "PRAGMA query_only = OFF")
    with pytest.raises(QueryError, match="one SQL statement"):
        run_query(TH, "SELECT 1; SELECT 2")
    with pytest.raises(QueryError, match="no such table"):
        run_query(TH, "SELECT * FROM walls")
    assert run_query(TH, "SELECT 1;")["rows"] == [[1]]


def test_limit_and_unreadable_file(tmp_path):
    r = run_query(TH, "SELECT id FROM quantities", limit=2)
    assert len(r["rows"]) == 2 and r["row_count"] > 2
    assert r["notes"][-1] == f"showing 2 of {r['row_count']} rows"
    b = tmp_path / "b.oebf"
    shutil.copytree(TH, b)
    (b / "elements" / "element-wall-east-gf.json").write_text("{not json")
    r = run_query(b, "SELECT count(*) FROM elements")
    assert r["rows"] == [[3]]
    assert any("element-wall-east-gf.json" in n for n in r["notes"])


def test_describe():
    d = describe(TH)
    assert {"elements", "slabs", "openings", "quantities", "materials", "storeys", "paths"} <= set(d["tables"])
    cols = dict(d["tables"]["elements"]["columns"])
    assert cols["length_m"] == "REAL" and cols["id"] == "TEXT"
    assert "gross" in d["tables"]["quantities"]["description"].lower()


def test_cli_json_and_errors():
    runner = CliRunner()
    r = runner.invoke(cli, ["query", str(TH), "SELECT id, length_m FROM elements ORDER BY id", "--json"])
    assert r.exit_code == 0, r.output
    doc = json.loads(r.stdout)
    assert set(doc) == {"columns", "rows", "row_count", "notes"}
    assert doc["columns"] == ["id", "length_m"] and doc["row_count"] == 4
    r = runner.invoke(cli, ["query", str(TH), "DROP TABLE elements", "--json"])
    assert r.exit_code == 1 and set(json.loads(r.stdout)) == {"error"}
    r = runner.invoke(cli, ["query", str(TH / "missing"), "SELECT 1", "--json"])
    assert r.exit_code == 1 and "does not exist" in json.loads(r.stdout)["error"]
    r = runner.invoke(cli, ["query", str(TH), "SELECT nonsense FROM elements"])
    assert r.exit_code == 1 and "no such column" in r.stderr and r.stdout == ""
    r = runner.invoke(cli, ["query", str(TH)])
    assert r.exit_code == 2


def test_cli_text_table_and_schema():
    runner = CliRunner()
    r = runner.invoke(cli, ["query", str(TH), "SELECT id, length_m FROM elements WHERE id LIKE '%south%'"])
    assert r.exit_code == 0
    lines = r.stdout.splitlines()
    assert lines[0].split() == ["id", "length_m"] and "element-wall-south-gf" in lines[2]
    assert lines[-1] == "1 row"
    assert "Gross take-off" in r.stderr
    r = runner.invoke(cli, ["query", str(TH), "--schema", "--json"])
    assert r.exit_code == 0 and "elements" in json.loads(r.stdout)["tables"]


def test_python_m_oebf_cli_query():
    r = subprocess.run([sys.executable, "-m", "oebf.cli", "query", str(TH), "SELECT count(*) AS n FROM elements", "--json"],
                       capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)["rows"] == [[4]]


# ── net figures (#340) ──────────────────────────────────────────────────────

needs_node = pytest.mark.skipif(shutil.which("node") is None or not (ROOT / "viewer" / "node_modules").is_dir(),
                                reason="node or viewer/node_modules is not installed")


@needs_node
@pytest.mark.parametrize("bundle", [TH, NMB], ids=["terraced-house", "nmb"])
def test_net_quantities_equal_the_panel(bundle):
    panel = query._viewer_quantities(bundle)
    con, _ = build_database(bundle, net=True)
    got = {r[0]: r[1:] for r in con.execute("SELECT material_id, sum(volume_m3), sum(mass_kg), sum(carbon_kgco2e), "
                                            "sum(biogenic_kgco2e) FROM net_quantities GROUP BY 1")}
    assert got.keys() == {r["materialId"] for r in panel["rows"]}
    for r in panel["rows"]:
        want = (r["volumeM3"], r["massKg"], r["carbonKg"], r["biogenicKg"])
        assert got[r["materialId"]] == pytest.approx(want, abs=1e-9), r["materialId"]
    # each entity's net columns are the sums of its rows
    total = sum(con.execute(f"SELECT total(net_volume_m3) FROM {t}").fetchone()[0] for t in query.NET_TABLES)
    assert total == pytest.approx(panel["totals"]["volumeM3"])
    con.close()


@needs_node
def test_net_quantities_count_the_units_of_coursed_layers():
    """#367: whole_units and cut_units are the panel's, by material, and NULL for a layer that is not coursed."""
    panel = query._viewer_quantities(TH)
    r = run_query(TH, "SELECT material_id, sum(whole_units), sum(cut_units) FROM net_quantities GROUP BY 1")
    got = {m: (whole, cut) for m, whole, cut in r["rows"]}
    assert got == {m["materialId"]: (m["wholeUnits"], m["cutUnits"]) for m in panel["rows"]}
    counted = {m: n for m, n in got.items() if n[0] is not None}
    assert counted and all(isinstance(n, int) for pair in counted.values() for n in pair)
    assert any(pair == (None, None) for pair in got.values())
    assert run_query(TH, "SELECT count(*) FROM net_quantities WHERE joint = 1 AND (whole_units IS NOT NULL "
                         "OR cut_units IS NOT NULL)")["rows"] == [[0]]


@needs_node
def test_net_wall_is_less_than_gross_at_its_corners():
    r = run_query(TH, "SELECT sum(volume_m3), sum(net_volume_m3) FROM elements WHERE ifc_type LIKE 'IfcWall%'")
    gross, net = r["rows"][0]
    assert 0 < net < gross
    assert query.NET_NOTE in r["notes"]
    layers = run_query(TH, "SELECT layer, layer_name, function, storey_id FROM net_quantities "
                           "WHERE entity_id='element-wall-south-gf' AND joint = 0 ORDER BY layer")["rows"]
    assert layers == run_query(TH, "SELECT layer, layer_name, function, storey_id FROM quantities "
                                   "WHERE entity_id='element-wall-south-gf' ORDER BY layer")["rows"]


@needs_node
def test_net_slab_opening_is_clipped_to_the_outline(tmp_path):
    b = tmp_path / "b.oebf"
    shutil.copytree(TH, b)
    oid, pid = run_query(b, "SELECT id, boundary_path_id FROM openings WHERE host_type='slab'")["rows"][0]
    f = b / "paths" / f"{pid}.json"
    path = json.loads(f.read_text())
    corners = [(5.0, 1.0), (7.0, 1.0), (7.0, 2.0), (5.0, 2.0)]   # the slab ends at x = 5.4
    path["segments"] = [{"type": "line", "start": {"x": p[0], "y": p[1], "z": 0}, "end": {"x": q[0], "y": q[1], "z": 0}}
                        for p, q in zip(corners, corners[1:] + corners[:1])]
    f.write_text(json.dumps(path))
    gross, area, net = one(b, "SELECT gross_area_m2, area_m2, net_area_m2 FROM slabs WHERE id='slab-gf'")
    assert area == pytest.approx(gross - 2.0)
    assert net == pytest.approx(gross - 0.4)


@needs_node
def test_net_figures_from_an_archive(tmp_path):
    out = tmp_path / "th.oebfz"
    assert CliRunner().invoke(cli, ["pack", str(TH), str(out)]).exit_code == 0
    sql = "SELECT sum(volume_m3) FROM net_quantities"
    assert one(out, sql) == pytest.approx(one(TH, sql))


def test_node_runs_only_for_a_statement_that_reads_a_net_figure(monkeypatch):
    calls = []

    def fake(bundle):
        calls.append(bundle)
        return {"parts": [], "slabAreas": {}, "skipped": [], "notes": []}

    monkeypatch.setattr(query, "_viewer_quantities", fake)
    for sql in ("SELECT volume_m3, net_face_area_m2 FROM elements", "SELECT net_area_m2 FROM spaces",
                "SELECT 'net_volume_m3' FROM elements", "SELECT * FROM quantities"):
        run_query(TH, sql)
    assert calls == []
    for n, sql in enumerate(("SELECT * FROM elements", "SELECT sum(Net_Volume_M3) FROM slabs", "SELECT count(*) FROM net_quantities",
                             "WITH n AS (SELECT * FROM net_quantities) SELECT 1 FROM n;",
                             "-- a comment\nSELECT id FROM elements WHERE net_mass_kg > 1"), 1):
        run_query(TH, sql)
        assert len(calls) == n, sql
    with pytest.raises(QueryError, match="read-only"):
        run_query(TH, "DELETE FROM net_quantities")


@pytest.mark.parametrize("node", ["/nonexistent/node", "false"])
def test_net_figures_are_null_with_a_note_without_node(monkeypatch, node):
    monkeypatch.setenv("OEBF_NODE", shutil.which(node) or node)
    r = run_query(TH, "SELECT volume_m3, net_volume_m3 FROM elements")
    assert all(g > 0 and n is None for g, n in r["rows"])
    assert any(n.startswith("Net figures not available") for n in r["notes"])
