"""Doors and windows in no opening, in a building of several storeys (#346): each is hung on the wall it is level with,
not on one above or below it or on a beam, and stays on the storey the file puts it on. Both importers agree."""
import shutil

import ifcopenshell.api.aggregate
import ifcopenshell.api.root
import pytest

from test_ifc_import_gaps import _door, _extrusion, _place, _product, _rect
from test_ifc_import_shapes import _file
from test_import_parity_339 import _both, _docs

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _bar(ifc, storey, context, ifc_class, name, z, height, y=0.0):
    solid = _extrusion(ifc, _rect(ifc, 5.0, 0.3, (2.5, y)), height, _place(ifc, (0, 0, z)))
    return _product(ifc, storey, context, ifc_class, [solid], name=name)


def _hung(bundle):
    """Description of the host and the storey of each object, by its IFC type and height above the host's path."""
    elements = _docs(bundle, "elements")
    return sorted((o["ifc_type"], elements[o["host_element_id"]]["description"], o["parent_group_id"], o["base_height_m"])
                  for o in _docs(bundle, "objects").values())


def test_both_importers_hang_a_loose_window_on_the_wall_it_is_level_with(tmp_path):
    ifc, context, _, ground = _file()
    ground.Name = "Ground"
    first = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingStorey", name="First")
    first.Elevation = 3.0
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=ifc.by_type("IfcBuilding")[0], products=[first])
    # the walls stand over one another; the upper one is written first and the ground wall is 20 mm out of line, so
    # neither the order nor the distance in plan gives the right wall for both windows
    _bar(ifc, first, context, "IfcWall", "Upper", 3.0, 3.0)
    _bar(ifc, ground, context, "IfcWall", "Lower", 0.0, 3.0, y=0.02)
    _bar(ifc, first, context, "IfcBeam", "Lintel", 5.2, 0.3)
    _door(ifc, ground, context, (1.0, 0.0, 0.9), width=1.2, height=1.2, ifc_class="IfcWindow")
    _door(ifc, first, context, (1.0, 0.0, 3.9), width=1.2, height=1.2, ifc_class="IfcWindow")
    # a door the file puts on the ground storey although it stands in the upper wall: it keeps the file's storey
    _door(ifc, ground, context, (3.0, 0.0, 3.0))
    py, js = _both(tmp_path, ifc)
    assert _hung(py) == [("IfcDoor", "Upper", "storey-ground", 0.0), ("IfcWindow", "Lower", "storey-ground", 0.9),
                         ("IfcWindow", "Upper", "storey-first", 0.9)]
    assert _hung(js) == _hung(py)
