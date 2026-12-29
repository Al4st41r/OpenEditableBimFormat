"""Spaces from a seed point (#302): the boundary derivation, checked against the cases shared with the JavaScript
implementation (fixtures/spaces/space-boundary-cases.json, as viewer/src/spaces/spaceBoundary.test.js)."""
import json
import math
import pathlib

import pytest

from oebf.spaces import (
    _signed_area,
    derive_bundle_spaces,
    derive_space_boundary,
    path_polyline,
    planar_faces,
    point_in_polygon,
)

REPO = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = json.loads((REPO / "fixtures" / "spaces" / "space-boundary-cases.json").read_text())
EXAMPLE = REPO / "example" / "terraced-house.oebf"


def _close(actual, expected, rel_tol):
    assert actual is not None
    assert abs(actual - expected) <= max(rel_tol * abs(expected), 1e-9), (actual, expected)


def _xy(poly):
    return [(p["x"], p["y"]) for p in poly]


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=[c["name"] for c in FIXTURE["cases"]])
def test_shared_fixture_case(case):
    r = derive_space_boundary(case["walls"], case["seed"], tol=FIXTURE["tolerance_m"])
    assert r["status"] == case["expect"]["status"]
    if case["expect"]["status"] != "ok":
        return
    rel_tol = case.get("rel_tol", 1e-6)
    _close(r["net_area_m2"], case["expect"]["net_area_m2"], rel_tol)
    _close(r["net_perimeter_m"], case["expect"]["net_perimeter_m"], rel_tol)
    if case["expect"]["gross_area_m2"] is None:
        assert r["gross_area_m2"] is None
    else:
        _close(r["gross_area_m2"], case["expect"]["gross_area_m2"], rel_tol)
    # the boundary runs anticlockwise round the seed and matches the stated area
    boundary = _xy(r["boundary"])
    assert _signed_area(boundary) == pytest.approx(r["net_area_m2"], abs=1e-9)
    assert point_in_polygon((case["seed"]["x"], case["seed"]["y"]), boundary)


def test_box_boundary_is_four_inner_corners():
    box = FIXTURE["cases"][0]
    r = derive_space_boundary(box["walls"], box["seed"])
    assert len(r["boundary"]) == 4
    xs = sorted(p["x"] for p in r["boundary"])
    assert xs[0] == pytest.approx(0.145, abs=1e-9)
    assert xs[3] == pytest.approx(5.255, abs=1e-9)
    assert len(r["gross_boundary"]) == 4


def test_walls_in_any_order_and_direction_give_the_same_net_area():
    box = FIXTURE["cases"][0]
    reversed_walls = [
        {**w, "left_m": w["right_m"], "right_m": w["left_m"],
         "segments": [{**s, "start": s["end"], "end": s["start"]} for s in reversed(w["segments"])]}
        for w in reversed(box["walls"])
    ]
    assert derive_space_boundary(reversed_walls, box["seed"])["net_area_m2"] == pytest.approx(41.9531, abs=1e-6)


def test_arcs_are_split_at_most_five_degrees_per_chord():
    pts = path_polyline([{"type": "arc", "start": {"x": 1, "y": 0}, "mid": {"x": 0, "y": 1}, "end": {"x": -1, "y": 0}}])
    assert len(pts) == 37


def test_planar_faces_divided_square():
    faces = planar_faces([((0, 0), (2, 0)), ((2, 0), (2, 1)), ((2, 1), (0, 1)), ((0, 1), (0, 0)), ((1, -0.5), (1, 1.5))])
    assert sorted(round(a, 9) for a, _ in faces) == [1, 1]


def test_terraced_house_living_room():
    spaces = derive_bundle_spaces(EXAMPLE)
    s = spaces["space-living-gf"]
    assert s["status"] == "ok"
    assert s["storey_id"] == "storey-gf"
    assert s["net_area_m2"] == pytest.approx(41.9531, rel=1e-6)
    assert s["gross_area_m2"] == pytest.approx(45.9, rel=1e-6)
    assert s["net_perimeter_m"] == pytest.approx(26.64, rel=1e-6)
    assert math.isfinite(s["height_m"]) and s["height_m"] > 0


# ── oebf validate ────────────────────────────────────────────────────────────

import shutil

from oebf.validate import validate_bundle

SPACE = "spaces/space-living-gf.json"


@pytest.fixture
def bundle(tmp_path):
    dst = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, dst)
    return dst


def _edit_space(bundle, fn):
    p = bundle / SPACE
    d = json.loads(p.read_text())
    fn(d)
    p.write_text(json.dumps(d, indent=2))


def _problems(bundle, path=SPACE):
    return [(p.code, p.severity, p.pointer) for p in validate_bundle(bundle) if p.path == path]


def test_validate_example_space_is_clean(bundle):
    assert _problems(bundle) == []


def test_validate_space_schema_checked(bundle):
    _edit_space(bundle, lambda s: s.update(area_m2=41.9))     # derived values are never stored
    assert ("schema", "error", "") in _problems(bundle)


def test_validate_space_storey_missing(bundle):
    _edit_space(bundle, lambda s: s.update(storey_id="storey-ghost"))
    assert _problems(bundle) == [("storey-missing", "error", "/storey_id")]


def test_validate_space_storey_group_accepted(bundle):
    (bundle / "groups").mkdir(exist_ok=True)
    (bundle / "groups" / "group-storey-ff.json").write_text(json.dumps({
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json", "id": "group-storey-ff", "type": "Group", "name": "First Floor",
        "ifc_type": "IfcBuildingStorey", "z_m": 2.7, "children": []}))
    _edit_space(bundle, lambda s: s.update(storey_id="group-storey-ff"))
    # the storey exists but has no walls, so the space is open
    assert _problems(bundle) == [("space-not-enclosed", "warning", "/seed")]


def test_validate_space_not_enclosed(bundle):
    _edit_space(bundle, lambda s: s.update(seed={"x": 20.0, "y": 4.25}))
    assert _problems(bundle) == [("space-not-enclosed", "warning", "/seed")]


def test_validate_space_seed_in_wall(bundle):
    _edit_space(bundle, lambda s: s.update(seed={"x": 0.05, "y": 4.25}))
    assert _problems(bundle) == [("space-seed-in-wall", "warning", "/seed")]


def test_validate_space_listing(bundle):
    m = json.loads((bundle / "model.json").read_text())
    m["spaces"] = []
    (bundle / "model.json").write_text(json.dumps(m))
    assert ("unlisted-file", "error", "") in _problems(bundle)


# ── seed inside a footprint (IFC import) ─────────────────────────────────────

from oebf.spaces import seed_inside


def test_seed_inside_a_rectangle_is_its_centroid():
    assert seed_inside([(0, 0), (4, 0), (4, 2), (0, 2)]) == pytest.approx((2, 1))


def test_seed_inside_a_u_shape_is_on_its_widest_chord():
    # a U open to the north: its centroid falls in the notch, outside the footprint
    u = [(0, 0), (6, 0), (6, 4), (5, 4), (5, 1), (1, 1), (1, 4), (0, 4)]
    x, y = seed_inside(u)
    assert point_in_polygon((x, y), u)
    assert 0 < y < 1 and x == pytest.approx(3)     # the bottom bar is the widest chord


def test_seed_inside_a_ring_with_no_area_is_none():
    assert seed_inside([(0, 0), (1, 0), (2, 0)]) is None


# ── IFC export ───────────────────────────────────────────────────────────────

import ifcopenshell
import ifcopenshell.util.element as E
import ifcopenshell.util.placement
import ifcopenshell.util.unit

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc

from test_ifc_walls_180 import _volume


def _export(bundle, tmp_path):
    out = tmp_path / "out.ifc"
    export_ifc(bundle, out)
    return ifcopenshell.open(str(out))


def test_export_writes_one_space_aggregated_by_its_storey(bundle, tmp_path):
    _edit_space(bundle, lambda s: s["properties"].update(occupancy="Living"))
    f = _export(bundle, tmp_path)
    (space,) = f.by_type("IfcSpace")
    assert (space.Name, space.LongName) == ("Living Room", "G01")
    assert E.get_aggregate(space).is_a("IfcBuildingStorey") and E.get_aggregate(space).Name == "Ground Floor"
    assert E.get_container(space) is None or E.get_container(space) == E.get_aggregate(space)
    assert not [r for r in f.by_type("IfcRelContainedInSpatialStructure") if space in r.RelatedElements]
    q = E.get_psets(space)["Qto_SpaceBaseQuantities"]
    assert q["NetFloorArea"] == pytest.approx(41.9531, rel=1e-6)
    assert q["GrossFloorArea"] == pytest.approx(45.9, rel=1e-6)
    assert q["NetPerimeter"] == pytest.approx(26.64, rel=1e-6)
    qto = next(r.RelatingPropertyDefinition for r in space.IsDefinedBy
               if r.RelatingPropertyDefinition.Name == "Qto_SpaceBaseQuantities")
    kinds = {q.Name: q.is_a() for q in qto.Quantities}
    assert kinds == {"NetFloorArea": "IfcQuantityArea", "GrossFloorArea": "IfcQuantityArea", "NetPerimeter": "IfcQuantityLength"}
    psets = E.get_psets(space)
    assert psets["OEBF_Element"]["OebfId"] == "space-living-gf"
    assert psets["OEBF_Properties"]["occupancy"] == "Living"
    assert "number" not in psets["OEBF_Properties"]       # the number is the LongName
    # the net boundary extruded through the storey (one storey: 2.7 m)
    assert _volume(space) == pytest.approx(41.9531 * 2.7, rel=1e-6)


def test_export_space_global_id_follows_provenance(bundle, tmp_path):
    gid = "OEBFspaceGlobalId00001"
    _edit_space(bundle, lambda s: s.update(provenance={"format": "ifc", "file": "in.ifc", "global_id": gid}))
    f = _export(bundle, tmp_path)
    assert f.by_type("IfcSpace")[0].GlobalId == gid
    ids = [p.GlobalId for p in f.by_type("IfcRoot")]
    assert len(ids) == len(set(ids))


def test_export_space_that_is_not_enclosed_has_no_body(bundle, tmp_path, capsys):
    _edit_space(bundle, lambda s: s.update(seed={"x": 20.0, "y": 4.25}))
    f = _export(bundle, tmp_path)
    (space,) = f.by_type("IfcSpace")
    assert space.Representation is None
    assert "Qto_SpaceBaseQuantities" not in E.get_psets(space)
    assert E.get_aggregate(space).is_a("IfcBuildingStorey")
    assert "Warning: space space-living-gf is exported with no body or quantities" in capsys.readouterr().out


def test_export_space_with_a_boundary_has_no_seed_marker(bundle, tmp_path):
    (space,) = _export(bundle, tmp_path).by_type("IfcSpace")
    assert "SeedAtPlacement" not in E.get_psets(space)["OEBF_Element"]
    assert tuple(space.ObjectPlacement.RelativePlacement.Location.Coordinates)[:2] == (0.0, 0.0)


def test_export_space_with_a_seed_that_is_not_a_number_is_not_marked(bundle, tmp_path):
    _edit_space(bundle, lambda s: s.update(seed={"x": "east", "y": 4.25}))
    (space,) = _export(bundle, tmp_path).by_type("IfcSpace")
    assert space.Representation is None
    assert "SeedAtPlacement" not in E.get_psets(space)["OEBF_Element"]


# seeds no boundary is derived from: outside the walls, and on the centreline of one
_BODYLESS_SEEDS = {"not-enclosed": {"x": 20.0, "y": 4.25}, "seed-in-wall": {"x": 0.0, "y": 4.25}}


@pytest.mark.parametrize("status", sorted(_BODYLESS_SEEDS))
def test_round_trip_keeps_a_space_with_no_boundary(bundle, tmp_path, status):
    seed = _BODYLESS_SEEDS[status]
    _edit_space(bundle, lambda s: (s.update(seed=seed), s["properties"].update(occupancy="Living")))
    assert derive_bundle_spaces(bundle)["space-living-gf"]["status"] == status
    first = json.loads((bundle / SPACE).read_text())
    f = _export(bundle, tmp_path)
    (space,) = f.by_type("IfcSpace")
    assert space.Representation is None
    assert E.get_psets(space)["OEBF_Element"]["SeedAtPlacement"] is True
    pset = next(r.RelatingPropertyDefinition for r in space.IsDefinedBy
                if r.RelatingPropertyDefinition.Name == "OEBF_Element")
    marker = next(p for p in pset.HasProperties if p.Name == "SeedAtPlacement")
    assert marker.NominalValue.is_a("IfcBoolean")
    out = tmp_path / "rt.oebf"
    import_ifc(tmp_path / "out.ifc", out)
    assert json.loads((out / "model.json").read_text())["spaces"] == ["space-living-gf"]
    again = json.loads((out / SPACE).read_text())
    for key in ("id", "name", "storey_id", "seed"):
        assert again[key] == first[key]
    assert again["properties"] == first["properties"]
    assert [p for p in validate_bundle(out) if p.severity == "error"] == []


def test_import_skips_a_bodyless_space_without_the_marker(bundle, tmp_path):
    _edit_space(bundle, lambda s: s.update(seed=_BODYLESS_SEEDS["not-enclosed"]))
    f = _export(bundle, tmp_path)
    (space,) = f.by_type("IfcSpace")
    pset = f.by_id(E.get_psets(space)["OEBF_Element"]["id"])
    pset.HasProperties = [p for p in pset.HasProperties if p.Name != "SeedAtPlacement"]
    f.write(str(tmp_path / "old.ifc"))
    out = tmp_path / "old.oebf"
    report = import_ifc(tmp_path / "old.ifc", out).to_dict()
    assert not json.loads((out / "model.json").read_text()).get("spaces")
    entry = next(p for p in report["products"] if p["ifc_class"] == "IfcSpace")
    assert entry["outcome"] == "skipped"


def test_import_reads_the_placement_seed_in_metres_from_a_millimetre_file(bundle, tmp_path):
    _edit_space(bundle, lambda s: s.update(seed=_BODYLESS_SEEDS["not-enclosed"]))
    mm = ifcopenshell.util.unit.convert_file_length_units(_export(bundle, tmp_path), "MILLIMETER")
    (space,) = mm.by_type("IfcSpace")
    assert ifcopenshell.util.placement.get_local_placement(space.ObjectPlacement)[0][3] == pytest.approx(20000.0)
    mm.write(str(tmp_path / "mm.ifc"))
    out = tmp_path / "mm.oebf"
    import_ifc(tmp_path / "mm.ifc", out)
    assert json.loads((out / SPACE).read_text())["seed"] == _BODYLESS_SEEDS["not-enclosed"]


def test_export_without_spaces_writes_none(bundle, tmp_path):
    m = json.loads((bundle / "model.json").read_text())
    m.pop("spaces")
    (bundle / "model.json").write_text(json.dumps(m))
    shutil.rmtree(bundle / "spaces")
    assert _export(bundle, tmp_path).by_type("IfcSpace") == []


# ── IFC import ───────────────────────────────────────────────────────────────

def test_round_trip_keeps_name_number_storey_and_room(bundle, tmp_path):
    ifc_path = tmp_path / "rt.ifc"
    export_ifc(bundle, ifc_path)
    out = tmp_path / "rt.oebf"
    report = import_ifc(ifc_path, out).to_dict()
    model = json.loads((out / "model.json").read_text())
    assert model["spaces"] == ["space-living-gf"]
    space = json.loads((out / "spaces" / "space-living-gf.json").read_text())
    assert space["name"] == "Living Room"
    assert space["properties"] == {"number": "G01"}
    assert space["storey_id"] == "storey-gf"
    assert space["provenance"]["ifc_class"] == "IfcSpace"
    derived = derive_bundle_spaces(out)["space-living-gf"]
    assert derived["status"] == "ok" and derived["net_area_m2"] == pytest.approx(41.9531, rel=1e-6)
    entry = next(p for p in report["products"] if p["ifc_class"] == "IfcSpace")
    assert (entry["outcome"], entry["as"], entry["id"]) == ("imported", "space", "space-living-gf")
    assert [p for p in validate_bundle(out) if p.severity == "error"] == []


def test_import_space_from_another_tool(tmp_path):
    """IFC convention (Name the number, LongName the room name); an L-shaped footprint whose centroid is outside it;
    the storey that aggregates the space."""
    import ifcopenshell.api.aggregate
    import ifcopenshell.api.root

    from test_ifc_import_shapes import _file, _pt

    ifc, context, _, storey = _file()
    space = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSpace", name="G02")
    space.LongName = "Kitchen"
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=storey, products=[space])
    ring = [(0, 0), (6, 0), (6, 1), (1, 1), (1, 6), (0, 6)]
    pts = [_pt(ifc, x, y) for x, y in ring]
    profile = ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA",
                                OuterCurve=ifc.create_entity("IfcPolyline", Points=pts + pts[:1]))
    solid = ifc.create_entity("IfcExtrudedAreaSolid", SweptArea=profile,
                              Position=ifc.create_entity("IfcAxis2Placement3D", Location=_pt(ifc, 0, 0, 0)),
                              ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0]), Depth=2.5)
    space.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body", RepresentationType="SweptSolid",
        Items=[solid])])
    path = tmp_path / "in.ifc"
    ifc.write(str(path))
    out = tmp_path / "out.oebf"
    import_ifc(path, out)
    model = json.loads((out / "model.json").read_text())
    (sid,) = model["spaces"]
    doc = json.loads((out / "spaces" / f"{sid}.json").read_text())
    assert doc["name"] == "Kitchen" and doc["properties"] == {"number": "G02"}
    assert doc["storey_id"] in model["storeys"]
    assert doc["provenance"]["global_id"] == space.GlobalId
    assert point_in_polygon((doc["seed"]["x"], doc["seed"]["y"]), ring)
    assert [p for p in validate_bundle(out) if p.severity == "error"] == []
