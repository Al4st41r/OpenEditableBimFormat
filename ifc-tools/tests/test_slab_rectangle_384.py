"""
test_slab_rectangle_384.py — an IfcSlab extruding an IfcRectangleProfileDef is a Slab, not an Element (#384), and an
upright wall lining written the same way stays an IfcCovering element.
"""

from pathlib import Path

import ifcopenshell.api.geometry
import pytest

from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _extrusion, _place, _product, _rect
from test_ifc_import_shapes import _file, _import
from test_slab_openings_258 import load, ring_of, same_ring, slab_openings

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "ifc"


def _docs(out, folder):
    return [load(f) for f in (out / folder).glob("*.json")]


def _slab_ring(out):
    (slab,) = _docs(out, "slabs")
    return slab, ring_of(load(out / "paths" / f"{slab['boundary_path_id']}.json"))


def test_the_opening_in_a_rectangle_slab_is_a_slab_opening(tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(FIXTURES / "slab-rectangle.ifc", out)
    slab, _ = _slab_ring(out)
    assert _docs(out, "elements") == []
    (doc,) = slab_openings(out)
    assert doc["host_element_id"] == slab["id"] and "path_position" not in doc
    assert same_ring(ring_of(load(out / "paths" / f"{doc['boundary_path_id']}.json")),
                     [(3.8, 1.7), (4.2, 1.7), (4.2, 2.3), (3.8, 2.3)])
    assert validate_bundle(out) == []


@pytest.mark.parametrize("name", ["attributes-ifc4.ifc", "attributes-ifc2x3.ifc"])
def test_the_attribute_fixtures_slab_is_a_slab(tmp_path, name):
    out = tmp_path / "out.oebf"
    import_ifc(FIXTURES / name, out)
    slab, ring = _slab_ring(out)
    assert slab["ifc_type"] == "IfcSlab"
    assert same_ring(ring, [(10, 0), (14, 0), (14, 3), (10, 3)])
    assert slab["thickness_m"] == pytest.approx(0.2) and slab["elevation_m"] == pytest.approx(0.2)


def _one(tmp_path, ifc_class, x, y, depth, **solid):
    ifc, context, _, storey = _file()
    _product(ifc, storey, context, ifc_class, [_extrusion(ifc, _rect(ifc, x, y), depth, **solid)])
    return _import(ifc, tmp_path)


def test_an_upright_lining_covering_stays_an_element(tmp_path):
    out = _one(tmp_path, "IfcCovering", 5.0, 0.0125, 3.0)
    assert _docs(out, "slabs") == []
    (element,) = _docs(out, "elements")
    assert element["ifc_type"] == "IfcCovering"


def test_a_flat_rectangular_covering_is_a_slab(tmp_path):
    out = _one(tmp_path, "IfcCovering", 4.0, 3.0, 0.015)
    slab, ring = _slab_ring(out)
    assert slab["thickness_m"] == pytest.approx(0.015) and slab["function"] == "finish"
    assert same_ring(ring, [(-2, -1.5), (2, -1.5), (2, 1.5), (-2, 1.5)])


def test_a_rectangle_section_extruded_across_stays_an_element(tmp_path):
    ifc, context, _, storey = _file()
    solid = _extrusion(ifc, _rect(ifc, 3.0, 0.2), 4.0, position=_place(ifc, axis=(1, 0, 0), ref=(0, 1, 0)))
    _product(ifc, storey, context, "IfcSlab", [solid])
    out = _import(ifc, tmp_path)
    assert _docs(out, "slabs") == [] and len(_docs(out, "elements")) == 1


def test_a_rectangle_profile_with_no_position_is_centred_on_the_solid(tmp_path):
    ifc, context, _, storey = _file()
    profile = _rect(ifc, 4.0, 3.0)
    profile.Position = None
    slab = _product(ifc, storey, context, "IfcSlab", [_extrusion(ifc, profile, 0.2)])
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=slab, matrix=[
        [1.0, 0.0, 0.0, 10.0], [0.0, 1.0, 0.0, 20.0], [0.0, 0.0, 1.0, 3.0]])
    _, ring = _slab_ring(_import(ifc, tmp_path))
    assert same_ring(ring, [(8, 18.5), (12, 18.5), (12, 21.5), (8, 21.5)])
