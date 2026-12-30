"""The two IFC importers approximate an irregular body alike (#377): the same items read, openings not subtracted,
and ties (a square plan, say) settled the same way, so path, direction, width and height agree to 1 mm."""
import math
import shutil

import ifcopenshell.api.aggregate
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import pytest

from test_ifc_import_shapes import _file, _pt
from test_import_parity_339 import SCRIPT, _both, _brep, _docs

pytestmark = pytest.mark.skipif(shutil.which("node") is None or not SCRIPT.exists(), reason="node is not installed")

# where each case stands: at the origin, and turned far from it, where floating point noise would settle a tie
PLACES = {"at the origin": (0.0, 0.0, 0.0), "placed and turned": (-77.3, 93.1, 20.0)}


def _direction(ifc, *xyz):
    return ifc.create_entity("IfcDirection", DirectionRatios=[float(v) for v in xyz])


def _placement(ifc, x=0.0, y=0.0, turn=0.0):
    r = math.radians(turn)
    return ifc.create_entity("IfcLocalPlacement", RelativePlacement=ifc.create_entity(
        "IfcAxis2Placement3D", Location=_pt(ifc, x, y, 0), Axis=_direction(ifc, 0, 0, 1),
        RefDirection=_direction(ifc, math.cos(r), math.sin(r), 0)))


def _shape(ifc, context, items):
    return ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body", RepresentationType="Brep",
        Items=items)])


def _product(ifc, context, storey, items, place, cls="IfcWall"):
    product = ifcopenshell.api.root.create_entity(ifc, ifc_class=cls, name="W")
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[product])
    product.ObjectPlacement = _placement(ifc, *place)
    if items:
        product.Representation = _shape(ifc, context, items)
    return product


def _rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def _prism(ifc, ring, z0=0.0, z1=2.5):
    return _brep(ifc, ring, z0, lambda x, y: z1)


def _faces(ifc, ring, z0=0.0, z1=2.5):
    return _prism(ifc, ring, z0, z1).Outer.CfsFaces


def _shell_model(ifc, ring, z0=0.0, z1=2.5):
    return ifc.create_entity("IfcShellBasedSurfaceModel", SbsmBoundary=[
        ifc.create_entity("IfcClosedShell", CfsFaces=_faces(ifc, ring, z0, z1))])


def _face_model(ifc, ring, z0=0.0, z1=2.5):
    return ifc.create_entity("IfcFaceBasedSurfaceModel", FbsmFaces=[
        ifc.create_entity("IfcConnectedFaceSet", CfsFaces=_faces(ifc, ring, z0, z1))])


def _extrusion(ifc, ring, depth=2.5, z0=0.0):
    points = [_pt(ifc, *p) for p in ring]
    return ifc.create_entity(
        "IfcExtrudedAreaSolid",
        SweptArea=ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA",
                                    OuterCurve=ifc.create_entity("IfcPolyline", Points=[*points, points[0]])),
        Position=ifc.create_entity("IfcAxis2Placement3D", Location=_pt(ifc, 0, 0, z0)),
        ExtrudedDirection=_direction(ifc, 0, 0, 1), Depth=float(depth))


def _turned(ring, degrees):
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return [(x * c - y * s, x * s + y * c) for x, y in ring]


def _shapes_of(bundle):
    """[(path points in order, profile width, height)] of the elements, by path points."""
    paths, profiles = _docs(bundle, "paths"), _docs(bundle, "profiles")
    out = []
    for element in _docs(bundle, "elements").values():
        points = [(s[k]["x"], s[k]["y"], s[k]["z"]) for s in paths[element["path_id"]]["segments"] for k in ("start", "end")]
        profile = profiles[element["profile_id"]]
        out.append((points, profile["width"], profile.get("height_limit_m") or 0.0))
    return sorted(out)


def _same(tmp_path, ifc):
    """The one element shape of both imports, after checking they agree."""
    py, js = _both(tmp_path, ifc)
    p, j = _shapes_of(py), _shapes_of(js)
    assert len(p) == len(j) == 1, (p, j)
    (points, width, height), (js_points, js_width, js_height) = p[0], j[0]
    assert len(js_points) == len(points), (p, j)
    for a, b in zip(js_points, points):
        assert a == pytest.approx(b, abs=1e-3), (p, j)
    assert js_width == pytest.approx(width, abs=1e-3), (p, j)
    assert js_height == pytest.approx(height, abs=1e-3), (p, j)
    return p[0]


WALL = _rect(0, 0, 4, 0.3)

BODIES = {
    "a shell surface model out above and aside": lambda f: [_prism(f, WALL), _shell_model(f, _rect(1, 0, 2, 1), 0, 3.0)],
    "a shell surface model alone": lambda f: [_shell_model(f, WALL)],
    "a face surface model": lambda f: [_face_model(f, WALL)],
    "a brep beside an extrusion that is no wall": lambda f: [
        _prism(f, WALL), _extrusion(f, [(1, 0.3), (3, 0.3), (2, 1.1)], 3.0)],
    "a box cut by a box": lambda f: [f.create_entity(
        "IfcBooleanResult", Operator="DIFFERENCE", FirstOperand=_extrusion(f, [(0, 0), (4, 0), (4, 1), (3, 2), (0, 1)]),
        SecondOperand=_extrusion(f, _rect(-1, 0.3, 5, 3), 4.0, z0=-0.5))],
}


@pytest.mark.parametrize("place", PLACES)
@pytest.mark.parametrize("case", BODIES)
def test_both_importers_read_every_item_of_a_body(tmp_path, case, place):
    ifc, context, _, storey = _file()
    _product(ifc, context, storey, BODIES[case](ifc), PLACES[place])
    _same(tmp_path, ifc)


@pytest.mark.parametrize("place", PLACES)
@pytest.mark.parametrize("turn", [0, 20, 45, 70, 90])
@pytest.mark.parametrize("size", [(1.0, 1.0), (0.1, 0.1005), (0.1005, 0.1)], ids=["square", "near", "near-turned"])
def test_both_importers_read_a_square_prism_alike(tmp_path, size, turn, place):
    ifc, context, _, storey = _file()
    _product(ifc, context, storey, [_prism(ifc, _turned(_rect(0, 0, *size), turn))], PLACES[place])
    _same(tmp_path, ifc)


HEXAGON = [(math.cos(math.radians(60 * i)), math.sin(math.radians(60 * i))) for i in range(6)]


@pytest.mark.parametrize("place", PLACES)
@pytest.mark.parametrize("turn", [0, 15, 30, 45])
@pytest.mark.parametrize("ring", [HEXAGON, _rect(0, 0, 1, 1)], ids=["hexagon", "square"])
def test_both_importers_box_a_regular_body_alike(tmp_path, ring, turn, place):
    """A surface model is never kept as a mesh: the hexagon is read as its plan bounding box."""
    ifc, context, _, storey = _file()
    _product(ifc, context, storey, [_shell_model(ifc, _turned(ring, turn))], PLACES[place])
    _same(tmp_path, ifc)


@pytest.mark.parametrize("place", PLACES)
def test_both_importers_leave_openings_in_the_approximation(tmp_path, place):
    ifc, context, _, storey = _file()
    wall = _product(ifc, context, storey, [_prism(ifc, WALL)], PLACES[place])
    opening = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement", name="O")
    opening.ObjectPlacement = _placement(ifc, *PLACES[place])
    opening.Representation = _shape(ifc, context, [_extrusion(ifc, _rect(1, -0.1, 2, 0.4), 2.1)])
    ifc.create_entity("IfcRelVoidsElement", GlobalId=ifcopenshell.guid.new(), RelatingBuildingElement=wall,
                      RelatedOpeningElement=opening)
    points, width, height = _same(tmp_path, ifc)
    assert (width, height) == pytest.approx((0.3, 2.5), abs=1e-3)
    assert math.dist(points[0][:2], points[-1][:2]) == pytest.approx(4.0, abs=1e-3)


@pytest.mark.parametrize("place", PLACES)
def test_both_importers_read_a_body_carried_by_parts(tmp_path, place):
    ifc, context, _, storey = _file()
    wall = _product(ifc, context, storey, [], PLACES[place])
    parts = []
    for item in (_shell_model(ifc, _rect(0, 0, 4, 0.1)), _face_model(ifc, _rect(0, 0.1, 4, 0.3))):
        part = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingElementPart", name="P")
        part.ObjectPlacement = _placement(ifc, *PLACES[place])
        part.Representation = _shape(ifc, context, [item])
        parts.append(part)
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=wall, products=parts)
    for part in parts:
        part.ObjectPlacement = _placement(ifc, *PLACES[place])
    _same(tmp_path, ifc)


@pytest.mark.parametrize("place", PLACES)
@pytest.mark.parametrize("turn", [0, 20, 45, 70, 90])
def test_both_importers_box_a_square_plan_alike(tmp_path, turn, place):
    """Two strips with a gap: the base is two outlines, so the body is read as its box, which is square."""
    ifc, context, _, storey = _file()
    strips = [_shell_model(ifc, _turned(_rect(0, y, 1, y + 0.4), turn)) for y in (0.0, 0.6)]
    _product(ifc, context, storey, strips, PLACES[place])
    points, width, _ = _same(tmp_path, ifc)
    assert width == pytest.approx(1.0, abs=1e-3)
    # the axis runs at the smaller of the two tied angles in (-90, 90]
    angle = math.degrees(math.atan2(points[1][1] - points[0][1], points[1][0] - points[0][0]))
    total = turn + PLACES[place][2]
    assert angle == pytest.approx(min((a + 89.9) % 180 - 89.9 for a in (total, total + 90)), abs=0.05)


SLAB = [(0, 0), (6, 0), (6, 2), (3, 2), (3, 4), (0, 4)]


@pytest.mark.parametrize("place", PLACES)
@pytest.mark.parametrize("ring", [SLAB, [(0, 0), (2, 0), (4, 0), *SLAB[1:]]], ids=["corners", "points along an edge"])
@pytest.mark.parametrize("make", [_prism, _shell_model, _face_model])
def test_both_importers_read_a_flat_slab_body_as_the_same_slab(tmp_path, make, ring, place):
    ifc, context, _, storey = _file()
    _product(ifc, context, storey, [make(ifc, ring, 0.0, 0.2)], PLACES[place], cls="IfcSlab")
    boundaries = []
    for bundle in _both(tmp_path, ifc):
        (slab,) = _docs(bundle, "slabs").values()
        assert (slab["thickness_m"], slab["elevation_m"]) == (0.2, 0.2)
        boundaries.append({(round(s["start"]["x"], 3), round(s["start"]["y"], 3))
                           for s in _docs(bundle, "paths")[slab["boundary_path_id"]]["segments"]})
    assert boundaries[0] == boundaries[1] and len(boundaries[0]) == len(SLAB)


@pytest.mark.parametrize("make", [_shell_model, _face_model])
def test_both_importers_read_points_along_the_base_of_a_wall_alike(tmp_path, make):
    """Corners in a line give triangles with no area, which must not break the outline of an L."""
    ifc, context, _, storey = _file()
    ring = [(0, 0), (1, 0), (2, 0), (4, 0), (4, 3), (3.7, 3), (3.7, 0.3), (2, 0.3), (0, 0.3)]
    _product(ifc, context, storey, [make(ifc, ring)], PLACES["placed and turned"])
    points, width, _ = _same(tmp_path, ifc)
    assert len(points) == 4 and width == pytest.approx(0.3, abs=1e-3)


@pytest.mark.parametrize("off", [1e-5, 2e-5, 5e-5])
def test_both_importers_keep_a_slab_corner_that_is_just_off_the_line(tmp_path, off):
    """A corner nearer the line than the tolerance: the thin triangle at it must neither drop it nor break the outline."""
    ifc, context, _, storey = _file()
    ring = [(0, 0), (4, -off), *SLAB[1:]]
    _product(ifc, context, storey, [_prism(ifc, ring, 0.0, 0.2)], PLACES["placed and turned"], cls="IfcSlab")
    counts = []
    for bundle in _both(tmp_path, ifc):
        (slab,) = _docs(bundle, "slabs").values()
        counts.append(len(_docs(bundle, "paths")[slab["boundary_path_id"]]["segments"]))
    assert counts == [len(ring)] * 2
