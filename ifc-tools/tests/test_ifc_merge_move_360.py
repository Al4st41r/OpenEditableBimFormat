"""A later IFC file whose map conversion differs is moved into the first file's frame before it is merged (#360).

Rules in docs/plans/2026-12-29-ifc-merge-map-conversion.md; the expected values of fixtures/geo/merge-move.json are
shared with the browser importer. The end-to-end checks work out world positions with `local_to_map` alone, not with
the code under test. The buildingSMART fixtures are CC BY 4.0."""

import json
import math
import shutil
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.root
import pytest
from click.testing import CliRunner

from oebf.bundle_move import Move, move_bundle, move_doc, relation
from oebf.cli import cli
from oebf.georeference import local_to_map, write_georeference
from oebf.grid_axis import intersect_axes
from oebf.ifc_importer import import_ifc
from oebf.ifc_shapes import section_frame
from oebf.spaces import point_in_polygon

from test_ifc_import_gaps import _box_wall, _extrusion, _place, _product, _rect
from test_ifc_import_shapes import _file, _pt
from test_ifc_merge_327 import _storey

SHARED = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "geo" / "merge-move.json").read_text())
BSDL = Path(__file__).parent / "fixtures" / "buildingsmart"


def _json(path):
    return json.loads(Path(path).read_text())


def _assert_same(got, want, where="doc"):
    """The same keys, lengths and values; numbers to 1e-5."""
    if isinstance(want, dict):
        assert isinstance(got, dict) and set(got) == set(want), f"{where}: {got} != {want}"
        for k in want:
            _assert_same(got[k], want[k], f"{where}.{k}")
    elif isinstance(want, list):
        assert isinstance(got, list) and len(got) == len(want), f"{where}: {got} != {want}"
        for i, (g, w) in enumerate(zip(got, want)):
            _assert_same(g, w, f"{where}[{i}]")
    elif isinstance(want, (int, float)) and not isinstance(want, bool):
        assert got == pytest.approx(want, abs=1e-5), where
    else:
        assert got == want, where


@pytest.mark.parametrize("case", SHARED["relations"], ids=lambda c: c["name"])
def test_shared_relations(case):
    found = relation(case["bundle"], case["file"])
    assert found.moved is case["moved"]
    if case["moved"]:
        _assert_same(found.move, case["move"])
        assert found.reason is None
    else:
        assert found.move is None and found.exact is None
        if case["reason_contains"] is None:
            assert found.reason is None
        else:
            assert case["reason_contains"] in found.reason


@pytest.mark.parametrize("case", SHARED["docs"], ids=lambda c: c["name"])
def test_shared_docs(case):
    original = json.loads(json.dumps(case["in"]))
    got = move_doc(case["folder"], case["in"], case["move"], boundary=case.get("boundary", False))
    _assert_same(got, case["out"])
    assert case["in"] == original   # a copy is moved
    assert "-0.0" not in json.dumps(got)


def test_no_precision_is_lost_far_from_the_map_origin():
    def georef(e, n):
        return {"map_conversion": {"eastings": e, "northings": n, "orthogonal_height": 0, "x_axis_abscissa": 1,
                                   "x_axis_ordinate": 0, "scale": 1}}

    found = relation(georef(9000000.0, 9000000.0), georef(9000000.001, 9000000.002))
    assert (found.move["dx_m"], found.move["dy_m"]) == pytest.approx((0.001, 0.002), abs=1e-6)
    assert relation(georef(1, 2), georef(1, 2)).reason is None


# ── a bundle made by hand: columns, grids and junctions ──────────────────────

def _bundle(folder, files, model=None):
    for (sub, name), doc in files.items():
        (folder / sub).mkdir(parents=True, exist_ok=True)
        (folder / sub / f"{name}.json").write_text(json.dumps(doc))
    (folder / "model.json").write_text(json.dumps(model or {}))
    return folder


def _line_path(pid, a, b):
    p = lambda v: dict(zip("xyz", v))
    return {"id": pid, "type": "Path", "segments": [{"type": "line", "start": p(a), "end": p(b)}]}


def _section(pid):
    ring = [(0, 0), (0.2, 0), (0.2, 0.1), (0, 0.1)]
    return {"id": pid, "type": "Profile", "svg_file": f"profiles/{pid}.svg", "width": 0.2, "height": 0.1,
            "origin": {"x": 0.0, "y": 0.0},
            "assembly": [{"layer": 1, "type": "region", "vertices": [{"x": x, "y": y} for x, y in ring]}]}


def _extent(profile):
    return (profile["width"], profile["height"])


QUARTER = {"dx_m": 0, "dy_m": 0, "dz_m": 0, "turn_deg": 90, "scale": 1}


def test_columns_turn_their_sections_and_others_keep_the_shared_one(tmp_path):
    runs = {"up": ((0, 0, 0), (0, 0, 3)), "down": ((1, 0, 3), (1, 0, 0)), "beam": ((0, 0, 3), (4, 0, 3))}
    files = {("elements", n): {"id": n, "type": "Element", "path_id": f"path-{n}", "profile_id": "sec"} for n in runs}
    files |= {("paths", f"path-{n}"): _line_path(f"path-{n}", *run) for n, run in runs.items()}
    files[("profiles", "sec")] = _section("sec")
    files[("profiles", "sec-turned")] = _section("sec-turned")   # the id is taken
    bundle = _bundle(tmp_path / "b", files)
    assert move_bundle(bundle, QUARTER) == []
    used = {n: _json(bundle / "elements" / f"{n}.json")["profile_id"] for n in runs}
    assert used["beam"] == "sec" and _json(bundle / "profiles" / "sec.json") == _section("sec")
    assert {used["up"], used["down"]} == {"sec-turned-2", "sec-turned-3"}
    for name, sign in (("up", 1), ("down", -1)):
        profile = _json(bundle / "profiles" / f"{used[name]}.json")
        assert profile["id"] == used[name] and _extent(profile) == (0.1, 0.2)
        assert (bundle / profile["svg_file"]).read_text().startswith("<svg")
        # (0.2, 0.1) turned by +90 is (-0.1, 0.2), by -90 (0.1, -0.2)
        v = profile["assembly"][0]["vertices"][2]
        assert (v["x"], v["y"]) == pytest.approx((-0.1 * sign, 0.2 * sign))


def test_a_section_only_columns_use_is_turned_in_place_and_bands_give_a_warning(tmp_path):
    files = {("elements", "c"): {"id": "c", "path_id": "p", "profile_id": "sec"},
             ("elements", "d"): {"id": "d", "path_id": "p", "profile_id": "bands"},
             ("paths", "p"): _line_path("p", (0, 0, 0), (0, 0, 3)),
             ("profiles", "sec"): _section("sec"),
             ("profiles", "bands"): {"id": "bands", "width": 0.2, "assembly": [{"layer": 1, "thickness": 0.2}]}}
    bundle = _bundle(tmp_path / "b", files)
    (warning,) = move_bundle(bundle, QUARTER)
    assert "d" in warning and "bands" in warning and "not turned" in warning
    assert _extent(_json(bundle / "profiles" / "sec.json")) == (0.1, 0.2)
    assert _json(bundle / "elements" / "c.json")["profile_id"] == "sec"
    assert sorted(f.name for f in (bundle / "profiles").glob("*.json")) == ["bands.json", "sec.json"]
    # no turn, no change to any profile and no warning
    shifted = _bundle(tmp_path / "c", files)
    assert move_bundle(shifted, {**QUARTER, "turn_deg": 0, "dx_m": 1}) == []
    assert _json(shifted / "profiles" / "sec.json") == _section("sec")


@pytest.mark.parametrize("turn", [30, 90, 200])
def test_junction_locations_stay_on_a_turned_grid(tmp_path, turn):
    # negative offsets: the point lies behind the origin of each axis that becomes a radial one
    grid = {"id": "g", "axes": [{"id": "A", "direction": "y", "offset_m": -2}, {"id": "1", "direction": "x", "offset_m": -3},
                                {"id": "B", "direction": "y", "offset_m": 4}, {"id": "2", "direction": "x", "offset_m": 5}]}
    junctions = {("junctions", f"j-{a}-{n}"): {"id": f"j-{a}-{n}", "elements": ["a", "b"],
                                               "location": {"grid_id": "g", "axes": [a, n], "level_id": "l"}}
                 for a in "AB" for n in "12"}
    bundle = _bundle(tmp_path / "b", {("grids", "g"): grid, **junctions})
    move = {**QUARTER, "turn_deg": turn, "dx_m": 10, "dy_m": -7, "scale": 1.005}
    assert move_bundle(bundle, move) == []
    moved = {a["id"]: a for a in _json(bundle / "grids" / "g.json")["axes"]}
    before = {a["id"]: a for a in grid["axes"]}
    for (_, name), junction in junctions.items():
        assert _json(bundle / "junctions" / f"{name}.json") == junction
        a, n = junction["location"]["axes"]
        want = Move.from_report(move).plan(*intersect_axes(before[a], before[n]))
        assert intersect_axes(moved[a], moved[n]) == pytest.approx(want, abs=1e-5)


# ── end to end ───────────────────────────────────────────────────────────────

def _import_cli(*args):
    result = CliRunner().invoke(cli, ["ifc-import", *map(str, args)])
    assert result.exit_code == 0, result.output
    return result


def _docs(bundle, folder):
    return {f.stem: _json(f) for f in sorted((bundle / folder).glob("*.json"))}


def _path_points(bundle, path_id):
    return [(p["x"], p["y"], p["z"]) for seg in _json(bundle / "paths" / f"{path_id}.json")["segments"]
            for p in [seg.get(k) for k in ("start", "mid", "end")] if p]


def _section_corners(bundle, element):
    """World (local frame) corners of the regions of an element on a straight path, at both its ends."""
    a, b = _path_points(bundle, element["path_id"])[:2]
    across, up = section_frame([q - p for p, q in zip(a, b)])
    profile = _json(bundle / "profiles" / f"{element['profile_id']}.json")
    return [tuple(end[i] + v["x"] * across[i] + v["y"] * up[i] for i in range(3))
            for end in (a, b) for layer in profile["assembly"] for v in layer.get("vertices", ())]


def _object_points(bundle, obj):
    """World (local frame) vertices of a free-standing object's symbol."""
    symbol = _json(bundle / "symbols" / f"{obj['symbol_id']}.json")
    if "mesh" in symbol:
        verts = symbol["mesh"]["vertices"]
    else:
        w, d, h = (symbol["parameters"][k] for k in ("width_m", "depth_m", "height_m"))
        verts = [(sx * w / 2, sy * d / 2, z) for sx in (-1, 1) for sy in (-1, 1) for z in (0, h)]
    r, at = math.radians(obj["rotation_deg"]), obj["position"]
    return [(at["x"] + x * math.cos(r) - y * math.sin(r), at["y"] + x * math.sin(r) + y * math.cos(r), at["z"] + z)
            for x, y, z in verts]


def _assert_same_points(got, want, tol=1e-3):
    assert len(got) == len(want) and got
    for a, b in ((got, want), (want, got)):
        for p in a:
            assert min(math.dist(p, q) for q in b) <= tol, (p, b)


def test_buildingsmart_structure_with_another_map_conversion(tmp_path):
    arch = BSDL / "ifc4-Building-Architecture.ifc"
    model = ifcopenshell.open(str(BSDL / "ifc4-Building-Structural.ifc"))
    (conv,) = model.by_type("IfcMapConversion")
    conv.Eastings += 31.25
    conv.Northings -= 12.5
    conv.OrthogonalHeight += 0.75
    conv.XAxisAbscissa, conv.XAxisOrdinate = math.cos(math.radians(105)), math.sin(math.radians(105))
    structural = tmp_path / "ifc4-Building-Structural.ifc"
    model.write(str(structural))
    first, alone, out = tmp_path / "first.oebf", tmp_path / "alone.oebf", tmp_path / "out.oebf"
    import_ifc(arch, first)
    import_ifc(structural, alone)
    result = _import_cli(arch, structural, "-o", out)
    assert "was moved into the bundle's" in result.output and "turn 45.0 degrees" in result.output
    georef_a, georef_s = (_json(b / "model.json")["georeference"] for b in (first, alone))
    assert _json(out / "model.json")["georeference"] == georef_a

    # nothing of the first file is changed (a group may gain children)
    for folder in ("elements", "objects", "slabs", "spaces", "paths", "profiles", "symbols"):
        for name, doc in _docs(first, folder).items():
            assert _json(out / folder / f"{name}.json") == doc, (folder, name)

    checked = 0
    for folder in ("elements", "objects"):
        originals = {d["provenance"]["global_id"]: d for d in _docs(alone, folder).values()}
        for doc in _docs(out, folder).values():
            if doc["provenance"]["file"] != structural.name:
                continue
            was = originals[doc["provenance"]["global_id"]]
            if folder == "objects":
                now, then = _object_points(out, doc), _object_points(alone, was)
            else:
                now, then = _path_points(out, doc["path_id"]), _path_points(alone, was["path_id"])
                corners = _section_corners(out, doc), _section_corners(alone, was)
                now, then = now + corners[0], then + corners[1]
            _assert_same_points([local_to_map(georef_a, *p) for p in now], [local_to_map(georef_s, *p) for p in then])
            checked += 1
    assert checked >= 10
    validate = CliRunner().invoke(cli, ["validate", str(out), "--json"])
    assert json.loads(validate.stdout)["errors"] == 0, validate.output


# ── the key property: one building drawn in two local frames ─────────────────

def _georef(eastings, northings, height, degrees, crs="EPSG:32760", scale=1):
    return {"projected_crs": {"name": crs, "map_unit": "METRE"},
            "map_conversion": {"eastings": eastings, "northings": northings, "orthogonal_height": height,
                               "x_axis_abscissa": math.cos(math.radians(degrees)),
                               "x_axis_ordinate": math.sin(math.radians(degrees)), "scale": scale}}


GEO_A = _georef(729000.0, 9064000.0, 1.3, 30)
GEO_B = _georef(729032.0, 9064005.0, 2.8, 100)


def _building(path, georef, turn=0.0, at=(0.0, 0.0, 0.0)):
    """The building, with its geometry in frame A and every product and storey placed by `turn` (degrees about Z) and
    `at`, so the file holds it in the local frame that `georef` belongs to."""
    ifc, context, _, ground = _file()
    r = math.radians(turn)

    def placement(z=0.0):
        return ifc.create_entity("IfcLocalPlacement", RelativePlacement=_place(
            ifc, (at[0], at[1], at[2] + z), axis=(0, 0, 1), ref=(math.cos(r), math.sin(r), 0)))

    ground.ObjectPlacement = placement()
    upper = _storey(ifc, "L1", 3.0)
    upper.ObjectPlacement = placement(3.0)
    wall = _box_wall(ifc, ground, context, length=5.0, name="wall")
    def polygon(points):
        return ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA", OuterCurve=ifc.create_entity(
            "IfcPolyline", Points=[_pt(ifc, *p) for p in (*points, points[0])]))

    # an L-shaped outline: a rectangle profile would be read as an element, not a slab
    ell = ((0, 0), (6, 0), (6, 2), (4, 2), (4, 4), (0, 4))
    slab = _product(ifc, ground, context, "IfcSlab", [_extrusion(ifc, polygon(ell), 0.2, _place(ifc, (0, 0, -0.2)))], "floor")
    top = _product(ifc, upper, context, "IfcSlab", [_extrusion(ifc, polygon(ell), 0.2, _place(ifc, (0, 0, 2.8)))],
                   "upper floor")
    turned = lambda d: (math.cos(math.radians(d)), math.sin(math.radians(d)), 0)
    i_section = ifc.create_entity("IfcIShapeProfileDef", ProfileType="AREA", OverallWidth=0.2, OverallDepth=0.3,
                                  WebThickness=0.01, FlangeThickness=0.015)
    i_column = _product(ifc, ground, context, "IfcColumn", [_extrusion(
        ifc, i_section, 3.0, _place(ifc, (1, 2, 0), axis=(0, 0, 1), ref=turned(25)))], "I column")
    r_column = _product(ifc, ground, context, "IfcColumn", [_extrusion(
        ifc, _rect(ifc, 0.4, 0.2), 3.0, _place(ifc, (4, 2, 0), axis=(0, 0, 1), ref=turned(15)))], "R column")
    chair = _product(ifc, ground, context, "IfcFurniture", [_extrusion(
        ifc, _rect(ifc, 0.8, 0.5), 0.9, _place(ifc, (2, 3, 0)))], "chair")
    hole = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement", name="hole")
    body = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                             RepresentationType="SweptSolid",
                             Items=[_extrusion(ifc, _rect(ifc, 1.0, 0.4, (2, 0)), 1.2, _place(ifc, (0, 0, 0.9)))])
    hole.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[body])
    ifc.create_entity("IfcRelVoidsElement", GlobalId=ifcopenshell.guid.new(), RelatingBuildingElement=wall,
                      RelatedOpeningElement=hole)
    room = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSpace", name="room")
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=ground, products=[room])
    outline = polygon(((0.5, 0.5), (3.5, 0.5), (3.5, 3.5), (0.5, 3.5)))
    room.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
        RepresentationType="SweptSolid", Items=[_extrusion(ifc, outline, 2.7)])])
    for product in (wall, slab, top, i_column, r_column, chair, hole, room):
        product.ObjectPlacement = placement()
    write_georeference(ifc, georef, context, ifc.by_type("IfcSite")[0])
    ifc.write(str(path))
    return path


def _file_b(path, georef=GEO_B):
    """The building in the local frame of `georef`: p_B = R_B^T (map(p_A) - E_B)."""
    c = georef["map_conversion"]
    a, o = c["x_axis_abscissa"], c["x_axis_ordinate"]
    e, n, h = local_to_map(GEO_A, 0, 0, 0)
    de, dn = e - c["eastings"], n - c["northings"]
    return _building(path, georef, 30 - math.degrees(math.atan2(o, a)),
                     (a * de + o * dn, -o * de + a * dn, h - c["orthogonal_height"]))


@pytest.fixture
def two_frames(tmp_path):
    return _building(tmp_path / "a.ifc", GEO_A), _file_b(tmp_path / "b.ifc")


def _by_name(bundle, out_file):
    """{(folder, description or name): doc} of the entities `out_file` gave."""
    return {(folder, d.get("name") if folder == "spaces" else d["description"]): d
            for folder in ("elements", "slabs", "objects", "openings", "spaces")
            for d in _docs(bundle, folder).values() if d["provenance"]["file"] == out_file}


def _outline(bundle, slab):
    return [(*p[:2], slab["elevation_m"]) for p in _path_points(bundle, slab["boundary_path_id"])]


def _opening_centre(bundle, opening):
    a, b = _path_points(bundle, opening["path_id"])[:2]
    t = (opening["path_position"] + opening["width_m"] / 2) / math.dist(a, b)
    x, y, z = (p + t * (q - p) for p, q in zip(a, b))
    return (x, y, z + opening["sill_height_m"] + opening["height_m"] / 2)


def test_one_building_drawn_in_two_frames_coincides_after_the_merge(two_frames, tmp_path):
    a, b = two_frames
    out = tmp_path / "out.oebf"
    result = _import_cli(a, b, "-o", out, "--json")
    (entry,) = json.loads(result.stdout)["merge"]["georeference_differs"]
    assert set(entry) == {"file", "georeference", "moved", "reason", "move"}
    assert entry["file"] == "b.ifc" and entry["moved"] is True and entry["reason"] is None
    assert entry["move"]["turn_deg"] == 70 and entry["move"]["dz_m"] == 1.5 and entry["move"]["scale"] == 1
    assert _json(out / "model.json")["georeference"]["map_conversion"]["eastings"] == 729000.0

    first, second = _by_name(out, "a.ifc"), _by_name(out, "b.ifc")
    assert set(first) == set(second) and len(first) == 8
    wall_a, wall_b = first["elements", "wall"], second["elements", "wall"]
    _assert_same_points(_path_points(out, wall_b["path_id"]), _path_points(out, wall_a["path_id"]))
    assert _path_points(out, wall_b["path_id"])[0] == pytest.approx((0, 0, 0), abs=1e-3)   # and where it was drawn
    for name in ("floor", "upper floor"):
        _assert_same_points(_outline(out, second["slabs", name]), _outline(out, first["slabs", name]))
    for name in ("I column", "R column"):
        col_a, col_b = first["elements", name], second["elements", name]
        _assert_same_points(_path_points(out, col_b["path_id"]), _path_points(out, col_a["path_id"]))
        if name == "I column":
            _assert_same_points(_section_corners(out, col_b), _section_corners(out, col_a))
    _assert_same_points(_object_points(out, second["objects", "chair"]), _object_points(out, first["objects", "chair"]))
    seed_a, seed_b = (d["spaces", "room"]["seed"] for d in (first, second))
    assert point_in_polygon((seed_b["x"], seed_b["y"]), [(0.5, 0.5), (3.5, 0.5), (3.5, 3.5), (0.5, 3.5)])
    assert (seed_b["x"], seed_b["y"]) == pytest.approx((seed_a["x"], seed_a["y"]), abs=1e-3)
    (hole_a,), (hole_b,) = ([d for (f, _), d in docs.items() if f == "openings"] for docs in (first, second))
    assert _opening_centre(out, hole_b) == pytest.approx(_opening_centre(out, hole_a), abs=1e-3)

    model = _json(out / "model.json")
    assert len(model["storeys"]) == 2
    for key in (("elements", "wall"), ("slabs", "upper floor")):
        assert first[key]["parent_group_id"] == second[key]["parent_group_id"]
    assert first["spaces", "room"]["storey_id"] == second["spaces", "room"]["storey_id"]
    validate = CliRunner().invoke(cli, ["validate", str(out), "--json"])
    assert json.loads(validate.stdout)["errors"] == 0, validate.output


def _snapshot(folder):
    return {p.relative_to(folder): p.read_bytes() for p in sorted(folder.rglob("*")) if p.is_file()}


def test_into_moves_the_file_and_leaves_the_source_bundle_alone(two_frames, tmp_path):
    a, b = two_frames
    out, src = tmp_path / "out.oebf", tmp_path / "src.oebf"
    import_ifc(a, out)
    import_ifc(b, src)
    result = _import_cli(b, "--into", out)
    assert "b.ifc has a different georeference; it was moved into the bundle's" in result.output
    assert "scale" not in result.output.split("b.ifc has a different georeference")[1]
    from oebf.ifc_merge import merge_bundle
    again = tmp_path / "again.oebf"
    import_ifc(a, again)
    before = _snapshot(src)
    assert merge_bundle(src, again)["georeference_differs"][0]["moved"] is True
    assert _snapshot(src) == before


def test_another_crs_is_not_moved_and_says_why(two_frames, tmp_path):
    a, _ = two_frames
    other = _file_b(tmp_path / "c.ifc", _georef(400000.0, 100000.0, 2.8, 100, crs="EPSG:27700"))
    out = tmp_path / "out.oebf"
    text = _import_cli(a, other, "-o", out).output
    assert "Warning: c.ifc has a different georeference and was not moved: their coordinate reference systems differ" in text
    second = _import_cli(other, "--into", out, "--json")
    (entry,) = json.loads(second.stdout)["merge"]["georeference_differs"]
    assert entry["moved"] is False and entry["move"] is None and "EPSG:27700" in entry["reason"]
    assert _json(out / "model.json")["georeference"]["projected_crs"]["name"] == "EPSG:32760"


def test_the_same_georeference_changes_nothing(two_frames, tmp_path):
    a, _ = two_frames
    same = _building(tmp_path / "same.ifc", GEO_A)
    out = tmp_path / "out.oebf"
    result = _import_cli(a, same, "-o", out, "--json")
    assert json.loads(result.stdout)["merge"]["georeference_differs"] == []
    paths = {tuple(_path_points(out, d["path_id"])) for d in _docs(out, "elements").values()
             if d["description"] == "wall"}
    assert len(paths) == 1


def test_a_bundle_with_no_georeference_takes_the_files_only_when_nothing_is_placed(two_frames, tmp_path):
    a, _ = two_frames
    from oebf.ifc_merge import merge_bundle
    src, out, empty = tmp_path / "src.oebf", tmp_path / "out.oebf", tmp_path / "empty.oebf"
    import_ifc(a, src)
    import_ifc(a, out)
    model = _json(out / "model.json")
    georef = model.pop("georeference")
    (out / "model.json").write_text(json.dumps(model))
    (entry,) = merge_bundle(src, out)["georeference_differs"]
    assert entry["moved"] is False and entry["reason"] == "the bundle has no georeference"
    assert "georeference" not in _json(out / "model.json")
    shutil.copytree(out, empty)
    for folder in ("elements", "slabs", "objects", "openings", "spaces"):
        shutil.rmtree(empty / folder, ignore_errors=True)
    assert merge_bundle(src, empty)["georeference_differs"] == []
    assert _json(empty / "model.json")["georeference"] == georef


def test_a_projection_scale_moves_positions_and_keeps_sizes(two_frames, tmp_path):
    a, _ = two_frames
    scaled = _building(tmp_path / "s.ifc", _georef(729000.0, 9064000.0, 1.3, 30, scale=0.9996))
    out = tmp_path / "out.oebf"
    text = _import_cli(a, scaled, "-o", out).output
    assert "scale 0.9996 (positions scaled, sizes kept)" in text
    first, second = _by_name(out, "a.ifc"), _by_name(out, "s.ifc")
    wall_a, wall_b = first["elements", "wall"], second["elements", "wall"]
    assert _path_points(out, wall_b["path_id"])[1][0] == pytest.approx(5.0 * 0.9996, abs=1e-6)
    width = lambda w: _json(out / "profiles" / f"{w['profile_id']}.json")["width"]
    assert width(wall_b) == width(wall_a) == 0.3
    (hole_a,), (hole_b,) = ([d for (f, _), d in docs.items() if f == "openings"] for docs in (first, second))
    assert hole_b["width_m"] == hole_a["width_m"]
    assert hole_b["path_position"] == pytest.approx(hole_a["path_position"] * 0.9996, abs=1e-6)


def test_move_round_trips_through_its_report_form():
    move = relation(GEO_A, GEO_B).exact
    back = Move.from_report(move.report())
    assert back.plan(10, 20) == pytest.approx(move.plan(10, 20), abs=1e-4) and back.z(2) == move.z(2)
