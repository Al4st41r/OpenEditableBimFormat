"""A slab laid up from a face-aligned slab profile (#221, phase 2 of #195): slab_profile.py mirrors the viewer's
geometry/slabProfile.js, and the exporter writes a solid per band and per region piece, each keeping its material."""
import json
import shutil
import subprocess
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.element as ifc_element
import ifcopenshell.util.placement
import ifcopenshell.geom
import numpy as np
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.slab_profile import (MAX_SLAB_REGION_PIECES, line_intervals, slab_polygon, slab_profile_axis,
                               slab_region_pieces, stacked_slab_layers, uses_stacked_profile)

BROWSER = Path(__file__).with_name("export_with_browser_exporter.mjs")


def rect(w, h, dx=0.0):
    return [{"x": dx, "y": 0.0}, {"x": dx + w, "y": 0.0}, {"x": dx + w, "y": h}, {"x": dx, "y": h}]


def path_of(poly, path_id="path-slab"):
    segs = [{"type": "line", "start": {"x": p["x"], "y": p["y"], "z": 0.0},
             "end": {"x": poly[(i + 1) % len(poly)]["x"], "y": poly[(i + 1) % len(poly)]["y"], "z": 0.0}}
            for i, p in enumerate(poly)]
    return {"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json", "id": path_id, "type": "Path", "description": "Slab outline",
            "closed": True, "segments": segs}


JOIST = {"type": "region", "layer": 3, "name": "Joist", "material_id": "mat-timber", "function": "structure",
         "vertices": [{"x": 0.2, "y": 0.05}, {"x": 0.3, "y": 0.05}, {"x": 0.3, "y": 0.15}, {"x": 0.2, "y": 0.15}]}


def profile(alignment="top-face", regions=(JOIST,)):
    return {"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json", "id": "profile-floor", "type": "Profile", "description": "Floor",
            "profile_type": "slab", "alignment": alignment, "width": 0.6, "origin": {"x": 0.0, "y": 0.0},
            "assembly": [
                {"layer": 1, "name": "Deck", "material_id": "mat-deck", "thickness": 0.05, "function": "finish"},
                {"layer": 2, "name": "Fill", "material_id": "mat-fill", "thickness": 0.1, "function": "structure"},
                *regions,
            ]}


def slab(**extra):
    return {"id": "s", "type": "Slab", "elevation_m": 3.0, "thickness_m": 0.15, "boundary_path_id": "x",
            "material_id": "m", **extra}


# ── slab_profile.py, as slabProfile.test.js ──────────────────────────────────

def test_top_face_bands_run_down_from_the_top():
    layers = stacked_slab_layers(slab(), profile("top-face"))
    assert layers["down"] == -1 and layers["origin_z"] == 3.0
    assert [(b["d0"], round(b["d1"], 9)) for b in layers["bands"]] == [(0.0, 0.05), (0.05, 0.15)]
    assert layers["total"] == pytest.approx(0.15)
    assert len(layers["regions"]) == 1 and layers["regions"][0]["layer"] == 2


def test_bottom_face_bands_run_up_from_the_underside():
    layers = stacked_slab_layers(slab(), profile("bottom-face"))
    assert layers["down"] == 1 and layers["origin_z"] == pytest.approx(2.85)


def test_strips_repeat_at_the_profile_width_along_world_x():
    r = slab_region_pieces(slab(), rect(2, 1), profile())
    assert r["axis"] == {"x": 1.0, "y": 0.0}
    # strips at 0, 0.6, 1.2 (joist centres 0.25, 0.85, 1.45); the line of the strip at 1.8 is at 2.05, outside
    assert [round(p["start"]["x"], 3) for p in r["pieces"]] == [0.0, 0.6, 1.2]
    for p in r["pieces"]:
        assert p["start"]["y"] == pytest.approx(0.0) and p["end"]["y"] == pytest.approx(1.0) and p["start"]["z"] == 3.0
    assert r["pieces"][0]["section"][0] == {"x": 0.2, "y": -0.05}   # height above the top face: below it


def test_x_zero_is_the_least_projection():
    r = slab_region_pieces(slab(), rect(2, 1, dx=10.0), profile())
    assert r["x_min"] == 10.0 and r["pieces"][0]["start"]["x"] == pytest.approx(10.0)


def test_a_turned_axis_runs_the_strips_along_y_and_the_span_along_minus_x():
    r = slab_region_pieces(slab(profile_x_axis={"x": 0, "y": 2}), rect(2, 1), profile())
    assert r["axis"] == {"x": 0.0, "y": 1.0} and r["span"]["x"] == pytest.approx(-1.0)
    assert len(r["pieces"]) == 2
    assert r["pieces"][0]["start"]["y"] == pytest.approx(0.0) and r["pieces"][1]["start"]["y"] == pytest.approx(0.6)
    assert abs(r["pieces"][0]["end"]["x"] - r["pieces"][0]["start"]["x"]) == pytest.approx(2.0)


def test_an_l_shaped_outline_lays_each_line_on_the_arm_it_crosses():
    L = [{"x": 0, "y": 0}, {"x": 3, "y": 0}, {"x": 3, "y": 1}, {"x": 1, "y": 1}, {"x": 1, "y": 3}, {"x": 0, "y": 3}]
    r = slab_region_pieces(slab(), L, profile())
    assert [round(abs(p["end"]["y"] - p["start"]["y"]), 3) for p in r["pieces"]] == [3, 3, 1, 1, 1]


def test_a_concave_outline_crossed_twice_gives_two_pieces():
    U = [{"x": 0, "y": 0}, {"x": 3, "y": 0}, {"x": 3, "y": 3}, {"x": 2, "y": 3}, {"x": 2, "y": 1}, {"x": 1, "y": 1},
         {"x": 1, "y": 3}, {"x": 0, "y": 3}]
    prof = {**profile(), "width": 3, "assembly": [
        {"layer": 1, "material_id": "a", "thickness": 0.15},
        {"type": "region", "layer": 2, "material_id": "b",
         "vertices": [{"x": 1.9, "y": 0.05}, {"x": 2.1, "y": 0.05}, {"x": 2.1, "y": 0.1}, {"x": 1.9, "y": 0.1}]}]}
    r = slab_region_pieces(slab(profile_x_axis={"x": 0, "y": 1}), U, prof)
    spans = sorted(sorted([p["start"]["x"], p["end"]["x"]]) for p in r["pieces"])
    assert np.allclose(spans, [[0, 1], [2, 3]])


def test_a_strip_whose_line_misses_the_outline_gives_nothing():
    assert slab_region_pieces(slab(), rect(0.2, 1), profile())["pieces"] == []


def test_the_pieces_stop_at_the_limit_with_a_warning():
    r = slab_region_pieces(slab(), rect(MAX_SLAB_REGION_PIECES * 0.6 + 60, 1), profile())
    assert len(r["pieces"]) == MAX_SLAB_REGION_PIECES and "region pieces" in r["warnings"][0]


def test_a_line_through_a_vertex_counts_once_per_crossing():
    diamond = [{"x": 1, "y": 0}, {"x": 2, "y": 1}, {"x": 1, "y": 2}, {"x": 0, "y": 1}]
    a = line_intervals(diamond, {"x": 0, "y": 1}, {"x": 1, "y": 0})
    assert len(a) == 1 and a[0] == pytest.approx((0.0, 2.0))
    b = line_intervals(diamond, {"x": 1, "y": 0}, {"x": 0, "y": 1})
    assert len(b) == 1 and b[0][1] - b[0][0] == pytest.approx(2.0)


def test_helpers():
    assert slab_profile_axis({}) == {"x": 1.0, "y": 0.0}
    assert slab_profile_axis({"profile_x_axis": {"x": 0, "y": 0}}) == {"x": 1.0, "y": 0.0}
    assert slab_profile_axis({"profile_x_axis": {"x": 3, "y": 4}}) == pytest.approx({"x": 0.6, "y": 0.8})
    assert len(slab_polygon(path_of(rect(1, 2)))) == 4
    assert not uses_stacked_profile(slab(), profile())
    assert uses_stacked_profile(slab(profile_id="p"), profile())
    assert not uses_stacked_profile(slab(profile_id="p"), profile("centre"))
    assert not uses_stacked_profile(slab(profile_id="p"), None)


# ── the export ───────────────────────────────────────────────────────────────

MATERIALS = [{"id": i, "type": "Material", "name": n, "category": "other", "colour_hex": "#888888", "properties": {},
              "interactions": {}} for i, n in (("mat-deck", "Deck board"), ("mat-fill", "Fill"), ("mat-timber", "Timber"),
                                                ("mat-concrete", "Concrete"))]


def _bundle(tmp_path, prof, slab_extra=None, poly=None):
    b = tmp_path / "slab.oebf"
    for sub in ("paths", "profiles", "slabs", "materials"):
        (b / sub).mkdir(parents=True)
    (b / "manifest.json").write_text(json.dumps({"format": "oebf", "format_version": "0.1.0", "project_name": "Slab",
                                                 "units": "metres", "coordinate_system": "right_hand_z_up",
                                                 "files": {"model": "model.json"}}))
    (b / "model.json").write_text(json.dumps({"hierarchy": {"type": "Project", "id": "root", "children": []},
                                              "elements": [], "slabs": ["slab-floor"]}))
    (b / "paths" / "path-slab.json").write_text(json.dumps(path_of(poly or rect(2, 1))))
    if prof is not None:
        (b / "profiles" / "profile-floor.json").write_text(json.dumps(prof))
    s = {"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json", "id": "slab-floor", "type": "Slab", "description": "Floor",
         "ifc_type": "IfcSlab", "boundary_path_id": "path-slab", "thickness_m": 0.15, "elevation_m": 3.0,
         "material_id": "mat-concrete", **(slab_extra or {})}
    (b / "slabs" / "slab-floor.json").write_text(json.dumps(s))
    (b / "materials" / "library.json").write_text(json.dumps({"materials": MATERIALS}))
    return b


def _export(tmp_path, *args, **kwargs):
    out = tmp_path / "slab.ifc"
    export_ifc(_bundle(tmp_path, *args, **kwargs), out)
    model = ifcopenshell.open(str(out))
    return model, model.by_type("IfcSlab")[0]


def _body(entity):
    return next(r for r in entity.Representation.Representations if r.RepresentationIdentifier == "Body")


def _world_box(entity, item):
    """The world bounding box (min, max) of one body item, through the geometry engine (an item has no placement of
    its own, so the slab's is applied here)."""
    settings = ifcopenshell.geom.settings()
    shape = ifcopenshell.geom.create_shape(settings, item)
    verts = np.array(shape.verts).reshape(-1, 3)
    place = np.array(ifcopenshell.util.placement.get_local_placement(entity.ObjectPlacement))
    world = (place[:3, :3] @ verts.T).T + place[:3, 3]
    return world.min(axis=0), world.max(axis=0)


def test_a_plain_slab_is_one_extrusion_as_before(tmp_path):
    model, s = _export(tmp_path, profile(), slab_extra=None)
    items = _body(s).Items
    assert len(items) == 1 and items[0].Depth == pytest.approx(0.15)
    assert ifc_element.get_material(s).Name == "Concrete"


def test_a_missing_or_centred_profile_exports_the_plain_slab(tmp_path):
    _, s = _export(tmp_path, None, slab_extra={"profile_id": "profile-floor"})
    assert len(_body(s).Items) == 1
    _, s = _export(tmp_path / "b", profile("centre"), slab_extra={"profile_id": "profile-floor"})
    assert len(_body(s).Items) == 1


def test_bands_only_are_a_solid_each_with_a_layer_set_across_the_slab(tmp_path):
    model, s = _export(tmp_path, profile(regions=()), slab_extra={"profile_id": "profile-floor"})
    items = _body(s).Items
    assert [round(i.Depth, 6) for i in items] == [0.05, 0.1]
    # z of each band's upper face, relative to the slab's placement at its top (3.0)
    assert [round(i.Position.Location.Coordinates[2], 6) for i in items] == [0.0, -0.05]
    usage = ifc_element.get_material(s)
    assert usage.is_a("IfcMaterialLayerSetUsage") and usage.LayerSetDirection == "AXIS3"
    assert usage.DirectionSense == "NEGATIVE" and usage.OffsetFromReferenceLine == pytest.approx(0.0)
    assert [(l.Material.Name, round(l.LayerThickness, 6), l.Category) for l in usage.ForLayerSet.MaterialLayers] == [
        ("Deck board", 0.05, "Finish"), ("Fill", 0.1, "LoadBearing")]


def test_a_bottom_face_layer_set_stacks_up_from_the_underside(tmp_path):
    _, s = _export(tmp_path, profile("bottom-face", regions=()), slab_extra={"profile_id": "profile-floor"})
    lo, hi = _world_box(s, _body(s).Items[0])
    assert (round(lo[2], 4), round(hi[2], 4)) == (2.85, 2.9)
    usage = ifc_element.get_material(s)
    assert usage.DirectionSense == "POSITIVE" and usage.OffsetFromReferenceLine == pytest.approx(-0.15)


def test_bands_and_regions_keep_their_materials_and_places(tmp_path):
    model, s = _export(tmp_path, profile(), slab_extra={"profile_id": "profile-floor"})
    items = _body(s).Items
    assert len(items) == 2 + 3   # two bands, a joist in each of three strips
    for item, z in zip(items[:2], ((2.95, 3.0), (2.85, 2.95))):
        lo, hi = _world_box(s, item)
        assert (round(lo[2], 4), round(hi[2], 4)) == z
        assert np.allclose([lo[0], lo[1], hi[0], hi[1]], [0, 0, 2, 1], atol=1e-6)
    # the first joist: x 0.2-0.3 across, the whole 1 m span in y, 0.05-0.15 below the top
    lo, hi = _world_box(s, items[2])
    assert np.allclose(lo, [0.2, 0.0, 2.85], atol=1e-6) and np.allclose(hi, [0.3, 1.0, 2.95], atol=1e-6)
    lo, hi = _world_box(s, items[4])
    assert np.allclose([lo[0], hi[0]], [1.4, 1.5], atol=1e-6)

    cset = ifc_element.get_material(s)
    assert cset.is_a("IfcMaterialConstituentSet")
    by_name = {c.Name: c for c in cset.MaterialConstituents}
    assert {n: c.Material.Name for n, c in by_name.items()} == {"Deck": "Deck board", "Fill": "Fill", "Joist": "Timber"}
    # each constituent's solids are named by a shape aspect of the same name
    aspects = {a.Name: a for a in model.by_type("IfcShapeAspect")}
    assert set(aspects) == set(by_name)
    assert len(aspects["Joist"].ShapeRepresentations[0].Items) == 3
    assert aspects["Deck"].ShapeRepresentations[0].Items == (items[0],)
    assert all(a.PartOfProductDefinitionShape == s.Representation for a in aspects.values())


def test_a_turned_axis_lays_the_joists_along_x(tmp_path):
    _, s = _export(tmp_path, profile(), slab_extra={"profile_id": "profile-floor", "profile_x_axis": {"x": 0, "y": 1}},
                   poly=rect(2, 1))
    items = _body(s).Items
    assert len(items) == 2 + 2   # strips at y 0 and 0.6
    lo, hi = _world_box(s, items[2])
    assert np.allclose(lo, [0.0, 0.2, 2.85], atol=1e-6) and np.allclose(hi, [2.0, 0.3, 2.95], atol=1e-6)


def test_a_round_trip_keeps_the_slab_profile(tmp_path):
    bundle = _bundle(tmp_path, profile(), slab_extra={"profile_id": "profile-floor", "profile_x_axis": {"x": 0, "y": 1}})
    out = tmp_path / "slab.ifc"
    export_ifc(bundle, out)
    back = tmp_path / "back.oebf"
    import_ifc(out, back)
    s = json.loads((back / "slabs" / "slab-floor.json").read_text())
    assert s["profile_id"] == "profile-floor" and s["profile_x_axis"] == {"x": 0, "y": 1}
    prof = json.loads((back / "profiles" / "profile-floor.json").read_text())
    assert prof["alignment"] == "top-face" and [l.get("name") for l in prof["assembly"]] == ["Deck", "Fill", "Joist"]


@pytest.mark.parametrize("alignment,regions,hanging", [
    ("top-face", (), False), ("bottom-face", (), False), ("top-face", (JOIST,), False), ("top-face", (JOIST,), True)])
def test_without_oebf_bundle_the_slab_takes_the_depth_of_all_its_solids(tmp_path, alignment, regions, hanging):
    """#251: an IFC with no OEBF_Bundle (or from another tool laying a slab up the same way) reads the thickness and
    the top from the union of the body's solids, not from the first band."""
    if hanging:   # a joist hanging 0.05 below the bands: the slab is 0.2 deep
        regions = ({**JOIST, "vertices": [{"x": 0.2, "y": 0.05}, {"x": 0.3, "y": 0.05}, {"x": 0.3, "y": 0.2},
                                           {"x": 0.2, "y": 0.2}]},)
    model, s = _export(tmp_path, profile(alignment, regions=regions), slab_extra={"profile_id": "profile-floor"})
    assert len(_body(s).Items) > 1
    for rel in list(model.by_type("IfcRelDefinesByProperties")):
        pset = rel.RelatingPropertyDefinition
        if pset.is_a("IfcPropertySet") and pset.Name == "OEBF_Bundle":
            model.remove(rel)
    stripped = tmp_path / "stripped.ifc"
    model.write(str(stripped))
    back = tmp_path / "back.oebf"
    import_ifc(stripped, back)
    (slab_file,) = (back / "slabs").glob("*.json")
    got = json.loads(slab_file.read_text())
    assert got["thickness_m"] == pytest.approx(0.2 if hanging else 0.15)
    assert got["elevation_m"] == pytest.approx(3.0)
    path = json.loads((back / "paths" / f"{got['boundary_path_id']}.json").read_text())
    corners = {(round(g["start"]["x"], 4), round(g["start"]["y"], 4)) for g in path["segments"]}
    assert corners == {(0.0, 0.0), (2.0, 0.0), (2.0, 1.0), (0.0, 1.0)}


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
@pytest.mark.parametrize("alignment,axis", [("top-face", None), ("bottom-face", {"x": 0, "y": 1}), ("top-face", {"x": 1, "y": 1})])
def test_the_browser_exporter_lays_the_same_solids_with_the_same_materials(tmp_path, alignment, axis):
    extra = {"profile_id": "profile-floor", **({"profile_x_axis": axis} if axis else {})}
    L = [{"x": 0, "y": 0}, {"x": 3, "y": 0}, {"x": 3, "y": 1}, {"x": 1, "y": 1}, {"x": 1, "y": 3}, {"x": 0, "y": 3}]
    bundle = _bundle(tmp_path, profile(alignment), slab_extra=extra, poly=L)
    py, js = tmp_path / "py.ifc", tmp_path / "js.ifc"
    export_ifc(bundle, py)
    run = subprocess.run(["node", str(BROWSER), str(bundle), str(js)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    boxes, materials = [], []
    for out in (py, js):
        model = ifcopenshell.open(str(out))
        s = model.by_type("IfcSlab")[0]
        boxes.append([np.concatenate(_world_box(s, item)) for item in _body(s).Items])
        cset = ifc_element.get_material(s)
        materials.append([(c.Name, c.Material.Name) for c in cset.MaterialConstituents])
    assert len(boxes[0]) == len(boxes[1]) > 2
    assert np.allclose(boxes[0], boxes[1], atol=1e-5)
    assert materials[0] == materials[1]
