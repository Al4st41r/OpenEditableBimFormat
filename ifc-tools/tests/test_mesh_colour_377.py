"""The two IFC importers give a mesh symbol whose product names no material the same material (#377): one of the colour
the body is drawn in, else the placeholder."""
import json
import shutil

import ifcopenshell.api.material
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import pytest

from test_ifc_import_shapes import _file
from test_import_parity_339 import _both, _brep, _docs

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _proxy(ifc, context, storey, name, size, colour=None, transparency=None):
    """A proxy with a faceted body of its own (sloping top, so no sweep), styled when `colour` is given."""
    item = _brep(ifc, [(0, 0), (size, 0), (size, 1), (0, 1)], 0.0, lambda x, y: 1 + 0.2 * x)
    if colour:
        rgb = ifc.create_entity("IfcColourRgb", Red=colour[0], Green=colour[1], Blue=colour[2])
        shading = ifc.create_entity("IfcSurfaceStyleShading", SurfaceColour=rgb, Transparency=transparency)
        style = ifc.create_entity("IfcSurfaceStyle", Side="BOTH", Styles=[shading])
        ifc.create_entity("IfcStyledItem", Item=item, Styles=[style])
    proxy = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingElementProxy", name=name)
    proxy.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body", RepresentationType="Brep",
        Items=[item])])
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[proxy])
    return proxy


def _meshes(bundle):
    """{object description: its symbol's mesh material id}."""
    symbols = _docs(bundle, "symbols")
    return {o["description"]: symbols[o["symbol_id"]]["mesh"]["material_id"] for o in _docs(bundle, "objects").values()}


def test_both_importers_draw_a_mesh_in_the_same_material(tmp_path):
    ifc, context, _, storey = _file()
    _proxy(ifc, context, storey, "red", 2, (1.0, 0.0, 0.0))
    _proxy(ifc, context, storey, "red again", 3, (1.0, 0.0, 0.0))
    _proxy(ifc, context, storey, "half", 2, (0.0, 0.0, 1.0), 0.5)
    _proxy(ifc, context, storey, "eighth", 2, (0.2, 0.4, 0.6), 0.875)
    _proxy(ifc, context, storey, "plain", 4)
    steel = _proxy(ifc, context, storey, "steel", 5, (0.0, 1.0, 0.0))
    material = ifcopenshell.api.material.add_material(ifc, name="Steel")
    ifcopenshell.api.material.assign_material(ifc, products=[steel], material=material)
    py, js = _both(tmp_path, ifc)

    expected = {"red": "mat-colour-ff0000", "red again": "mat-colour-ff0000", "half": "mat-colour-0000ff-50",
                "eighth": "mat-colour-336699-12", "plain": "mat-imported", "steel": "mat-steel"}
    assert _meshes(py) == expected
    assert _meshes(js) == expected
    py_lib = json.loads((py / "materials" / "library.json").read_text())["materials"]
    js_lib = json.loads((js / "result.json").read_text())["materials"]
    assert len(js_lib) == len(py_lib)
    py_by, js_by = {m["id"]: m for m in py_lib}, {m["id"]: m for m in js_lib}
    assert js_by.keys() == py_by.keys()
    # the placeholder's own ifc_material_name differs between the importers, apart from this change
    for mid in py_by.keys() - {"mat-imported"}:
        assert js_by[mid] == py_by[mid]
