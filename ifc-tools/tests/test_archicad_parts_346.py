"""An element with no representation of its own, its bodies held by IfcBuildingElementParts aggregated under it (as
Archicad writes proxies, slabs and roofs), is read from the parts and not given a placeholder (#346)."""
import shutil

import ifcopenshell.api.aggregate
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import numpy as np
import pytest

from oebf import ifc_shapes as shapes
from oebf.ifc_importer import import_ifc

from test_ifc_import_shapes import _file
from test_import_parity_339 import _both, _brep, _docs

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")

SQUARE = [(10, 20), (12, 20), (12, 21), (10, 21)]
TRIANGLE = [(13, 20), (15, 20), (13, 22)]
# two separate pieces that are not one box, and two that together are exactly one
MESH = [(SQUARE, 1.0, lambda x, y: 1.5), (TRIANGLE, 1.0, lambda x, y: 2.5)]
BOX = [([(10, 20), (12, 20), (12, 21), (10, 21)], 0.0, lambda x, y: 0.5),
       ([(12, 20), (15, 20), (15, 21), (12, 21)], 0.0, lambda x, y: 0.5)]


def _proxy(ifc, context, storey, pieces, ifc_class="IfcBuildingElementProxy"):
    """An element with Representation = $, one IfcBuildingElementPart per (ring, z0, top) piece."""
    whole = ifcopenshell.api.root.create_entity(ifc, ifc_class=ifc_class, name="Canopy")
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[whole])
    parts = []
    for piece in pieces:
        part = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingElementPart", name="Part")
        part.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
            "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body", RepresentationType="Brep",
            Items=[_brep(ifc, *piece)])])
        parts.append(part)
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=whole, products=parts)
    return whole


def _bounds(points):
    pts = np.asarray(points, dtype=float)
    return np.concatenate([pts.min(axis=0), pts.max(axis=0)])


def test_the_engine_reads_the_merged_bodies_of_the_parts():
    ifc, context, _, storey = _file()
    whole = _proxy(ifc, context, storey, MESH)
    verts, faces = shapes.mesh_triangles(whole)
    assert _bounds(verts) == pytest.approx([10, 20, 1, 15, 22, 2.5], abs=1e-6)
    assert faces.max() == len(verts) - 1
    assert _bounds(verts[np.unique(faces[faces.max(axis=1) >= faces.max() - 2])])[3] > 12.9   # offset to the 2nd part
    assert _bounds(shapes.mesh_points(whole)) == pytest.approx([10, 20, 1, 15, 22, 2.5], abs=1e-6)


def test_a_part_the_engine_cannot_build_gives_no_partial_body():
    ifc, context, _, storey = _file()
    whole = _proxy(ifc, context, storey, MESH)
    bad = whole.IsDecomposedBy[0].RelatedObjects[0]
    bad.Representation.Representations[0].Items = [ifc.create_entity(
        "IfcFacetedBrep", Outer=ifc.create_entity("IfcClosedShell", CfsFaces=[]))]
    assert shapes.mesh_triangles(whole) is None
    assert shapes.mesh_points(whole) is None
    assert shapes.mesh_axis(whole) is None


def _world_extents(bundle):
    """(object, world bounds) of the one free-standing object or placed element of a bundle."""
    objects = _docs(bundle, "objects")
    assert len(objects) == 1, (objects, _docs(bundle, "elements"))
    (doc,) = objects.values()
    symbol = _docs(bundle, "symbols")[doc["symbol_id"]]
    at = np.array([doc["position"][k] for k in "xyz"])
    if "vertices" in symbol:
        local = np.array(symbol["vertices"], dtype=float).reshape(-1, 3)
    else:
        p = symbol["parameters"]
        half = np.array([p["width_m"] / 2, p["depth_m"] / 2])
        local = np.array([[-half[0], -half[1], 0], [half[0], half[1], p["height_m"]]])
    turn = np.radians(doc["rotation_deg"])
    rot = np.array([[np.cos(turn), -np.sin(turn), 0], [np.sin(turn), np.cos(turn), 0], [0, 0, 1]])
    return doc, symbol, _bounds(local @ rot.T + at)


def test_a_parts_only_proxy_is_a_mesh_object_in_place(tmp_path, capsys):
    ifc, context, _, storey = _file()
    _proxy(ifc, context, storey, MESH)
    ifc.write(str(tmp_path / "in.ifc"))
    out = tmp_path / "out.oebf"
    import_ifc(tmp_path / "in.ifc", out)
    assert "placeholder" not in capsys.readouterr().out
    _, symbol, bounds = _world_extents(out)
    assert symbol["geometry_definition"] == "mesh"
    assert bounds == pytest.approx([10, 20, 1, 15, 22, 2.5], abs=1e-3)


def _the(bundle, folder):
    (doc,) = _docs(bundle, folder).values()
    return doc


@node
def test_both_importers_read_a_parts_only_proxy_alike(tmp_path):
    ifc, context, _, storey = _file()
    _proxy(ifc, context, storey, MESH)
    py, js = _both(tmp_path, ifc)
    (p, ps, pb), (j, js_s, jb) = _world_extents(py), _world_extents(js)
    assert _docs(py, "elements") == _docs(js, "elements") == {}
    assert ps["geometry_definition"] == js_s["geometry_definition"] == "mesh"
    for key in ("ifc_type", "description", "rotation_deg"):
        assert j.get(key) == p.get(key)
    assert [j["position"][k] for k in "xyz"] == pytest.approx([p["position"][k] for k in "xyz"], abs=1e-3)
    assert jb == pytest.approx(pb, abs=1e-3)


@node
def test_both_importers_read_parts_that_make_one_box_alike(tmp_path):
    ifc, context, _, storey = _file()
    _proxy(ifc, context, storey, BOX)
    py, js = _both(tmp_path, ifc)
    assert _docs(py, "objects") == _docs(js, "objects") == {}
    p, j = _the(py, "elements"), _the(js, "elements")
    for key in ("ifc_type", "description", "profile_id", "parent_group_id"):
        assert j[key] == p[key]
    ends = [[s[end][k] for s in _the(b, "paths")["segments"] for end in ("start", "end") for k in "xyz"]
            for b in (py, js)]
    assert ends[1] == pytest.approx(ends[0], abs=1e-3)
    assert sorted(ends[0][::3]) == pytest.approx([10, 15], abs=1e-3)   # both parts
    pp, jp = _the(py, "profiles"), _the(js, "profiles")
    assert (jp["width"], jp["height_limit_m"]) == pytest.approx((pp["width"], pp["height_limit_m"]), abs=1e-3)
    assert (pp["width"], pp["height_limit_m"]) == pytest.approx((1.0, 0.5), abs=1e-3)
