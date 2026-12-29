"""A wall top attached to the underside of a slab or roof element above it (#305)."""

import json
import math
from pathlib import Path

import pytest

import ifcopenshell

from oebf import top_attach
from oebf.ifc_exporter import export_ifc
from oebf.rules import path_length
from oebf.validate import validate_bundle

from test_ifc_walls_180 import _bundle, _p, _verts

LINE = [{"type": "line", "start": _p(0, 0), "end": _p(10, 0)}]


def test_slab_underside_is_level_at_elevation_less_thickness():
    plane = top_attach.slab_underside({"elevation_m": 3.0, "thickness_m": 0.25})
    assert plane == {"type": "plane", "point": {"x": 0, "y": 0, "z": 2.75}, "normal": {"x": 0, "y": 0, "z": 1}}
    assert top_attach.slab_underside({"thickness_m": 0.2})["point"]["z"] == pytest.approx(-0.2)
    assert top_attach.slab_underside({"elevation_m": 3}) is None


def test_level_element_underside_is_lowered_by_the_profile_bottom():
    plane = top_attach.element_underside([(0, 0, 3), (4, 0, 3), (4, 5, 3)], -0.1)
    assert plane["point"] == {"x": 0, "y": 0, "z": 2.9}
    assert plane["normal"] == {"x": 0, "y": 0, "z": 1}


def test_sloping_element_underside_is_a_tilted_plane():
    plane = top_attach.element_underside([(0, 0, 3), (10, 0, 5)], 0.0)
    assert plane["normal"]["x"] == pytest.approx(-0.2 / (1 + 0.04) ** 0.5, abs=1e-8)
    assert plane["normal"]["y"] == 0
    assert plane["point"] == {"x": 0, "y": 0, "z": 3}


def test_a_bendy_sloping_or_vertical_path_gives_no_single_plane():
    assert top_attach.element_underside([(0, 0, 3), (5, 0, 4), (5, 5, 5)], 0) is None
    assert top_attach.element_underside([(0, 0, 0), (0, 0, 3)], 0) is None


def test_profile_bottom():
    assert top_attach.profile_bottom({"assembly": [{"thickness": 0.1}]}) == 0
    region = {"type": "region", "vertices": [{"x": 0, "y": -0.3}, {"x": 1, "y": 0.2}, {"x": 1, "y": 0}]}
    assert top_attach.profile_bottom({"assembly": [{"thickness": 0.1}, region]}) == pytest.approx(-0.3)
    assert top_attach.profile_bottom({"id": "lib", "layers": [{"thickness_m": 0.1}]}) == 0


def _files(files):
    def read(rel):
        if rel not in files:
            raise FileNotFoundError(rel)
        return files[rel]
    return read


def test_resolve_adds_the_plane_to_existing_top_planes():
    files = _files({"slabs/roof.json": {"elevation_m": 3, "thickness_m": 0.2}})
    own = {"type": "plane", "height_at_start_m": 2, "height_at_end_m": 2}
    out = top_attach.resolve({"id": "w", "top": own, "top_attach": "roof"}, files)
    assert out["top"][0] == own and out["top"][1]["point"]["z"] == pytest.approx(2.8)
    assert top_attach.resolve({"id": "w", "top_attach": "roof"}, files)["top"]["type"] == "plane"


def test_self_reference_and_unreadable_targets_warn_and_keep_the_top():
    warned = []
    elem = {"id": "w", "top_attach": "w"}
    assert top_attach.resolve(elem, _files({}), warned.append) is elem
    elem2 = {"id": "w", "top_attach": "nothing"}
    assert top_attach.resolve(elem2, _files({}), warned.append) is elem2
    assert len(warned) == 2 and "itself" in warned[0]


def _target(*points):
    return _files({
        "elements/r.json": {"path_id": "p", "profile_id": "q"},
        "paths/p.json": {"segments": [{"type": "line", "start": _p(*a), "end": _p(*b)} for a, b in zip(points, points[1:])]},
        "profiles/q.json": {"assembly": [{"thickness": 0.1}]},
    })


def test_a_bendy_sloping_target_gives_a_plane_per_leg():
    own = {"type": "plane", "height_at_start_m": 2, "height_at_end_m": 2}
    out = top_attach.resolve({"id": "w", "top": own, "top_attach": "r"}, _target((0, 0, 3), (5, 0, 4), (5, 5, 5)), pytest.fail)
    assert out["top"][0] == own and [len(t["boundary"]) for t in out["top"][1:]] == [4, 4]


def test_a_target_with_a_vertical_part_warns():
    warned = []
    elem = {"id": "w", "top_attach": "r"}
    assert top_attach.resolve(elem, _target((0, 0, 0), (0, 0, 3), (5, 0, 4)), warned.append) is elem
    assert "vertical part or that turns back on itself" in warned[0]


def test_a_roof_element_is_found_by_directory(tmp_path):
    b = _bundle(tmp_path, LINE)
    (b / "elements" / "roof.json").write_text(json.dumps({"id": "roof", "path_id": "rp", "profile_id": "rq"}))
    (b / "paths" / "rp.json").write_text(json.dumps({"segments": [
        {"type": "line", "start": _p(0, 0, 3), "end": _p(10, 0, 5)}]}))
    (b / "profiles" / "rq.json").write_text(json.dumps({"assembly": [{"thickness": 0.2}]}))
    plane = top_attach.attached_underside({"id": "w", "top_attach": "roof"}, b)
    assert plane["point"]["z"] == 3 and plane["normal"]["x"] < 0


def _attached_bundle(tmp_path):
    b = _bundle(tmp_path, LINE)
    (b / "slabs").mkdir()
    (b / "slabs" / "roof-slab.json").write_text(json.dumps(
        {"id": "roof-slab", "type": "Slab", "elevation_m": 2.2, "thickness_m": 0.2}))
    wall = json.loads((b / "elements" / "wall-a.json").read_text())
    wall["top_attach"] = "roof-slab"
    (b / "elements" / "wall-a.json").write_text(json.dumps(wall))
    model = json.loads((b / "model.json").read_text())
    model["slabs"] = ["roof-slab"]
    (b / "model.json").write_text(json.dumps(model))
    return b


def test_export_clips_the_wall_at_the_slab_underside(tmp_path):
    b = _attached_bundle(tmp_path)
    out = tmp_path / "out.ifc"
    export_ifc(b, out)
    (wall,) = ifcopenshell.open(str(out)).by_type("IfcWall")
    assert wall.Representation.Representations[0].Items[0].is_a("IfcBooleanClippingResult")
    v, _ = _verts(wall)
    assert v[:, 2].max() == pytest.approx(2.0, abs=1e-6)   # profile height 2.5 m, slab underside 2.0 m


def test_validator_checks_top_attach(tmp_path):
    b = _attached_bundle(tmp_path)
    assert not [p for p in validate_bundle(b) if p.code == "top-attach-missing"]
    for value in ("wall-a", "nowhere"):
        wall = json.loads((b / "elements" / "wall-a.json").read_text())
        wall["top_attach"] = value
        (b / "elements" / "wall-a.json").write_text(json.dumps(wall))
        assert [p.code for p in validate_bundle(b) if p.code == "top-attach-missing"] == ["top-attach-missing"]


def test_element_on_a_rising_arc_gives_the_planes_the_viewer_gives():
    """#371: the same fixture as viewer/src/geometry/topAttach.test.js."""
    case = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "top-attach" / "rising-arc.json").read_text())
    planes = top_attach.attached_underside(case["element"], lambda rel: case["files"][rel] if rel in case["files"] else _missing(rel))
    assert planes == case["planes"]
    assert len(planes) == 32


def _missing(rel):
    raise KeyError(rel)


def test_a_rising_arc_is_as_long_as_its_plan_arc_and_rise():
    h = 10 * math.cos(math.pi / 4)
    path = {"segments": [{"type": "arc", "start": _p(10, 0), "mid": _p(h, h), "end": {"x": 0, "y": 10, "z": 2}}]}
    assert path_length(path) == pytest.approx(math.hypot(5 * math.pi, 2))
