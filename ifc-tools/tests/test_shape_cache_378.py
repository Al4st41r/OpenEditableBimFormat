"""Each body is built once during an import, and shared between products mapping the same representation (#378)."""
import math

import ifcopenshell.api.root
import ifcopenshell.api.spatial
import numpy as np
import pytest

from oebf import ifc_shapes as shapes
from oebf.ifc_importer import import_ifc

from test_archicad_parts_346 import _proxy
from test_ifc_import_shapes import _file, _pt
from test_import_parity_339 import _brep, _docs

TRIANGLE = [(0, 0), (2, 0), (0, 1)]
WALL = [(0, 0), (4, 0), (4, 0.2), (0, 0.2)]   # mesh_axis reads a base of four corners or more


def _top(x, y):
    return 1.0 + 0.25 * x


def _dir(ifc, *xyz):
    return ifc.create_entity("IfcDirection", DirectionRatios=[float(v) for v in xyz])


def _placement(ifc, at=(0, 0, 0), turn=0.0, parent=None):
    a = math.radians(turn)
    return ifc.create_entity("IfcLocalPlacement", PlacementRelTo=parent, RelativePlacement=ifc.create_entity(
        "IfcAxis2Placement3D", Location=_pt(ifc, *at), Axis=_dir(ifc, 0, 0, 1),
        RefDirection=_dir(ifc, math.cos(a), math.sin(a), 0)))


def _map(ifc, context, items=None):
    rep = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                            RepresentationType="Brep", Items=items or [_brep(ifc, TRIANGLE, 0.0, _top)])
    return ifc.create_entity("IfcRepresentationMap", MappingOrigin=ifc.create_entity(
        "IfcAxis2Placement3D", Location=_pt(ifc, 0, 0, 0)), MappedRepresentation=rep)


def _mapped(ifc, context, storey, source, placement, origin=(0, 0, 0), scale=1.0):
    product = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingElementProxy", name="Thing")
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[product])
    product.ObjectPlacement = placement
    target = ifc.create_entity("IfcCartesianTransformationOperator3D", LocalOrigin=_pt(ifc, *origin), Scale=scale)
    item = ifc.create_entity("IfcMappedItem", MappingSource=source, MappingTarget=target)
    product.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
        RepresentationType="MappedRepresentation", Items=[item])])
    return product


def _one(ifc, context, storey, ring=TRIANGLE):
    source = _map(ifc, context, [_brep(ifc, ring, 0.0, _top)])
    return _mapped(ifc, context, storey, source, _placement(ifc, (3, 4, 0)))


@pytest.fixture
def builds(monkeypatch):
    """The ids of the products the geometry engine was asked to build."""
    built, real = [], shapes._build_shape

    def counting(source):
        built.append(source.id())
        return real(source)

    monkeypatch.setattr(shapes, "_build_shape", counting)
    return built


def _same_as_direct(product):
    verts, faces = shapes.mesh_triangles(product)
    direct = shapes._build_shape(product)
    assert verts.shape == direct[0].shape
    np.testing.assert_allclose(verts, direct[0], rtol=0, atol=1e-9)
    np.testing.assert_array_equal(faces, direct[1])
    return verts


def test_a_body_is_built_once_inside_keep_shapes(builds):
    ifc, context, _, storey = _file()
    whole = _proxy(ifc, context, storey, [(WALL, 0.0, _top)])
    with shapes.keep_shapes():
        assert shapes.mesh_triangles(whole) is not None
        assert shapes.mesh_axis(whole) is not None
        assert shapes.mesh_points(whole) is not None
    assert len(builds) == 1


def test_outside_keep_shapes_each_call_builds_and_sees_changes(builds):
    ifc, context, _, storey = _file()
    product = _one(ifc, context, storey, WALL)
    before = shapes.mesh_points(product)
    assert shapes.mesh_axis(product) is not None
    product.ObjectPlacement = _placement(ifc, (13, 4, 0))
    verts, _ = shapes.mesh_triangles(product)
    assert len(builds) == 3
    assert verts[:, 0].min() == pytest.approx(np.asarray(before)[:, 0].min() + 10, abs=1e-6)


def test_products_mapping_one_representation_share_one_build(builds):
    ifc, context, _, storey = _file()
    source = _map(ifc, context)
    parent = _placement(ifc, (100, -50, 3), 30)
    placements = [_placement(ifc, (3, 4, 0), 20), _placement(ifc, (-7, 2, 5), 135),
                  _placement(ifc, (1, 1, 1), -90, parent)]
    products = [_mapped(ifc, context, storey, source, p) for p in placements]
    with shapes.keep_shapes():
        for product in products:
            assert shapes.mesh_triangles(product) is not None
        assert len(builds) == 1
        for product in products:
            _same_as_direct(product)


def test_products_mapped_by_different_targets_are_not_confused(builds):
    ifc, context, _, storey = _file()
    source = _map(ifc, context)
    products = [_mapped(ifc, context, storey, source, _placement(ifc, (3, 4, 0), 20), origin, scale)
                for origin, scale in [((0, 0, 0), 1.0), ((5, 0, 0), 1.0), ((0, 0, 0), 2.0)]]
    with shapes.keep_shapes():
        got = [shapes.mesh_triangles(p)[0] for p in products]
        assert len(builds) == 3
        for product in products:
            _same_as_direct(product)
    assert not np.allclose(got[0], got[1]) and not np.allclose(got[0], got[2])


def test_changing_the_returned_arrays_does_not_change_the_cache():
    ifc, context, _, storey = _file()
    source = _map(ifc, context)
    products = [_mapped(ifc, context, storey, source, _placement(ifc, at)) for at in [(3, 4, 0), (8, 4, 0)]]
    with shapes.keep_shapes():
        for product in products + products:
            verts, faces = shapes.mesh_triangles(product)
            verts += 1000.0
            faces[:] = 0
        for product in products:
            _same_as_direct(product)


def test_a_body_that_cannot_be_built_is_tried_once(builds):
    ifc, context, _, storey = _file()
    empty = ifc.create_entity("IfcFacetedBrep", Outer=ifc.create_entity("IfcClosedShell", CfsFaces=[]))
    source = _map(ifc, context, [empty])
    products = [_mapped(ifc, context, storey, source, _placement(ifc, at)) for at in [(0, 0, 0), (5, 0, 0)]]
    with shapes.keep_shapes():
        for product in products + products:
            assert shapes.mesh_triangles(product) is None
            assert shapes.mesh_points(product) is None
    assert len(builds) == 1


def test_over_the_size_limit_only_the_newest_body_is_kept(builds, monkeypatch):
    monkeypatch.setattr(shapes, "SHAPE_CACHE_BYTES", 1)
    ifc, context, _, storey = _file()
    first, second = _one(ifc, context, storey), _one(ifc, context, storey)
    with shapes.keep_shapes():
        for product in [first, second, second, first]:
            assert shapes.mesh_triangles(product) is not None
        assert builds == [first.id(), second.id(), first.id()]
        cache = shapes._shape_cache.get()
        assert list(cache.kept) == [shapes._body_key(first)]
        assert cache.size == cache._bytes(cache.kept[shapes._body_key(first)])
        _same_as_direct(first)
        _same_as_direct(second)


@pytest.mark.parametrize("nested", [False, True])
def test_a_product_not_placed_locally_is_not_shared(nested):
    ifc, context, _, storey = _file()
    source = _map(ifc, context)
    grid = ifc.create_entity("IfcGridPlacement")
    placement = _placement(ifc, parent=grid) if nested else grid
    products = [_mapped(ifc, context, storey, source, placement) for _ in range(2)]
    assert [shapes._body_key(p) for p in products] == [p.id() for p in products]


class _NoCache:
    def set(self, value):
        return None

    def get(self):
        return None

    def reset(self, token):
        pass


def test_an_import_builds_a_mapped_body_once_and_writes_the_same_bundle(tmp_path, builds, monkeypatch):
    ifc, context, _, storey = _file()
    source = _map(ifc, context)
    for at, turn in [((3, 4, 0), 0), ((8, 4, 0), 40), ((3, 9, 2), 110)]:
        _mapped(ifc, context, storey, source, _placement(ifc, at, turn))
    path = tmp_path / "in.ifc"
    ifc.write(str(path))
    import_ifc(path, tmp_path / "kept.oebf")
    assert len(builds) == 1
    monkeypatch.setattr(shapes, "_shape_cache", _NoCache())
    import_ifc(path, tmp_path / "built.oebf")
    assert len(builds) > 2
    for folder in ["objects", "symbols"]:
        docs = _docs(tmp_path / "kept.oebf", folder)
        assert docs
        assert docs == _docs(tmp_path / "built.oebf", folder)
    assert len(_docs(tmp_path / "kept.oebf", "objects")) == 3
