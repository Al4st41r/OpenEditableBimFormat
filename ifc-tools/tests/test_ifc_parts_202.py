"""IFC export leftovers from #198 (#202): an angled end on a piece that also has a mitre, and parts per piece.

Each bundle goes through both exporters (the Python one and the viewer's, viewer/src/ifc/ifcExporter.js) and is
measured through IfcOpenShell's geometry engine."""

import json
import math
import shutil
import subprocess
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.element
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc

from test_ifc_import_export_169 import _without_record
from test_ifc_walls_180 import _bundle, _p, _volume
from test_ifc_walls_190 import ARC, _closed, _square

SCRIPT = Path(__file__).with_name("export_with_browser_exporter.mjs")
needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _export(tmp_path, segments, name, parts=False, closed=False, **kw):
    """(python model, browser model) of one bundle."""
    folder = tmp_path / name
    folder.mkdir()
    bundle = _bundle(folder, segments, **kw)
    if closed:
        _closed(bundle)
    py, js = folder / "py.ifc", folder / "js.ifc"
    export_ifc(bundle, py, parts_per_piece=parts)
    run = subprocess.run(["node", str(SCRIPT), str(bundle), str(js), *(["--parts-per-piece"] if parts else [])],
                         capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    return ifcopenshell.open(str(py)), ifcopenshell.open(str(js))


def _wall_volume(model):
    """The wall's volume: its own body, or the sum of its parts' bodies."""
    wall = model.by_type("IfcWall")[0]
    parts = ifcopenshell.util.element.get_decomposition(wall)
    return sum(_volume(p) for p in parts) if parts else _volume(wall)


def _short_l(turn, z=(0.0, 0.0, 0.0)):
    """An L whose first leg (0.3 m) is shorter than an angled cut across a 0.3 m wall reaches."""
    return [{"type": "line", "start": _p(0, 0, z[0]), "end": _p(0.3, 0, z[1])},
            {"type": "line", "start": _p(0.3, 0, z[1]), "end": _p(0.3, 3 * turn, z[2])}]


# ── an angled end on a piece with a mitre at its other end ───────────────────

@needs_node
@pytest.mark.parametrize("turn,angle", [(1, -35.0), (1, -60.0), (-1, 35.0), (-1, 60.0), (1, 35.0), (-1, -35.0)])
def test_an_angled_start_on_a_short_leg_cuts_only_that_leg(tmp_path, turn, angle):
    caps = {"cap_start": "angled", "cap_start_angle_deg": angle}
    level = _export(tmp_path, _short_l(turn), "level", caps=caps)
    # the same wall rising 1 mm is exported leg by leg, each cut on its own: the reference
    rising = _export(tmp_path, _short_l(turn, (0.0, 0.0001, 0.001)), "rising", caps=caps)
    expected = _volume(rising[0].by_type("IfcWall")[0])
    assert expected > 2.3   # most of the 3 m leg, 0.3 m x 2.5 m, is there
    for model in (*level, rising[1]):
        assert _volume(model.by_type("IfcWall")[0]) == pytest.approx(expected, rel=1e-5)


@needs_node
def test_the_bounded_cut_is_a_polygonal_bounded_half_space_on_a_wall_of_several_pieces(tmp_path):
    caps = {"cap_start": "angled", "cap_start_angle_deg": -35.0, "cap_end": "angled", "cap_end_angle_deg": 20.0}
    for model in _export(tmp_path, _short_l(1), "l", caps=caps):
        assert len(model.by_type("IfcPolygonalBoundedHalfSpace")) == 2
    # one straight piece: the cut cannot reach another, so it stays a plain half-space
    for model in _export(tmp_path, [{"type": "line", "start": _p(0, 0), "end": _p(4, 0)}], "one", caps=caps):
        assert not model.by_type("IfcPolygonalBoundedHalfSpace")


@needs_node
def test_an_angled_end_on_a_curve_after_a_line_is_cut_only_on_the_curve(tmp_path):
    segs = [{"type": "line", "start": _p(3, -2), "end": _p(3, 0)}, ARC]
    caps = {"cap_end": "angled", "cap_end_angle_deg": 30.0}
    whole = _export(tmp_path, segs, "whole", caps=caps, origin_x=0.15)
    parts = _export(tmp_path, segs, "parts", parts=True, caps=caps, origin_x=0.15)
    expected = _wall_volume(parts[0])
    for model in (*whole, parts[1]):
        assert _wall_volume(model) == pytest.approx(expected, rel=1e-5)


# ── parts per piece ──────────────────────────────────────────────────────────

L = [{"type": "line", "start": _p(0, 0), "end": _p(4, 0)}, {"type": "line", "start": _p(4, 0), "end": _p(4, 3)}]
SLOPING_L = [{"type": "line", "start": _p(0, 0, 0.0), "end": _p(4, 0, 0.5)},
             {"type": "line", "start": _p(4, 0, 0.5), "end": _p(4, 3, 1.0)}]
# a tight curve after a line, rising: 5 degree chords 0.02 m long on a 0.3 m wall, the line's tangent and the first
# chord's not the same, so the run-ons are far longer than the chords
TIGHT = [{"type": "line", "start": _p(0, -2, 0.0), "end": _p(0.25, 0, 0.4)},
         {"type": "arc", "start": _p(0.25, 0, 0.4), "mid": _p(0.25 * math.cos(math.pi / 4), 0.25 * math.sin(math.pi / 4), 0.5),
          "end": _p(0, 0.25, 0.6)}]
ANGLED = {"cap_start": "angled", "cap_start_angle_deg": 20.0, "cap_end": "angled", "cap_end_angle_deg": -30.0}


@needs_node
@pytest.mark.parametrize("segments,caps,count", [
    (L, None, 2), (L, ANGLED, 2), (SLOPING_L, ANGLED, 2), ([{"type": "line", "start": _p(3, -2), "end": _p(3, 0)}, ARC], None, 2),
    (TIGHT, None, 1 + 18), (TIGHT, ANGLED, 1 + 18)])
def test_parts_per_piece_keep_the_volume_of_the_whole_wall(tmp_path, segments, caps, count):
    whole = _export(tmp_path, segments, "whole", caps=caps, origin_x=0.15)
    parts = _export(tmp_path, segments, "parts", parts=True, caps=caps, origin_x=0.15)
    expected = _wall_volume(whole[0])
    for model in (*whole, *parts):
        assert _wall_volume(model) == pytest.approx(expected, rel=1e-5)
    for model in parts:
        wall = model.by_type("IfcWall")[0]
        pieces = ifcopenshell.util.element.get_decomposition(wall)
        assert len(pieces) == count and all(p.is_a("IfcBuildingElementPart") for p in pieces)
        # the wall keeps its Axis and layer set usage; the parts hold the bodies and the layer set
        assert [r.RepresentationIdentifier for r in wall.Representation.Representations] == ["Axis"]
        assert ifcopenshell.util.element.get_material(wall).is_a("IfcMaterialLayerSetUsage")
        assert all(ifcopenshell.util.element.get_material(p).is_a("IfcMaterialLayerSet") for p in pieces)
        # parts are in the wall's frame and not contained in the storey themselves
        assert all(p.ObjectPlacement.PlacementRelTo == wall.ObjectPlacement for p in pieces)
        assert not any(p.ContainedInStructure for p in pieces)


@needs_node
def test_a_closed_loop_as_parts_keeps_its_volume(tmp_path):
    parts = _export(tmp_path, _square(), "loop", parts=True, closed=True)
    for model in parts:
        assert len(ifcopenshell.util.element.get_decomposition(model.by_type("IfcWall")[0])) == 4
        assert _wall_volume(model) == pytest.approx((4.4 ** 2 - 3.8 ** 2) * 2.5, rel=1e-5)


@needs_node
def test_one_straight_piece_is_not_split(tmp_path):
    for model in _export(tmp_path, [{"type": "line", "start": _p(0, 0), "end": _p(4, 0)}], "one", parts=True):
        assert not model.by_type("IfcBuildingElementPart")


def test_a_wall_written_as_parts_comes_back_as_one_wall_on_its_path(tmp_path):
    bundle = _bundle(tmp_path, SLOPING_L)
    out = tmp_path / "parts.ifc"
    export_ifc(bundle, out, parts_per_piece=True)
    _without_record(out)   # so the wall is rebuilt from the IFC itself
    back = tmp_path / "back.oebf"
    import_ifc(out, back)
    elements = list((back / "elements").glob("*.json"))
    assert len(elements) == 1
    path = json.loads((back / "paths" / f"{json.loads(elements[0].read_text())['path_id']}.json").read_text())
    ends = [(round(s["start"]["x"], 3), round(s["start"]["y"], 3)) for s in path["segments"]]
    assert ends == [(0.0, 0.0), (4.0, 0.0)]


# ── reading parts back (#245) ────────────────────────────────────────────────

def _read_back(tmp_path, segments, name, parts, browser, caps):
    """The element and path an import makes of the wall, exported by the Python or the browser exporter."""
    folder = tmp_path / name
    folder.mkdir()
    bundle = _bundle(folder, segments, caps=caps)
    out = folder / "out.ifc"
    if browser:
        run = subprocess.run(["node", str(SCRIPT), str(bundle), str(out), *(["--parts-per-piece"] if parts else [])],
                             capture_output=True, text=True)
        assert run.returncode == 0, run.stderr
    else:
        export_ifc(bundle, out, parts_per_piece=parts)
        _without_record(out)   # the browser exporter writes no OEBF record
    back = folder / "back.oebf"
    import_ifc(out, back)
    (element,) = [json.loads(f.read_text()) for f in (back / "elements").glob("*.json")]
    path = json.loads((back / "paths" / f"{element['path_id']}.json").read_text())
    profile = json.loads((back / "profiles" / f"{element['profile_id']}.json").read_text())
    return element, path, profile


GABLE = [{"type": "plane", "height_at_start_m": 2.0, "height_at_end_m": 6.0},
         {"type": "plane", "height_at_start_m": 6.0, "height_at_end_m": 2.0}]
MONO = {"type": "plane", "height_at_start_m": 2.4, "height_at_end_m": 5.4}


@needs_node
@pytest.mark.parametrize("browser", [False, True])
@pytest.mark.parametrize("segments", [L, SLOPING_L], ids=["level", "sloping"])
@pytest.mark.parametrize("caps", [ANGLED, {"top": MONO}, {"top": GABLE, **ANGLED}], ids=["angled", "mono", "gable"])
def test_a_wall_written_as_parts_keeps_its_height_angled_ends_and_top(tmp_path, browser, segments, caps):
    whole = _read_back(tmp_path, segments, "whole", False, browser, caps)
    parts = _read_back(tmp_path, segments, "parts", True, browser, caps)
    # the profile height: the wall's 2.5 m, or as high as a top reaches
    assert parts[2]["height_limit_m"] == pytest.approx(whole[2]["height_limit_m"])
    if "top" not in caps:
        assert parts[2]["height_limit_m"] == pytest.approx(2.5)
    for key in ("cap_start", "cap_start_angle_deg", "cap_end", "cap_end_angle_deg"):
        assert parts[0].get(key) == whole[0].get(key) == ({**ANGLED, "cap_start": "angled", "cap_end": "angled"}.get(key)
                                                          if "cap_start" in caps else {"cap_start": "flat", "cap_end": "flat"}.get(key))
    assert parts[0].get("top") == whole[0].get("top")
    if "top" in caps:
        assert len([parts[0]["top"]] if isinstance(parts[0]["top"], dict) else parts[0]["top"]) == len(
            [caps["top"]] if isinstance(caps["top"], dict) else caps["top"])
    assert parts[1]["segments"] == whole[1]["segments"]
