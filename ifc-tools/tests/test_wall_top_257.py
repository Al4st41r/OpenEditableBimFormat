"""Sloping wall tops, gaps left after #253 (#257): a wall of coursed regions only is exported as a wall, its top
clipped as a wall with bands is; a wall raised by a bounded plane comes back as its original JSON; and a bounded clip
on a middle piece of a wall of several pieces is read back."""

import json
import math
import pathlib

import ifcopenshell.util.element
import pytest

from oebf import wall_top
from oebf.ifc_exporter import _wall_layers
from oebf.validate import validate_bundle

from test_ifc_walls_180 import _bundle, _p, _round_trip, _verts, _volume
from test_ifc_walls_190 import _exported

LINE = [{"type": "line", "start": _p(0, 0), "end": _p(10, 0)}]
BOX = [{"x": -1, "y": -1}, {"x": 4, "y": -1}, {"x": 4, "y": 1}, {"x": -1, "y": 1}]
HIGH = {"type": "plane", "height_at_start_m": 5.0, "height_at_end_m": 5.0, "boundary": BOX}
EXAMPLE = pathlib.Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf" / "profiles"
BRICK = json.loads((EXAMPLE / "profile-brick-leaf-coursed.json").read_text())   # 0.102 m wide, left face on the path


def _coursed(tmp_path, segments=LINE, caps=None, **profile):
    """The _bundle wall with the example's coursed brick leaf (no band) as its profile, 2.5 m high."""
    b = _bundle(tmp_path, segments, caps=caps)
    doc = {"id": "profile-a", "type": "Profile", "width": BRICK["width"], "origin": BRICK["origin"],
           "height_limit_m": 2.5, "assembly": BRICK["assembly"], **profile}
    (b / "profiles" / "profile-a.json").write_text(json.dumps(doc))
    return b


def _layers(entity):
    usage = ifcopenshell.util.element.get_material(entity, should_skip_usage=False)
    return [(layer.Material.Name, layer.LayerThickness) for layer in usage.ForLayerSet.MaterialLayers]


# ── a wall of coursed regions only ───────────────────────────────────────────

def test_wall_layers_of_coursed_regions():
    layers, origin_x = _wall_layers(BRICK)
    assert [(l["material_id"], l["thickness"]) for l in layers] == [("mat-brick-common", pytest.approx(0.102))]
    assert origin_x == 0
    unit = lambda x0, x1, mat: {"type": "region", "material_id": mat, "name": mat, "repeat_y_m": 0.075,
                                "vertices": [{"x": x0, "y": 0}, {"x": x1, "y": 0}, {"x": x1, "y": 0.065}, {"x": x0, "y": 0.065}]}
    dpc = {"type": "region", "material_id": "mat-dpc", "vertices": [{"x": 0, "y": 0.15}, {"x": 0.1, "y": 0.15}, {"x": 0, "y": 0.16}]}
    # two leaves with a 50 mm gap, a header course overlapping the first, a plain region (left out); origin 0.2 m in
    profile = {"origin": {"x": 0.25}, "assembly": [unit(0.15, 0.25, "a"), unit(0.15, 0.2, "b"), unit(0.3, 0.4, "c"), dpc]}
    layers, origin_x = _wall_layers(profile)
    assert [(l["material_id"], round(l["thickness"], 9)) for l in layers] == [("a", 0.1), ("mat-unset", 0.05), ("c", 0.1)]
    assert origin_x == pytest.approx(0.1)
    # regions only, none coursed: a section
    assert _wall_layers({"assembly": [dpc]}) == ([], None)


def test_a_coursed_wall_is_exported_as_a_wall_of_its_courses(tmp_path):
    ifc = _exported(_coursed(tmp_path), tmp_path)
    (wall,) = ifc.by_type("IfcWall")
    assert [t for _, t in _layers(wall)] == [pytest.approx(0.102)]   # one layer, the brick leaf
    v, _ = _verts(wall)
    assert v[:, 2].max() == pytest.approx(2.5, abs=1e-6)
    # the leaf's left face is on the path, so it lies on the path's right (y = 0 .. -0.102)
    assert (v[:, 1].min(), v[:, 1].max()) == pytest.approx((-0.102, 0), abs=1e-6)
    assert _volume(wall) == pytest.approx(10 * 2.5 * 0.102, rel=1e-6)


def test_a_coursed_wall_is_cut_by_a_sloping_top(tmp_path):
    top = {"type": "plane", "height_at_start_m": 2.0, "height_at_end_m": 4.0}
    ifc = _exported(_coursed(tmp_path, caps={"top": top}), tmp_path)
    (wall,) = ifc.by_type("IfcWall")
    assert ifc.by_type("IfcHalfSpaceSolid")
    v, _ = _verts(wall)
    assert v[:, 2].max() == pytest.approx(4, abs=1e-3)
    assert _volume(wall) == pytest.approx(10 * 3 * 0.102, rel=1e-3)


def test_a_coursed_wall_raised_by_a_bounded_plane_comes_back_as_its_json(tmp_path):
    bundle = _coursed(tmp_path, caps={"top": HIGH})
    ifc = _exported(bundle, tmp_path)
    (wall,) = ifc.by_type("IfcWall")
    assert len(ifc.by_type("IfcPolygonalBoundedHalfSpace")) == 2
    assert _volume(wall) == pytest.approx((4 * 5 + 6 * 2.5) * 0.102, rel=1e-6)
    _, back, element, _, profile = _round_trip(bundle, tmp_path)
    assert element["top"] == {**HIGH, "boundary": [{k: float(v) for k, v in p.items()} for p in BOX]}
    assert profile["height_limit_m"] == pytest.approx(2.5, abs=1e-9)
    assert [l["thickness"] for l in profile["assembly"]] == [pytest.approx(0.102)]
    assert validate_bundle(back) == []


# ── a bounded clip on a middle piece is read back ────────────────────────────

# a U whose legs rise, so each leg is its own solid (_assign_sloping_body) and carries its own copy of the clips
U = [{"type": "line", "start": _p(0, 0, 0), "end": _p(4, 0, 0.2)},
     {"type": "line", "start": _p(4, 0, 0.2), "end": _p(4, 6, 0.5)},
     {"type": "line", "start": _p(4, 6, 0.5), "end": _p(0, 6, 0.7)}]
MIDDLE = [{"x": 3, "y": 1}, {"x": 5, "y": 1}, {"x": 5, "y": 5}, {"x": 3, "y": 5}]   # over the middle leg only
ENDS = ((0, 0, 0), (0, 6, 0.7))


@pytest.mark.parametrize("z", [1.5, 4.0])   # under the profile height (#222), and raising the wall (#253)
def test_a_bounded_plane_over_a_middle_piece_comes_back(tmp_path, z):
    top = {"type": "plane", "point": {"x": 4, "y": 3, "z": z}, "normal": {"x": 0, "y": 0, "z": 1}, "boundary": MIDDLE}
    model, back, element, _, profile = _round_trip(_bundle(tmp_path, U, caps={"top": top}), tmp_path)
    (wall,) = model.by_type("IfcWall")
    assert len(wall.Representation.Representations[0].Items) == 3   # one solid per leg
    assert profile["height_limit_m"] == pytest.approx(2.5, abs=1e-9)
    got = element["top"]
    assert isinstance(got, dict)
    assert sorted((p["x"], p["y"]) for p in got["boundary"]) == sorted((p["x"], p["y"]) for p in MIDDLE)
    planes = wall_top.planes(got, *ENDS)
    assert wall_top.top_z(planes, 4, 3) == pytest.approx(wall_top.top_z(wall_top.planes(top, *ENDS), 4, 3), abs=1e-6)
    assert math.isinf(wall_top.top_z(planes, 2, 0))
    assert validate_bundle(back) == []


# ── the profile-height clips ─────────────────────────────────────────────────

def _caps(top, pts, height=2.5, reach=0.2):
    return wall_top.profile_height_caps(wall_top.planes(top, pts[0], pts[-1]), pts, height, reach)


def _covering(caps, x, y):
    return [c for c in caps if wall_top.inside_polygon(c[2], x, y)]


def test_caps_keep_out_of_a_boundary_that_starts_near_a_corner():
    corner = [(0, 0, 0), (10, 0, 0), (10, 10, 0)]
    near = [{"x": 8, "y": 0.1}, {"x": 12, "y": 0.1}, {"x": 12, "y": 5}, {"x": 8, "y": 5}]   # 0.1 m up the second leg
    caps = _caps({**HIGH, "boundary": near}, corner)
    for x, y in ((9.9, 0.15), (10.1, 0.15), (9.85, 0.18), (8.5, 0.15)):   # inside the boundary
        assert _covering(caps, x, y) == []
    for x, y in ((10.1, 0.05), (9.9, 0.05), (10.15, -0.15), (8.5, -0.1), (10, 7)):   # outside it: covered, once
        assert len(_covering(caps, x, y)) == 1


def test_caps_of_a_closed_path_wholly_outside_meet_on_the_mitres():
    square = [(0, 0, 0), (4, 0, 0), (4, 4, 0), (0, 4, 0), (0, 0, 0)]
    far = [{"x": 20, "y": 20}, {"x": 21, "y": 20}, {"x": 21, "y": 21}]
    caps = _caps({**HIGH, "boundary": far}, square)
    assert len(caps) == 4
    for x, y in ((-0.1, -0.05), (-0.05, -0.1), (0.15, 0.05), (0.05, 0.15), (4.1, 4.05), (3.9, -0.1), (2, 0), (0, 2)):
        assert len(_covering(caps, x, y)) == 1


def test_caps_follow_a_sloping_path():
    rising = [(0, 0, 0), (10, 0, 1)]
    (cap,) = _caps(HIGH, rising)
    assert wall_top.plane_z(cap, 8, 0) == pytest.approx(0.8 + 2.5)
    assert wall_top.plane_z(cap, 4.5, 0.1) == pytest.approx(0.45 + 2.5)
