"""The two IFC importers give a Space the same seed, storey, name and properties (#339): rooms whose body is not an
upright extrusion, and spaces and products in no storey."""
import json
import shutil
import subprocess
from pathlib import Path

import ifcopenshell.api.aggregate
import ifcopenshell.api.pset
import ifcopenshell.api.root
import pytest

from oebf.ifc_importer import import_ifc
from oebf.spaces import point_in_polygon

from test_ifc_import_shapes import _file, _pt

SCRIPT = Path(__file__).with_name("import_with_browser_importer.mjs")
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")

L_ROOM = [(0, 0), (6, 0), (6, 1), (1, 1), (1, 6), (0, 6)]   # the centroid of its hull is outside it


def _brep(ifc, ring, z0, top):
    """An IfcFacetedBrep standing on `ring` (anticlockwise) at level z0, its top at the height top(x, y)."""
    low = [_pt(ifc, x, y, z0) for x, y in ring]
    high = [_pt(ifc, x, y, top(x, y)) for x, y in ring]
    n = len(ring)
    loops = [low[::-1], high] + [[low[i], low[(i + 1) % n], high[(i + 1) % n], high[i]] for i in range(n)]
    faces = [ifc.create_entity("IfcFace", Bounds=[ifc.create_entity(
        "IfcFaceOuterBound", Bound=ifc.create_entity("IfcPolyLoop", Polygon=loop), Orientation=True)]) for loop in loops]
    return ifc.create_entity("IfcFacetedBrep", Outer=ifc.create_entity("IfcClosedShell", CfsFaces=faces))


def _space(ifc, context, whole, items, name="Kitchen"):
    space = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSpace", name="G02")
    space.LongName = name
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=whole, products=[space])
    space.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body", RepresentationType="Brep",
        Items=items)])
    return space


def _both(tmp_path, ifc):
    """(Python bundle, browser bundle) imported from the same file."""
    path = tmp_path / "in.ifc"
    ifc.write(str(path))
    py, js = tmp_path / "py.oebf", tmp_path / "js.oebf"
    import_ifc(path, py)
    run = subprocess.run(["node", str(SCRIPT), str(path), str(js)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    return py, js


def _docs(bundle, folder):
    return {p.stem: json.loads(p.read_text()) for p in sorted((bundle / folder).glob("*.json"))}


def _same_spaces(py, js):
    """The one space of both imports, after checking they agree."""
    py_s, js_s = _docs(py, "spaces"), _docs(js, "spaces")
    assert py_s.keys() == js_s.keys() and len(py_s) == 1
    (p,), (j,) = py_s.values(), js_s.values()
    for key in ("storey_id", "name"):
        assert j[key] == p[key]
    assert j.get("properties") == p.get("properties")
    assert (j["seed"]["x"], j["seed"]["y"]) == pytest.approx((p["seed"]["x"], p["seed"]["y"]), abs=1e-4)
    return p


ROOMS = {
    "a flat L": [(L_ROOM, 0.0, lambda x, y: 2.5)],
    "an L with a level floor and a sloping top": [(L_ROOM, 0.0, lambda x, y: 2.5 + 0.2 * x)],
    # the two ends of the L are low and the corner is raised, so the base is two outlines
    "an L with its floor on two levels": [
        ([(3, 0), (6, 0), (6, 1), (3, 1)], 0.0, lambda x, y: 2.5),
        ([(0, 0), (3, 0), (3, 1), (1, 1), (1, 3), (0, 3)], 0.3, lambda x, y: 2.5),
        ([(0, 3), (1, 3), (1, 6), (0, 6)], 0.0, lambda x, y: 2.5)],
}


@pytest.mark.parametrize("case", ROOMS)
def test_both_importers_seed_a_brep_room_inside_it(tmp_path, case):
    ifc, context, _, storey = _file()
    _space(ifc, context, storey, [_brep(ifc, *piece) for piece in ROOMS[case]])
    space = _same_spaces(*_both(tmp_path, ifc))
    assert point_in_polygon((space["seed"]["x"], space["seed"]["y"]), L_ROOM)
    assert space["storey_id"] == "storey-g" and space["properties"] == {"number": "G02"}


def _homeless(levels=None):
    """A file whose space and column are in the building, in no storey; `levels` as an OEBF export records them."""
    ifc, context, _, storey = _file()
    building = ifc.by_type("IfcBuilding")[0]
    _space(ifc, context, building, [_brep(ifc, L_ROOM, 0.0, lambda x, y: 2.5)])
    column = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcColumn", name="C")
    if levels is not None:
        pset = ifcopenshell.api.pset.add_pset(ifc, product=ifc.by_type("IfcProject")[0], name="OEBF_Bundle")
        ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={"Levels": json.dumps(levels)})
    return ifc, column


def _column_parents(bundle):
    return [d.get("parent_group_id") for d in _docs(bundle, "elements").values()]


def test_a_space_in_no_storey_is_in_storey_imported_in_both(tmp_path):
    ifc, _ = _homeless()
    py, js = _both(tmp_path, ifc)
    assert _same_spaces(py, js)["storey_id"] == "storey-imported"
    assert _column_parents(js) == _column_parents(py)


def test_a_space_in_no_storey_is_in_the_first_recorded_level_in_both(tmp_path):
    levels = [{"id": "level-bad id", "elevation": 0.0}, {"id": "level-base", "name": "Base", "elevation": -0.5},
              {"id": "level-up", "name": "Up", "elevation": 3.0}]
    ifc, _ = _homeless(levels)
    py, js = _both(tmp_path, ifc)
    assert _same_spaces(py, js)["storey_id"] == "level-base"
    assert _column_parents(js) == _column_parents(py)
    assert _docs(js, "groups")["level-base"] == _docs(py, "groups")["level-base"]
    listed = [s["id"] for s in json.loads((js / "result.json").read_text())["storeys"]]
    # the browser lists the file's storeys and the default only; the CLI also the recorded levels nothing is on
    assert listed == ["level-base", "storey-g"]
    assert [i for i in json.loads((py / "model.json").read_text())["storeys"] if i != "level-up"] == listed
    assert "storey-imported" not in _docs(js, "groups")


def test_both_importers_give_the_storeys_of_a_plain_file_the_same_ids(tmp_path):
    ifc, context, _, ground = _file()
    ground.Name = "Ground Floor"
    first = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingStorey", name="First Floor")
    first.Elevation = 3.0
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=ifc.by_type("IfcBuilding")[0], products=[first])
    _space(ifc, context, first, [_brep(ifc, L_ROOM, 3.0, lambda x, y: 5.5)])
    py, js = _both(tmp_path, ifc)
    assert _same_spaces(py, js)["storey_id"] == "storey-first-floor"
    listed = [s["id"] for s in json.loads((js / "result.json").read_text())["storeys"]]
    assert listed == json.loads((py / "model.json").read_text())["storeys"] == ["storey-ground-floor", "storey-first-floor"]


# four strips round a 4 x 4 courtyard; their ends meet the long strips part-way along an edge
COURT = [[(0, 0), (6, 0), (6, 1), (0, 1)], [(0, 5), (6, 5), (6, 6), (0, 6)],
         [(0, 1), (1, 1), (1, 5), (0, 5)], [(5, 1), (6, 1), (6, 5), (5, 5)]]


def test_both_importers_seed_a_room_round_a_courtyard_in_the_room(tmp_path):
    ifc, context, _, storey = _file()
    _space(ifc, context, storey, [_brep(ifc, ring, 0.0, lambda x, y: 2.5) for ring in COURT])
    seed = _same_spaces(*_both(tmp_path, ifc))["seed"]
    assert any(point_in_polygon((seed["x"], seed["y"]), ring) for ring in COURT)


def test_both_importers_split_a_t_junction_in_the_base_of_a_room(tmp_path):
    """An L in two pieces, one ending part-way along the other's edge: still one outline, so its widest chord."""
    ifc, context, _, storey = _file()
    pieces = [[(0, 0), (6, 0), (6, 1), (0, 1)], [(0, 1), (1, 1), (1, 6), (0, 6)]]
    _space(ifc, context, storey, [_brep(ifc, ring, 0.0, lambda x, y: 2.5) for ring in pieces])
    assert _same_spaces(*_both(tmp_path, ifc))["seed"] == {"x": 3.0, "y": 0.5}
