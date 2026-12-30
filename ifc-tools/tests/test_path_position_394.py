"""#394: path_position is measured along an arc, with its rise, so the IFC export places openings and hosted objects
on a curved wall where the viewer draws them. The point_along cases are shared with the browser
(fixtures/path-position/points.json)."""

import json
import math
import pathlib

import ifcopenshell
import ifcopenshell.util.element as ifc_element
import ifcopenshell.util.placement
import ifcopenshell.util.unit
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_openings import point_along

REPO = pathlib.Path(__file__).resolve().parents[2]
CASES = json.loads((REPO / "fixtures" / "path-position" / "points.json").read_text())["cases"]

# a semicircle of radius 3 about (3, 0), clockwise from the origin, then a line south
ARC = {"type": "arc", "start": {"x": 0, "y": 0, "z": 0}, "mid": {"x": 3, "y": 3, "z": 0}, "end": {"x": 6, "y": 0, "z": 0}}
LINE = {"type": "line", "start": {"x": 6, "y": 0, "z": 0}, "end": {"x": 6, "y": -4, "z": 0}}
ARC_LENGTH = 3 * math.pi
ACROSS = 0.05   # the profile origin is 50 mm from its left face, so the wall's centre is 50 mm left of the path
WIDTH = 0.9


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_point_along_shared_cases(case):
    got = point_along({"segments": case["segments"]}, case["distance"])
    assert got == pytest.approx(case["expected"], abs=1e-9)


def test_a_vertical_segment_takes_the_tangent_before_it():
    up = {"type": "line", "start": {"x": 0, "y": 2, "z": 0}, "end": {"x": 0, "y": 2, "z": 3}}
    north = {"type": "line", "start": {"x": 0, "y": 0, "z": 0}, "end": {"x": 0, "y": 2, "z": 0}}
    assert point_along({"segments": [north, up]}, 3) == pytest.approx((0, 2, 1, 0, 1))
    assert point_along({"segments": [up]}, 1) == pytest.approx((0, 2, 1, 1, 0))


def test_a_rising_line_has_a_unit_plan_tangent():
    rising = {"type": "line", "start": {"x": 0, "y": 0, "z": 0}, "end": {"x": 3, "y": 0, "z": 4}}
    assert point_along({"segments": [rising]}, 2.5) == pytest.approx((1.5, 0, 2, 1, 0))


def _add(bundle, folder, doc):
    (bundle / folder).mkdir(exist_ok=True)
    (bundle / folder / f"{doc['id']}.json").write_text(json.dumps(doc))


def _set_path(bundle, segments):
    file = bundle / "paths" / "path-wall-test.json"
    file.write_text(json.dumps({**json.loads(file.read_text()), "segments": segments}))


def _opening(opening_id, centre, sill):
    return {"id": opening_id, "type": "Opening", "description": opening_id, "path_id": "path-wall-test",
            "host_element_id": "element-wall-test", "path_position": centre - WIDTH / 2, "width_m": WIDTH,
            "height_m": 1.2, "sill_height_m": sill}


def _curved_bundle(bundle):
    _set_path(bundle, [ARC, LINE])
    profile = bundle / "profiles" / "profile-test-wall.json"
    profile.write_text(json.dumps({**json.loads(profile.read_text()), "origin": {"x": 0.05, "y": 0.0}}))
    _add(bundle, "openings", _opening("opening-arc", ARC_LENGTH / 3, 0.0))
    _add(bundle, "openings", _opening("opening-line", ARC_LENGTH + 2, 0.9))
    _add(bundle, "symbols", {"id": "symbol-door", "type": "Symbol", "ifc_type": "IfcDoor", "geometry_definition": "box",
                             "parameters": {"width_m": WIDTH, "depth_m": 0.1, "height_m": 1.2}})
    _add(bundle, "objects", {"id": "object-door", "type": "Object", "description": "Door", "ifc_type": "IfcDoor",
                             "symbol_id": "symbol-door", "host_element_id": "element-wall-test",
                             "path_id": "path-wall-test", "path_position": ARC_LENGTH / 3,
                             "opening_id": "opening-arc"})
    model = json.loads((bundle / "model.json").read_text())
    model.update(openings=["opening-arc", "opening-line"], objects=["object-door"])
    (bundle / "model.json").write_text(json.dumps(model))
    return bundle


def _export(bundle, tmp_path):
    path = tmp_path / "out.ifc"
    export_ifc(bundle, path)
    return ifcopenshell.open(str(path))


def _placed(ifc, ifc_class, oebf_id):
    """(position in metres, x-axis direction) of the product written for an OEBF id."""
    entity = next(e for e in ifc.by_type(ifc_class)
                  if ifc_element.get_pset(e, "OEBF_Element", "OebfId") == oebf_id)
    matrix = ifcopenshell.util.placement.get_local_placement(entity.ObjectPlacement)
    scale = ifcopenshell.util.unit.calculate_unit_scale(ifc)
    return [float(v) * scale for v in matrix[:3, 3]], [float(v) for v in matrix[:3, 0]]


def test_openings_and_a_door_on_a_curved_wall_are_placed_along_the_arc(minimal_oebf_bundle, tmp_path):
    ifc = _export(_curved_bundle(minimal_oebf_bundle), tmp_path)
    # 60 degrees round the arc, and the wall's centre to the left of the tangent there
    tangent = (math.sin(math.pi / 3), math.cos(math.pi / 3), 0.0)
    on_arc = (1.5 - ACROSS * tangent[1], 3 * math.sin(math.pi / 3) + ACROSS * tangent[0], 0.0)
    for ifc_class, oebf_id in (("IfcOpeningElement", "opening-arc"), ("IfcDoor", "object-door")):
        position, x_axis = _placed(ifc, ifc_class, oebf_id)
        assert position == pytest.approx(on_arc, abs=1e-6)
        assert x_axis == pytest.approx(tangent, abs=1e-6)
    position, x_axis = _placed(ifc, "IfcOpeningElement", "opening-line")
    assert position == pytest.approx((6 + ACROSS, -2, 0.9), abs=1e-6)
    assert x_axis == pytest.approx((0, -1, 0), abs=1e-6)


@pytest.mark.parametrize("first_end", [(0, 0, 0), (0, 0, 0.5)], ids=["no-length", "vertical"])
def test_a_first_segment_without_plan_length_does_not_spoil_the_wall(minimal_oebf_bundle, tmp_path, first_end):
    end = dict(zip("xyz", first_end))
    _set_path(minimal_oebf_bundle, [{"type": "line", "start": {"x": 0, "y": 0, "z": 0}, "end": end},
                                    {"type": "line", "start": end, "end": {**end, "y": 5}}])
    ifc = _export(minimal_oebf_bundle, tmp_path)
    position, x_axis = _placed(ifc, "IfcWall", "element-wall-test")
    assert position == pytest.approx(first_end, abs=1e-6)
    assert x_axis == pytest.approx((0, 1, 0), abs=1e-6)
    solid = ifc.by_type("IfcWall")[0].Representation.Representations[0].Items[0]
    assert solid.Depth * ifcopenshell.util.unit.calculate_unit_scale(ifc) == pytest.approx(5.0)


def test_a_wall_with_no_length_in_plan_is_skipped(minimal_oebf_bundle, tmp_path, capsys):
    _set_path(minimal_oebf_bundle, [{"type": "line", "start": {"x": 0, "y": 0, "z": 0}, "end": {"x": 0, "y": 0, "z": 3}}])
    assert not _export(minimal_oebf_bundle, tmp_path).by_type("IfcWall")
    assert "its path has no length in plan" in capsys.readouterr().out
