"""Roof slabs with one slope per boundary edge (#338): roof_slopes.py against the cases it shares with roofSlopes.js,
the attached wall tops, the IFC export, the query and the validator."""

import json
import math
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.element as ifc_element
import pytest

from oebf import top_attach, wall_top
from oebf.ifc_exporter import export_ifc
from oebf.query import run_query
from oebf.roof_slopes import has_edge_slopes, roof_faces, roof_underside
from oebf.validate import validate_bundle

from test_ifc_walls_180 import _bundle, _p, _verts, _volume
from test_validate import bundle, edit, load, save  # noqa: F401  (bundle is a fixture)

CASES = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "roof-slopes" / "cases.json").read_text())["cases"]
RECT = [(0, 0), (10, 0), (10, 6), (0, 6)]
ELL = [(0, 0), (12, 0), (12, 6), (6, 6), (6, 14), (0, 14)]
GABLE = [45, None, 45, None]
TAN40 = math.tan(math.radians(40))


def ring(pts, path_id="path-roof"):
    return {"id": path_id, "type": "Path", "closed": True, "segments": [
        {"type": "line", "start": _p(*a), "end": _p(*b)} for a, b in zip(pts, pts[1:] + pts[:1])]}


def roof(slopes, **extra):
    return {"id": "roof", "type": "Slab", "description": "Roof", "ifc_type": "IfcRoof", "boundary_path_id": "path-roof",
            "elevation_m": 3.0, "thickness_m": 0.2, "material_id": "mat-block", "edge_slopes_deg": slopes, **extra}


def same(got, want, at=""):
    if isinstance(want, dict):
        assert got.keys() == want.keys(), at
        for k in want:
            same(got[k], want[k], f"{at}/{k}")
    elif isinstance(want, list):
        assert len(got) == len(want), at
        for i, (g, w) in enumerate(zip(got, want)):
            same(g, w, f"{at}/{i}")
    elif isinstance(want, str):
        assert got == want, at
    else:
        assert got == pytest.approx(want, abs=1e-5), at


# ── roof_slopes.py ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_shared_cases(case):
    slab, path = roof(case["edge_slopes_deg"]), ring([tuple(p) for p in case["outline"]])
    want = case["expected"]
    if "error" in want:
        assert roof_faces(slab, path) == roof_underside(slab, path) == {"error": want["error"]}
        return
    same(roof_faces(slab, path), {"faces": want["faces"], "rise": want["rise"]})
    same(roof_underside(slab, path), {"planes": want["underside"]})


def test_other_outlines_that_give_no_roof():
    assert not has_edge_slopes({"thickness_m": 0.2}) and has_edge_slopes(roof(GABLE))
    assert roof_faces(roof(GABLE), None)["error"] == "its boundary has fewer than three edges"
    assert roof_faces(roof([45, 95, 45, None]), ring(RECT))["error"] == "a slope is neither null nor between 0 and 90 degrees"
    assert roof_faces(roof([45] * 4), ring([(0, 0), (4, 4), (4, 0), (0, 5)]))["error"] == "its boundary crosses itself"
    arc = ring(RECT)
    arc["segments"][1]["type"] = "arc"
    assert roof_faces(roof(GABLE), arc)["error"] == "its boundary has a segment that is not a line"


# ── attached wall tops ───────────────────────────────────────────────────────

def _tops(slab, outline):
    files = {"slabs/roof.json": slab, "paths/path-roof.json": ring(outline)}
    elem = top_attach.resolve({"id": "w", "top_attach": "roof"}, files.__getitem__, pytest.fail)
    return wall_top.planes(elem["top"], None, None)


def test_a_wall_attached_to_a_gable_follows_both_slopes():
    planes = _tops(roof(GABLE), RECT)
    assert len(planes) == 2
    for y, z in ((0, 2.8), (1, 3.8), (3, 5.8), (5, 3.8), (6, 2.8), (-0.3, 2.5)):
        assert wall_top.top_z(planes, 0, y) == pytest.approx(z, abs=1e-6)


def test_a_spine_wall_of_an_l_plan_runs_under_the_ridge_and_the_valley():
    planes = _tops(roof([40, None, 40, 40, None, 40]), ELL)
    ridge = 2.8 + 3 * TAN40
    for x in (3, 5, 9, 12):   # along the ridge, on the edge that two faces share
        assert wall_top.top_z(planes, x, 3) == pytest.approx(ridge, abs=1e-5)
    # across the valley from the ridge corner (3, 3) to the re-entrant corner (6, 6)
    assert wall_top.top_z(planes, 5, 5) == pytest.approx(2.8 + TAN40, abs=1e-5)
    assert wall_top.top_z(planes, 5, 4) == pytest.approx(2.8 + 2 * TAN40, abs=1e-5)
    assert wall_top.top_z(planes, 6, 6.5) == pytest.approx(2.8, abs=1e-5)


def test_slopes_that_give_no_roof_warn_and_keep_the_top():
    warned = []
    files = {"slabs/roof.json": roof([45, 45]), "paths/path-roof.json": ring(RECT)}
    elem = {"id": "w", "top_attach": "roof"}
    assert top_attach.resolve(elem, files.__getitem__, warned.append) is elem
    assert "has edge slopes that give no roof: edge_slopes_deg has 2 values for 4 boundary edges" in warned[0]


def test_leg_undersides_of_a_crank_that_is_straight_in_plan():
    legs = top_attach.leg_undersides([(0, 0, 3), (4, 0, 5), (10, 0, 5)], -0.1)
    assert len(legs) == 2
    planes = wall_top.planes(legs, None, None)
    for x, z in ((0, 2.9), (2, 3.9), (4, 4.9), (8, 4.9), (-1, 2.4)):
        assert wall_top.top_z(planes, x, 1.5) == pytest.approx(z, abs=1e-6)


def test_leg_undersides_of_an_l_bend_that_rises():
    legs = top_attach.leg_undersides([(0, 0, 3), (5, 0, 4), (5, 5, 5)], 0)
    planes = wall_top.planes(legs, None, None)
    for (x, y), z in (((2.5, 0), 3.5), ((5, 0), 4), ((5, 2.5), 4.5), ((2.5, -1), 3.5), ((6, 2.5), 4.5)):
        assert wall_top.top_z(planes, x, y) == pytest.approx(z, abs=1e-6)


def test_leg_undersides_gives_none_for_a_vertical_part_or_a_turn_back():
    assert top_attach.leg_undersides([(0, 0, 0), (0, 0, 3), (5, 0, 4)], 0) is None
    assert top_attach.leg_undersides([(0, 0, 0), (5, 0, 3), (0, 0, 4)], 0) is None
    assert top_attach.leg_undersides([], 0) is None


def test_max_above_finds_a_ridge_between_and_beside_the_samples():
    # a ridge at y = 3.013 across the wall, then one along it 0.15 m to the side of its path
    out = [(0, 0), (10, 0), (10, 6.026), (0, 6.026)]
    planes = _tops(roof([60, None, 60, None]), out)
    ridge = 2.8 + 3.013 * math.tan(math.radians(60))
    assert wall_top.max_above(planes, [(0, 0, 0), (0, 6.026, 0)], 0.3) == pytest.approx(ridge, abs=1e-6)
    assert wall_top.max_above(planes, [(0, 2.863, 0), (10, 2.863, 0)], 0.3) == pytest.approx(ridge, abs=1e-6)


# ── IFC export ───────────────────────────────────────────────────────────────

def _roof_bundle(tmp_path, slab, outline, wall=((0, 0), (0, 6)), profile=None, opening=None):
    """The one-wall bundle (0.3 m thick, 0.1 m of it left of its path) with a roof slab that the wall is attached to."""
    b = _bundle(tmp_path, [{"type": "line", "start": _p(*wall[0]), "end": _p(*wall[1])}], caps={"top_attach": "roof"})
    model = {"elements": ["wall-a"], "slabs": ["roof"]}
    (b / "slabs").mkdir()
    save(b / "slabs" / "roof.json", slab)
    save(b / "paths" / "path-roof.json", ring(outline))
    if profile:
        save(b / "profiles" / f"{profile['id']}.json", profile)
    if opening:
        (b / "openings").mkdir()
        save(b / "paths" / "path-hole.json", ring(opening, "path-hole"))
        save(b / "openings" / "hole.json", {"id": "hole", "type": "Opening", "description": "Rooflight",
                                            "host_element_id": "roof", "boundary_path_id": "path-hole"})
        model["openings"] = ["hole"]
    save(b / "model.json", model)
    return b


def _export(b, tmp_path):
    out = tmp_path / "out.ifc"
    export_ifc(b, out)
    model = ifcopenshell.open(str(out))   # kept by the caller: an entity does not outlive its file
    return model, model.by_type("IfcRoof")[0], model.by_type("IfcWall")[0]


def _height_at(entity, x, y):
    """The top of an entity's mesh over a plan point: the highest triangle there."""
    v, f = _verts(entity)
    best = -math.inf
    for a, b, c in v[f]:
        den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(den) < 1e-12:
            continue
        s = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / den
        t = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / den
        if min(s, t, 1 - s - t) >= -1e-9:
            best = max(best, s * a[2] + t * b[2] + (1 - s - t) * c[2])
    return best


@pytest.mark.parametrize("slopes, outline, area, rise, faces", [
    (GABLE, RECT, 60, 3, 2),
    ([45] * 4, RECT, 60, 3, 4),
    ([40, None, 40, 40, None, 40], ELL, 120, 3 * TAN40, 4),
], ids=["gable", "hipped", "l-gabled"])
def test_a_roof_is_exported_as_a_solid_per_face(tmp_path, slopes, outline, area, rise, faces):
    model, slab, _ = _export(_roof_bundle(tmp_path, roof(slopes), outline), tmp_path)
    (rep,) = slab.Representation.Representations
    assert rep.RepresentationType == "SweptSolid" and len(rep.Items) == faces
    assert all(i.is_a("IfcExtrudedAreaSolid") and i.Depth == pytest.approx(0.2) for i in rep.Items)
    v, _ = _verts(slab)
    assert _volume(slab) == pytest.approx(area * 0.2, rel=1e-5)
    assert (v[:, 2].min(), v[:, 2].max()) == pytest.approx((2.8, 3 + rise), abs=1e-5)
    assert _height_at(slab, 5, 1) == pytest.approx(3 + math.tan(math.radians(slopes[0])), abs=1e-5)
    assert ifc_element.get_material(slab).Name == "Block"


def test_a_gable_wall_is_clipped_to_the_roof(tmp_path):
    # path (0, 0) to (0, 6): the ridge at y = 3, underside 2.8 m at the eaves
    model, _, wall = _export(_roof_bundle(tmp_path, roof(GABLE), RECT), tmp_path)
    for y, z in ((0.5, 3.3), (2.0, 4.8), (3.0, 5.8), (4.5, 4.3)):
        assert _height_at(wall, 0.05, y) == pytest.approx(z, abs=1e-5)
    assert _volume(wall) == pytest.approx(0.3 * (6 * 2.8 + 9), rel=1e-5)


def test_a_spine_wall_is_clipped_under_the_ridge_and_the_valley_of_an_l(tmp_path):
    # along x at y = 3, from the west eaves to the east gable; two faces meet on its path
    b = _roof_bundle(tmp_path, roof([40, None, 40, 40, None, 40]), ELL, wall=((0, 3), (12, 3)))
    model, _, wall = _export(b, tmp_path)
    for x, z in ((1, 2.8 + TAN40), (2.5, 2.8 + 2.5 * TAN40), (6, 2.8 + 3 * TAN40), (11.5, 2.8 + 3 * TAN40)):
        assert _height_at(wall, x, 3) == pytest.approx(z, abs=1e-5)
    assert _height_at(wall, 8, 3.05) == pytest.approx(2.8 + 2.95 * TAN40, abs=1e-5)
    assert _height_at(wall, 8, 2.95) == pytest.approx(2.8 + 2.95 * TAN40, abs=1e-5)


def test_a_wall_across_a_valley_is_clipped_to_both_faces(tmp_path):
    # along x at y = 5, from the west eaves to the east gable: it crosses the west wing's ridge, then the valley at x = 5
    b = _roof_bundle(tmp_path, roof([40, None, 40, 40, None, 40]), ELL, wall=((0, 5), (12, 5)))
    model, _, wall = _export(b, tmp_path)
    for x, r in ((1, 1), (3, 3), (4, 2), (5, 1), (6, 1), (11, 1)):
        assert _height_at(wall, x, 5) == pytest.approx(2.8 + r * TAN40, abs=1e-5)


def test_an_opening_through_a_sloped_roof_removes_its_whole_depth(tmp_path):
    hole = [(4, 2), (5, 2), (5, 4), (4, 4)]   # across the ridge
    model, slab, _ = _export(_roof_bundle(tmp_path, roof(GABLE), RECT, opening=hole), tmp_path)
    assert _volume(slab) == pytest.approx((60 - 2) * 0.2, rel=1e-5)


def test_slopes_that_give_no_roof_are_exported_flat(tmp_path, capsys):
    model, slab, _ = _export(_roof_bundle(tmp_path, roof([45, 45]), RECT), tmp_path)
    assert "edge slopes give no roof (edge_slopes_deg has 2 values for 4 boundary edges)" in capsys.readouterr().out
    v, _ = _verts(slab)
    assert (v[:, 2].min(), v[:, 2].max()) == pytest.approx((2.8, 3.0))


def _stacked(alignment):
    rafter = {"type": "region", "name": "Rafter", "material_id": "mat-brick", "vertices": [
        {"x": 0, "y": 0.05}, {"x": 0.1, "y": 0.05}, {"x": 0.1, "y": 0.2}]}
    return {"id": "profile-roof", "type": "Profile", "description": "Roof build-up", "profile_type": "slab",
            "alignment": alignment, "width": 0.6, "assembly": [
                {"name": "Tiles", "material_id": "mat-brick", "thickness": 0.05},
                {"name": "PIR", "material_id": "mat-pir", "thickness": 0.15}, rafter]}


@pytest.mark.parametrize("alignment, depths", [("top-face", [0, -0.05]), ("bottom-face", [-0.15, 0])])
def test_a_stacked_profile_is_sloped_band_by_band_without_its_regions(tmp_path, capsys, alignment, depths):
    b = _roof_bundle(tmp_path, roof(GABLE, profile_id="profile-roof"), RECT, profile=_stacked(alignment))
    model, slab, _ = _export(b, tmp_path)
    assert "cannot be laid on a slope" in capsys.readouterr().out
    items = slab.Representation.Representations[0].Items
    assert [round(i.Depth, 6) for i in items] == [0.05, 0.05, 0.15, 0.15]
    assert [round(i.Position.Location.Coordinates[2], 6) for i in items] == [d for d in depths for _ in range(2)]
    assert _volume(slab) == pytest.approx(60 * 0.2, rel=1e-5)
    usage = ifc_element.get_material(slab)
    assert usage.is_a("IfcMaterialLayerSetUsage") and usage.LayerSetDirection == "AXIS3"
    assert [l.Material.Name for l in usage.ForLayerSet.MaterialLayers] == ["Brick", "PIR"]


# ── query and validator ──────────────────────────────────────────────────────

def test_query_measures_a_roof_slab(tmp_path):
    hole = [(4, 1), (5, 1), (5, 2), (4, 2)]
    b = _roof_bundle(tmp_path, roof(GABLE, profile_id="profile-roof"), RECT, profile=_stacked("top-face"), opening=hole)
    save(b / "manifest.json", {**load(b / "manifest.json"), "files": {"model": "model.json"}})
    got = run_query(b, "SELECT volume_m3, min_z, max_z FROM slabs")
    assert got["rows"][0] == pytest.approx((59 * 0.2, 2.8, 6.0))
    assert any("cannot be laid on a slope; not counted" in n for n in got["notes"])
    assert run_query(b, "SELECT z, min_z, max_z FROM openings")["rows"][0] == pytest.approx((3.8, 3.8, 5.0))
    (height,) = run_query(b, "SELECT height_m FROM elements")["rows"][0]
    assert height == pytest.approx(2.8 + 1.5, abs=1e-3)


def test_the_validator_reports_slopes_that_give_no_roof(bundle):
    slab = bundle / "slabs" / "slab-gf.json"
    n = len(load(bundle / "paths" / f"{load(slab)['boundary_path_id']}.json")["segments"])
    found = lambda: [(p.path, p.pointer, p.message) for p in validate_bundle(bundle) if p.code == "edge-slopes-invalid"]
    edit(slab, lambda s: s.update(edge_slopes_deg=[30] * n))
    assert found() == []
    edit(slab, lambda s: s.update(edge_slopes_deg=[None] * n))
    assert found() == [("slabs/slab-gf.json", "/edge_slopes_deg", "edge slopes give no roof: no edge has a slope")]
    edit(slab, lambda s: s.update(boundary_path_id="path-ghost"))
    assert found() == []
