"""Bounded wall tops (#222): a plane in an element's `top` may carry a plan `boundary`, and applies only inside it.
It is exported as an IfcPolygonalBoundedHalfSpace with an upright prism and read back with its boundary."""

import math

import pytest

from oebf import ifc_shapes, wall_top
from oebf.validate import validate_bundle

from test_ifc_walls_180 import _bundle, _p, _round_trip, _verts, _volume
from test_ifc_walls_190 import _exported

LINE = [{"type": "line", "start": _p(0, 0), "end": _p(10, 0)}]
BOX = [{"x": -1, "y": -1}, {"x": 4, "y": -1}, {"x": 4, "y": 1}, {"x": -1, "y": 1}]
LEVEL = {"type": "plane", "height_at_start_m": 2.0, "height_at_end_m": 2.0, "boundary": BOX}
TRIANGLE = [{"x": 4, "y": -1}, {"x": 10, "y": -1}, {"x": 7, "y": 1}]
# under the profile height (2.5 m) everywhere on the wall, so only cuts down (a bounded plane above it raises, #253)
SLOPING = {"type": "plane", "point": {"x": 4, "y": 0, "z": 1.0}, "normal": {"x": -0.2, "y": 0, "z": 1}, "boundary": TRIANGLE}


def test_a_bounded_plane_applies_only_inside_its_boundary():
    (p,) = wall_top.planes(LEVEL, (0, 0, 0), (10, 0, 0))
    assert p[2] == [(-1, -1), (4, -1), (4, 1), (-1, 1)]
    assert wall_top.top_z([p], 2, 0) == pytest.approx(2)
    assert wall_top.top_z([p], 6, 0) == math.inf
    both = wall_top.planes([{"type": "plane", "height_at_start_m": 3, "height_at_end_m": 3}, LEVEL], (0, 0, 0), (10, 0, 0))
    assert wall_top.top_z(both, 2, 0) == pytest.approx(2)
    assert wall_top.top_z(both, 6, 0) == pytest.approx(3)


def test_max_above_counts_bounded_planes_where_they_apply():
    """#253: a bounded plane counts where it applies; points no plane covers are passed over."""
    pts = [(0, 0, 0), (10, 0, 0)]
    assert wall_top.max_above(wall_top.planes(LEVEL, pts[0], pts[1]), pts, 0.2) == pytest.approx(2)
    away = {**LEVEL, "boundary": [{"x": 20, "y": -1}, {"x": 30, "y": -1}, {"x": 30, "y": 1}]}
    assert wall_top.max_above(wall_top.planes(away, pts[0], pts[1]), pts, 0.2) == -math.inf
    planes = wall_top.planes([{"type": "plane", "height_at_start_m": 3, "height_at_end_m": 5}, {**LEVEL, "height_at_end_m": 9}],
                             pts[0], pts[1])
    assert wall_top.max_above(planes, pts, 0.2) == pytest.approx(5, abs=1e-6)


def test_a_boundary_of_fewer_than_three_points_is_ignored():
    (p,) = wall_top.planes({**LEVEL, "boundary": BOX[:2]}, (0, 0, 0), (10, 0, 0))
    assert p[2] is None
    assert wall_top.top_z([p], 6, 0) == pytest.approx(2)


def test_a_bounded_plane_is_written_as_a_polygonal_bounded_half_space(tmp_path):
    bundle = _bundle(tmp_path, LINE, caps={"top": LEVEL})
    ifc = _exported(bundle, tmp_path)
    (half,) = ifc.by_type("IfcPolygonalBoundedHalfSpace")
    assert not ifc.by_type("IfcHalfSpaceSolid", include_subtypes=False)
    assert half.Position.Axis is None or tuple(half.Position.Axis.DirectionRatios) == (0.0, 0.0, 1.0)
    (wall,) = ifc.by_type("IfcWall")
    v, _ = _verts(wall)
    assert v[:, 2].max() == pytest.approx(2.5, abs=1e-6)   # the profile height outside the boundary
    # 4 m at 2 m and 6 m at 2.5 m, 0.3 m thick
    assert _volume(wall) == pytest.approx((4 * 2 + 6 * 2.5) * 0.3, rel=1e-6)


def test_bounded_planes_come_back_with_their_boundaries(tmp_path, capsys):
    bundle = _bundle(tmp_path, LINE, caps={"top": [LEVEL, SLOPING]})
    _, back, element, _, profile = _round_trip(bundle, tmp_path)
    assert "left out" not in capsys.readouterr().out
    assert profile["height_limit_m"] == pytest.approx(2.5)
    level = next(t for t in element["top"] if len(t["boundary"]) == 4)
    sloping = next(t for t in element["top"] if len(t["boundary"]) == 3)
    assert level["boundary"] == BOX
    assert (level["height_at_start_m"], level["height_at_end_m"]) == pytest.approx((2, 2), abs=1e-9)
    assert sloping["boundary"] == TRIANGLE
    # 1 m at x = 4, rising 0.2 m per metre along x
    assert (sloping["height_at_start_m"], sloping["height_at_end_m"]) == pytest.approx((0.2, 2.2), abs=1e-9)
    assert validate_bundle(back) == []


def test_a_bounded_clip_whose_prism_is_not_upright_is_still_left_out(tmp_path, capsys):
    bundle = _bundle(tmp_path, LINE, caps={"top": {**SLOPING, "boundary": BOX}})
    ifc = _exported(bundle, tmp_path)
    (half,) = ifc.by_type("IfcPolygonalBoundedHalfSpace")
    half.Position.Axis = ifc.createIfcDirection((1.0, 0.0, 0.0))
    half.Position.RefDirection = ifc.createIfcDirection((0.0, 1.0, 0.0))
    (wall,) = ifc.by_type("IfcWall")
    segments = [{"type": "line", "start": (0.0, 0.0, 0.0), "end": (10.0, 0.0, 0.0)}]
    *_, notes, _height, tops = ifc_shapes.clip_path(wall, segments, 2.5, 0.3)
    assert tops == []
    assert any("sloping clip bounded to part of the wall was left out" in n for n in notes)


def test_a_gentle_slope_is_a_sloping_top_not_a_level_one(tmp_path):
    """A plane within 8 degrees of level used to be read as a level clip, losing its slope."""
    bundle = _bundle(tmp_path, LINE, caps={"top": {"type": "plane", "height_at_start_m": 2.0, "height_at_end_m": 2.5}})
    _, _, element, _, _ = _round_trip(bundle, tmp_path)
    assert (element["top"]["height_at_start_m"], element["top"]["height_at_end_m"]) == pytest.approx((2, 2.5), abs=1e-9)
