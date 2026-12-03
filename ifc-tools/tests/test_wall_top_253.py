"""Bounded wall tops that raise the wall (#253): a bounded plane sets the top inside its boundary, raising as well as
lowering; outside every boundary (with no unbounded plane) the wall keeps its profile height. In IFC the body reaches
the bounded plane and level bounded clips at the profile height cover the parts of the wall outside every boundary."""

import math

import pytest

from oebf import wall_top
from oebf.validate import validate_bundle

from test_ifc_walls_180 import _bundle, _p, _round_trip, _verts, _volume
from test_ifc_walls_190 import _exported

LINE = [{"type": "line", "start": _p(0, 0), "end": _p(10, 0)}]
BOX = [{"x": -1, "y": -1}, {"x": 4, "y": -1}, {"x": 4, "y": 1}, {"x": -1, "y": 1}]
HIGH = {"type": "plane", "height_at_start_m": 5.0, "height_at_end_m": 5.0, "boundary": BOX}
PTS = [(0, 0, 0), (10, 0, 0)]


def test_max_above_counts_a_bounded_plane_above_the_profile_height():
    assert wall_top.max_above(wall_top.planes(HIGH, PTS[0], PTS[1]), PTS, 0.2) == pytest.approx(5)
    # with an unbounded plane as well, the lowest wins where both apply
    both = wall_top.planes([{"type": "plane", "height_at_start_m": 3, "height_at_end_m": 3}, HIGH], PTS[0], PTS[1])
    assert wall_top.max_above(both, PTS, 0.2) == pytest.approx(3)


def test_profile_height_caps_cover_the_wall_outside_the_boundary():
    (cap,) = wall_top.profile_height_caps(wall_top.planes(HIGH, PTS[0], PTS[1]), PTS, 2.5, 0.2)
    point, normal, bound = cap
    assert normal == (0.0, 0.0, 1.0)
    assert point[2] == pytest.approx(2.5)
    xs, ys = [p[0] for p in bound], [p[1] for p in bound]
    assert (min(xs), max(xs)) == pytest.approx((4, 10.2))
    assert (min(ys), max(ys)) == pytest.approx((-0.2, 0.2))
    assert not wall_top.inside_polygon(bound, 3.9, 0) and wall_top.inside_polygon(bound, 4.1, 0)


def test_profile_height_caps_end_on_a_slanting_edge_and_mitre_corners():
    slant = [{"x": -1, "y": -1}, {"x": 5, "y": -1}, {"x": 3, "y": 1}, {"x": -1, "y": 1}]   # crosses y = 0 at x = 4
    (cap,) = wall_top.profile_height_caps(wall_top.planes({**HIGH, "boundary": slant}, PTS[0], PTS[1]), PTS, 2.5, 0.2)
    near = sorted((p for p in cap[2] if p[0] < 6), key=lambda p: p[1])
    assert near[0] == pytest.approx((4.2, -0.2)) and near[1] == pytest.approx((3.8, 0.2))
    corner = [(0, 0, 0), (10, 0, 0), (10, 10, 0)]
    mid = [{"x": 3, "y": -1}, {"x": 6, "y": -1}, {"x": 6, "y": 1}, {"x": 3, "y": 1}]
    caps = wall_top.profile_height_caps(wall_top.planes({**HIGH, "boundary": mid}, corner[0], corner[-1]), corner, 2.5, 0.2)
    # one per leg and stretch outside the boundary (#257): x 0..3 and 6..10 on the first leg, the second leg
    assert len(caps) == 3
    # the corner is mitred: the outer corner is covered, by one strip only, and the second leg's strip runs on
    for x, y in ((10.15, -0.1), (10.1, -0.15), (9.9, 0.1), (10, 5)):
        assert sum(wall_top.inside_polygon(c[2], x, y) for c in caps) == 1
    assert wall_top.inside_polygon(caps[2][2], 10.15, -0.1) and wall_top.inside_polygon(caps[1][2], 10.1, -0.15)


def test_no_caps_with_an_unbounded_plane():
    both = wall_top.planes([{"type": "plane", "height_at_start_m": 6, "height_at_end_m": 6}, HIGH], PTS[0], PTS[1])
    assert wall_top.profile_height_caps(both, PTS, 2.5, 0.2) == []
    assert wall_top.profile_height_caps([], PTS, 2.5, 0.2) == []


def test_a_bounded_plane_above_the_profile_height_raises_the_wall_inside_its_boundary(tmp_path):
    bundle = _bundle(tmp_path, LINE, caps={"top": HIGH})
    ifc = _exported(bundle, tmp_path)
    halves = ifc.by_type("IfcPolygonalBoundedHalfSpace")
    assert len(halves) == 2   # the plane, and the level clip at the profile height outside its boundary
    assert not ifc.by_type("IfcHalfSpaceSolid", include_subtypes=False)
    (wall,) = ifc.by_type("IfcWall")
    v, _ = _verts(wall)
    assert v[:, 2].max() == pytest.approx(5, abs=1e-6)
    # 4 m at 5 m and 6 m at the profile height 2.5 m, 0.3 m thick
    assert _volume(wall) == pytest.approx((4 * 5 + 6 * 2.5) * 0.3, rel=1e-6)


def test_the_raised_wall_comes_back_as_the_original_json(tmp_path):
    """#257: the body raised to 5.01 m and the level clip at the profile height are the exporter's own (#253); the
    importer takes them back out, so the wall returns with its profile height and its one bounded plane."""
    bundle = _bundle(tmp_path, LINE, caps={"top": HIGH})
    _, back, element, _, profile = _round_trip(bundle, tmp_path)
    assert profile["height_limit_m"] == pytest.approx(2.5, abs=1e-9)
    top = element["top"]
    assert isinstance(top, dict)
    assert top["boundary"] == BOX
    assert (top["height_at_start_m"], top["height_at_end_m"]) == pytest.approx((5, 5), abs=1e-9)
    assert validate_bundle(back) == []
    # the top read back gives the same wall as the original: 5 m inside the box, the profile height outside it
    planes = wall_top.planes(top, PTS[0], PTS[1])
    for x in (1, 3.9):
        assert wall_top.top_z(planes, x, 0) == pytest.approx(5)
    for x in (4.1, 9.9):
        assert math.isinf(wall_top.top_z(planes, x, 0))


def test_to_json_keeps_nine_decimals_of_a_shallow_normal():
    """#253: a shallow slope read from an IFC keeps its precision; 6 decimals moved the plane over a long wall."""
    n = (0.0, 0.0001234567891, 1.0)
    k = math.hypot(*n)
    n = tuple(v / k for v in n)
    out = wall_top.to_json([((0.0, 0.0, 3.0), n, None)], (0.0, 0.0, 0.0), (10.0, 0.0, 0.0), True)
    assert out["normal"]["y"] == round(n[1], 9)
    assert abs(out["normal"]["y"] - n[1]) < 1e-9
    assert out["normal"]["x"] == 0.0 and math.copysign(1, out["normal"]["x"]) == 1.0
