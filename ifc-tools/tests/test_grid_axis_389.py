"""Radial and arc grid axes as a junction's location (#389). The cases of fixtures/grid are shared with the viewer."""
import json
from pathlib import Path

import pytest

from oebf.grid_axis import axes_problem, intersect_axes, is_drawable
from oebf.validate import validate_bundle

from test_validate import bundle, edit  # noqa: F401  (fixture)

CASES = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "grid" / "axis-intersections.json").read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["name"])
def test_shared_cases(case):
    a, b = case["a"], case["b"]
    if "point" in case:
        assert intersect_axes(a, b) == pytest.approx(tuple(case["point"]), abs=1e-8)
        assert axes_problem(a, b) is None
    else:
        assert case["problem"] in axes_problem(a, b)
        with pytest.raises(ValueError, match=case["problem"]):
            intersect_axes(a, b)


def test_is_drawable():
    assert is_drawable({"direction": "arc", "radius_m": 1})
    assert not is_drawable({"direction": "arc", "radius_m": 0})
    assert not is_drawable({"direction": "radial", "angle_deg": True})
    assert not is_drawable({"direction": "radial", "angle_deg": 0, "origin": {"x": "1", "y": 0}})
    assert not is_drawable(None)


def _locate(bundle, axes, extra):
    edit(bundle / "grids" / "grid-structural.json", lambda g: g["axes"].extend(extra))
    edit(bundle / "junctions" / "junction-se-corner.json", lambda j: j["location"].update(axes=axes))
    return [(p.code, p.message, p.pointer) for p in validate_bundle(bundle) if p.code.startswith("location-")]


@pytest.mark.parametrize("axes, extra, code, message", [
    (["R", "S"], [{"id": "R", "direction": "radial", "angle_deg": 0}, {"id": "S", "direction": "radial", "angle_deg": 45}],
     None, None),
    (["R", "S"], [{"id": "R", "direction": "radial", "angle_deg": 30},
                  {"id": "S", "direction": "radial", "angle_deg": 210}],
     "location-parallel", 'axes "R" and "S" are parallel and do not intersect'),
    (["C", "A"], [{"id": "C", "direction": "arc", "radius_m": 40}],
     "location-axes", 'Axes "C" and "A" meet at two points, so they do not name one place'),
    (["C", "D"], [{"id": "C", "direction": "arc", "radius_m": 3}, {"id": "D", "direction": "arc", "radius_m": 4}],
     "location-axes", 'Axes "C" and "D" are both arcs; a point needs a straight or radial axis'),
])
def test_validate_location(bundle, axes, extra, code, message):  # noqa: F811
    assert _locate(bundle, axes, extra) == ([(code, message, "/location/axes")] if code else [])


@pytest.mark.parametrize("axes", [5, [5, "A", None], [{"direction": "radial"}, "a-string", {"id": ["x"]}]])
def test_axes_that_break_the_schema_do_not_crash(bundle, axes):  # noqa: F811
    edit(bundle / "grids" / "grid-structural.json", lambda g: g.update(axes=axes))
    assert any(p.code == "schema" for p in validate_bundle(bundle))
