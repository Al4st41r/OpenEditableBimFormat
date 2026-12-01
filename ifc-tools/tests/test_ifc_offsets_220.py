"""start_offset / end_offset on an element: metres removed from that end of its path, negative extends (#98, #220).
The viewer trims the path before sweeping (sweep.js offsetPolyline); the exporter must do the same."""
import json
import math

import ifcopenshell
import ifcopenshell.util.placement as placement
import pytest

from oebf.ifc_exporter import _offset_path, export_ifc


def _line(a, b):
    return {"type": "line", "start": {"x": a[0], "y": a[1], "z": 0.0}, "end": {"x": b[0], "y": b[1], "z": 0.0}}


def _xy(p):
    return (round(p["x"], 6), round(p["y"], 6))


def test_a_line_is_shortened_at_both_ends():
    out = _offset_path({"segments": [_line((3, 0), (6, 0))]}, 0.173, 0.173)
    seg = out["segments"][0]
    assert _xy(seg["start"]) == (3.173, 0.0) and _xy(seg["end"]) == (5.827, 0.0)


def test_a_negative_offset_extends_the_line():
    seg = _offset_path({"segments": [_line((0, 0), (0, 4))]}, -0.5, -0.25)["segments"][0]
    assert _xy(seg["start"]) == (0.0, -0.5) and _xy(seg["end"]) == (0.0, 4.25)


def test_an_offset_longer_than_a_segment_drops_it_and_trims_the_next():
    path = {"segments": [_line((0, 0), (1, 0)), _line((1, 0), (1, 3))], "closed": True}
    out = _offset_path(path, 1.5, 0.0)
    assert len(out["segments"]) == 1 and _xy(out["segments"][0]["start"]) == (1.0, 0.5)
    assert "closed" not in out


def test_offsets_that_use_up_the_path_are_ignored_and_no_offsets_leave_it_as_it_is():
    path = {"segments": [_line((0, 0), (1, 0))]}
    assert _offset_path(path, 0.6, 0.5) is path
    assert _offset_path(path, 0.0, 0.0) is path


def test_a_spline_is_trimmed_along_its_points():
    path = {"segments": [{"type": "spline", "points": [{"x": 0, "y": 0, "z": 0}, {"x": 1, "y": 0, "z": 0}, {"x": 1, "y": 2, "z": 0}]}]}
    pts = _offset_path(path, 1.25, 0.5)["segments"][0]["points"]
    assert [_xy(p) for p in pts] == [(1.0, 0.25), (1.0, 1.5)]


def test_an_arc_stays_an_arc_on_its_circle():
    # a half circle of radius 1 about the origin, from (1, 0) through (0, 1) to (-1, 0): pi long
    path = {"segments": [{"type": "arc", "start": {"x": 1, "y": 0, "z": 0}, "mid": {"x": 0, "y": 1, "z": 0},
                          "end": {"x": -1, "y": 0, "z": 0}}]}
    q = math.pi / 4
    seg = _offset_path(path, q, q)["segments"][0]
    for key in ("start", "mid", "end"):
        assert math.hypot(seg[key]["x"], seg[key]["y"]) == pytest.approx(1.0)
    assert _xy(seg["start"]) == (round(math.cos(q), 6), round(math.sin(q), 6))
    assert _xy(seg["mid"]) == (0.0, 1.0)
    assert _xy(seg["end"]) == (round(-math.cos(q), 6), round(math.sin(q), 6))


def test_an_arc_extended_at_its_start_gets_a_line_along_its_tangent():
    path = {"segments": [{"type": "arc", "start": {"x": 1, "y": 0, "z": 0}, "mid": {"x": 0, "y": 1, "z": 0},
                          "end": {"x": -1, "y": 0, "z": 0}}]}
    out = _offset_path(path, -0.5, 0.0)["segments"]
    assert out[0]["type"] == "line" and _xy(out[0]["start"]) == (1.0, -0.5) and _xy(out[0]["end"]) == (1.0, 0.0)


def test_an_exported_wall_runs_between_its_offsets(minimal_oebf_bundle, tmp_path):
    # the #128 NMB case: a partition on a path from x = 0 to 5 with 0.173 removed at each end
    elem_file = next((minimal_oebf_bundle / "elements").glob("*.json"))
    elem = json.loads(elem_file.read_text())
    elem.update({"start_offset": 0.173, "end_offset": 0.173})
    elem_file.write_text(json.dumps(elem))
    out = tmp_path / "o.ifc"
    export_ifc(minimal_oebf_bundle, out)
    wall = ifcopenshell.open(str(out)).by_type("IfcWall")[0]
    body = next(r for r in wall.Representation.Representations if r.RepresentationIdentifier == "Body")
    assert body.Items[0].Depth == pytest.approx(5.0 - 2 * 0.173)
    m = placement.get_local_placement(wall.ObjectPlacement)
    path = json.loads(next((minimal_oebf_bundle / "paths").glob("*.json")).read_text())
    s, e = path["segments"][0]["start"], path["segments"][0]["end"]
    length = math.hypot(e["x"] - s["x"], e["y"] - s["y"])
    t = ((e["x"] - s["x"]) / length, (e["y"] - s["y"]) / length)
    assert m[0][3] == pytest.approx(s["x"] + t[0] * 0.173) and m[1][3] == pytest.approx(s["y"] + t[1] * 0.173)
