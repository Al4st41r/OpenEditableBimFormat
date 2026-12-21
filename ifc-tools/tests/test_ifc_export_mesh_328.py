"""Mesh symbols written back to IFC (#328): a free-standing Object whose Symbol is a `mesh` is exported with an
IfcTriangulatedFaceSet body (Coordinates IfcCartesianPointList3D, 1-based CoordIndex, RepresentationType
"Tessellation"), or an IfcFacetedBrep ("Brep") in an IFC2X3 file, placed at the object's position and turned by its
rotation_deg, so that IFC -> OEBF -> IFC -> OEBF brings the mesh objects back where they were. Rules in
`ifc-tools/src/oebf/ifc_openings.py`; uses the committed buildingSMART fixtures (CC BY 4.0)."""

import json
import math
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.placement
import ifcopenshell.guid
import ifcopenshell.util.element
import pytest

from oebf import ifc_openings
from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc

BSDL = Path(__file__).parent / "fixtures" / "buildingsmart"


def _json(path):
    return json.loads(Path(path).read_text())


def _mesh_objects(bundle: Path) -> dict:
    """{object id: (object, symbol)} for the objects whose symbol is a mesh."""
    out = {}
    for p in sorted((bundle / "objects").glob("*.json")):
        obj = _json(p)
        symbol = _json(bundle / "symbols" / f"{obj['symbol_id']}.json")
        if symbol.get("geometry_definition") == "mesh":
            out[obj["id"]] = (obj, symbol)
    return out


def _world_box(obj, symbol):
    """The world bounding box (min xyz, max xyz) of a mesh object: its vertices turned by rotation_deg about z and
    moved to its position."""
    turn = math.radians(obj.get("rotation_deg", 0.0) or 0.0)
    c, s = math.cos(turn), math.sin(turn)
    p = obj["position"]
    pts = [(p["x"] + c * x - s * y, p["y"] + s * x + c * y, p["z"] + z) for x, y, z in symbol["mesh"]["vertices"]]
    return [min(q[i] for q in pts) for i in range(3)], [max(q[i] for q in pts) for i in range(3)]


@pytest.mark.parametrize("name", ["ifc4-Building-Architecture.ifc", "ifc2x3-Building-Architecture.ifc"])
def test_mesh_objects_are_exported_as_face_sets_and_come_back_as_meshes(tmp_path, name):
    import_ifc(BSDL / name, tmp_path / "a")
    before = _mesh_objects(tmp_path / "a")
    assert before, "the fixture gives mesh objects"

    export_ifc(tmp_path / "a", tmp_path / "x.ifc")
    model = ifcopenshell.open(str(tmp_path / "x.ifc"))
    bodies = {}
    for product in model.by_type("IfcProduct"):
        oebf_id = (ifcopenshell.util.element.get_pset(product, "OEBF_Element") or {}).get("OebfId")
        if oebf_id in before and product.Representation:
            rep = next(r for r in product.Representation.Representations if r.RepresentationIdentifier == "Body")
            bodies[oebf_id] = rep
            assert product.is_a(before[oebf_id][0]["ifc_type"]) or product.is_a("IfcBuildingElementProxy")
    assert set(bodies) == set(before)
    for oebf_id, rep in bodies.items():
        assert rep.RepresentationType == "Tessellation"   # the exporter writes IFC4
        [item] = rep.Items
        assert item.is_a("IfcTriangulatedFaceSet") and item.Coordinates.is_a("IfcCartesianPointList3D")
        mesh = before[oebf_id][1]["mesh"]
        assert len(item.CoordIndex) == len(mesh["triangles"])
        assert min(min(t) for t in item.CoordIndex) == 1   # 1-based
        assert len(item.Coordinates.CoordList) == len(mesh["vertices"])

    import_ifc(tmp_path / "x.ifc", tmp_path / "b")
    after = _mesh_objects(tmp_path / "b")
    assert len(after) == len(before) and set(after) == set(before)
    for oebf_id in before:
        lo0, hi0 = _world_box(*before[oebf_id])
        lo1, hi1 = _world_box(*after[oebf_id])
        assert lo1 == pytest.approx(lo0, abs=1e-3) and hi1 == pytest.approx(hi0, abs=1e-3)
        assert len(after[oebf_id][1]["mesh"]["triangles"]) == len(before[oebf_id][1]["mesh"]["triangles"])

# a unit tetrahedron-like wedge in the symbol's frame: bottom-face centre at the origin, triangles anticlockwise
_MESH = {
    "vertices": [[-0.5, -0.25, 0.0], [0.5, -0.25, 0.0], [0.0, 0.25, 0.0], [0.0, 0.0, 0.8]],
    "triangles": [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]],
}


@pytest.mark.parametrize("schema, item_class, rep_type", [
    ("IFC4", "IfcTriangulatedFaceSet", "Tessellation"),
    ("IFC2X3", "IfcFacetedBrep", "Brep"),
])
def test_a_mesh_body_is_placed_and_turned_in_either_schema(schema, item_class, rep_type):
    ifc = ifcopenshell.file(schema=schema)
    # IFC2X3 needs an owner history, so a user and an application for ifcopenshell.api to write it from
    org = ifc.create_entity("IfcOrganization", Name="OEBF")
    ifc.create_entity("IfcPersonAndOrganization", ThePerson=ifc.create_entity("IfcPerson", FamilyName="Test"),
                      TheOrganization=org)
    ifc.create_entity("IfcApplication", ApplicationDeveloper=org, Version="0", ApplicationFullName="OEBF test",
                      ApplicationIdentifier="oebf-test")
    body = ifc.create_entity("IfcGeometricRepresentationContext", ContextType="Model", CoordinateSpaceDimension=3,
                             Precision=1e-5, WorldCoordinateSystem=ifc.create_entity(
                                 "IfcAxis2Placement3D", Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])))
    entity = ifc.create_entity("IfcBuildingElementProxy", GlobalId=ifcopenshell.guid.new(), Name="mesh")
    turn = math.radians(90.0)
    ifc_openings._body(ifc, entity, body, (10.0, 20.0, 3.0), (math.cos(turn), math.sin(turn)), [], 0.0, _MESH)
    [rep] = entity.Representation.Representations
    assert rep.RepresentationType == rep_type
    [item] = rep.Items
    assert item.is_a(item_class)
    if schema == "IFC2X3":
        faces = item.Outer.CfsFaces
        assert len(faces) == 4 and all(len(f.Bounds[0].Bound.Polygon) == 3 for f in faces)
        local = [p.Coordinates for f in faces for p in f.Bounds[0].Bound.Polygon]
        # the first triangle's loop keeps its winding
        assert [list(p.Coordinates) for p in faces[0].Bounds[0].Bound.Polygon] == [_MESH["vertices"][i] for i in (0, 2, 1)]
    else:
        assert [list(t) for t in item.CoordIndex] == [[i + 1 for i in t] for t in _MESH["triangles"]]
        local = item.Coordinates.CoordList
    m = ifcopenshell.util.placement.get_local_placement(entity.ObjectPlacement)
    pts = [[sum(m[r][k] * v for k, v in enumerate((*q, 1.0))) for r in range(3)] for q in local]
    lo = [min(p[i] for p in pts) for i in range(3)]
    hi = [max(p[i] for p in pts) for i in range(3)]
    # turned a quarter: the symbol's x (width 1.0) runs along world y, its y (0.5) along world -x
    assert lo == pytest.approx([9.75, 19.5, 3.0], abs=1e-6)
    assert hi == pytest.approx([10.25, 20.5, 3.8], abs=1e-6)
