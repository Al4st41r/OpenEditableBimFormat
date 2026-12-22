"""
test_slab_openings_258.py — openings in slabs (#258): a closed plan outline taken straight down through the host
slab's depth.

Validation (a slab host, a closed boundary path, the outline inside the slab), the IFC export (an IfcOpeningElement
voiding the slab's product, its body the outline extruded through the depth) and the IFC import (the lossless
OEBF_Bundle route, the same file with the OEBF records stripped, and a foreign file with an IfcRelVoidsElement or a
boolean cut).
"""

import json

import ifcopenshell
import ifcopenshell.api.feature
import ifcopenshell.api.pset
import ifcopenshell.util.element as ifc_element
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.ifc_openings import SLAB_CUT_MARGIN
from oebf.rules import check_rules
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _extrusion, _place, _product, _rect
from test_ifc_import_shapes import _file, _import, _pt
from test_validate import EXAMPLE, bundle, edit, load, save  # noqa: F401  (bundle is a fixture)

OPENING = "openings/opening-slab-gf-soil-stack.json"
OUTLINE = [(4.6, 7.5), (4.9, 7.5), (4.9, 7.8), (4.6, 7.8)]   # the example's soil stack opening, in plan


def codes(bundle_dir):
    return [p.code for p in validate_bundle(bundle_dir)]


def ring_of(path):
    return [(s["start"]["x"], s["start"]["y"]) for s in path["segments"]]


def same_ring(a, b, tol=0.001):
    """The same closed outline within tol, whatever corner it starts at and whichever way it runs."""
    if len(a) != len(b):
        return False
    for ring in (b, b[::-1]):
        for k in range(len(ring)):
            turned = ring[k:] + ring[:k]
            if all(abs(p[0] - q[0]) <= tol and abs(p[1] - q[1]) <= tol for p, q in zip(a, turned)):
                return True
    return False


def psets(entity):
    return ifc_element.get_psets(entity) or {}


def oebf_id(entity):
    return (psets(entity).get("OEBF_Element") or {}).get("OebfId")


def slab_openings(out):
    docs = [json.loads(f.read_text()) for f in (out / "openings").glob("*.json")]
    return [d for d in docs if "boundary_path_id" in d]


# ── validation ───────────────────────────────────────────────────────────────

def test_the_example_slab_opening_is_valid_and_inside_its_slab():
    assert validate_bundle(EXAMPLE) == []
    assert [p for p in check_rules(EXAMPLE) if p.path == OPENING] == []


def test_a_slab_opening_hosted_by_an_element_is_reported(bundle):
    edit(bundle / OPENING, lambda o: o.update(host_element_id="element-wall-south-gf"))
    (p,) = [p for p in validate_bundle(bundle) if p.path == OPENING]
    assert (p.code, p.pointer, p.severity) == ("slab-missing", "/host_element_id", "error")
    assert "is an element, not a slab" in p.message


def test_a_slab_opening_whose_host_does_not_exist_is_reported(bundle):
    edit(bundle / OPENING, lambda o: o.update(host_element_id="slab-ghost"))
    (p,) = [p for p in validate_bundle(bundle) if p.path == OPENING]
    assert p.code == "slab-missing" and "does not exist" in p.message


def test_a_slab_opening_whose_boundary_path_is_missing_is_reported(bundle):
    edit(bundle / OPENING, lambda o: o.update(boundary_path_id="path-ghost"))
    (p,) = [p for p in validate_bundle(bundle) if p.path == OPENING]
    assert (p.code, p.pointer) == ("path-missing", "/boundary_path_id")


def test_a_slab_opening_whose_boundary_path_is_open_is_reported(bundle):
    edit(bundle / "paths" / "path-opening-slab-gf-soil-stack.json", lambda p: p.update(closed=False))
    (p,) = [p for p in validate_bundle(bundle) if p.path == OPENING]
    assert (p.code, p.pointer, p.severity) == ("path-not-closed", "/boundary_path_id", "error")


def test_a_wall_opening_hosted_by_a_slab_says_it_is_a_slab(bundle):
    edit(bundle / "openings" / "opening-door-south-gf.json", lambda o: o.update(host_element_id="slab-gf"))
    (p,) = [p for p in validate_bundle(bundle) if p.path == "openings/opening-door-south-gf.json"]
    assert p.code == "element-missing" and "boundary_path_id" in p.message


def test_a_slab_opening_outside_its_slab_is_a_rule_warning(bundle):
    def move(path):
        for seg in path["segments"]:
            for end in ("start", "end"):
                seg[end]["x"] += 1.0   # x 5.6 to 5.9: past the slab's edge at x 5.4
    edit(bundle / "paths" / "path-opening-slab-gf-soil-stack.json", move)
    assert validate_bundle(bundle) == []
    (p,) = [p for p in check_rules(bundle) if p.path == OPENING]
    assert (p.code, p.pointer, p.severity) == ("opening-outside-slab", "/boundary_path_id", "warning")
    assert "4 of the 4 points" in p.message


def test_an_opening_on_the_slab_edge_counts_as_inside(bundle):
    def to_edge(path):
        for seg in path["segments"]:
            for end in ("start", "end"):
                seg[end]["x"] = round(seg[end]["x"] + 0.5, 6)   # x 5.1 to 5.4: its far side on the slab's edge
    edit(bundle / "paths" / "path-opening-slab-gf-soil-stack.json", to_edge)
    assert [p for p in check_rules(bundle) if p.path == OPENING] == []


# ── export ───────────────────────────────────────────────────────────────────

def _export(src, tmp_path):
    path = tmp_path / "x.ifc"
    export_ifc(src, path)
    return ifcopenshell.open(str(path))


def _slab_void(ifc):
    (rel,) = [r for r in ifc.by_type("IfcRelVoidsElement") if oebf_id(r.RelatedOpeningElement) == "opening-slab-gf-soil-stack"]
    return rel


def test_the_slab_opening_is_an_opening_element_voiding_the_slab(tmp_path):
    import ifcopenshell.util.placement as placement
    ifc = _export(EXAMPLE, tmp_path)
    rel = _slab_void(ifc)
    opening, host = rel.RelatedOpeningElement, rel.RelatingBuildingElement
    assert host.is_a("IfcSlab") and oebf_id(host) == "slab-gf"
    assert opening.is_a("IfcOpeningElement") and opening.PredefinedType == "OPENING"
    (rep,) = opening.Representation.Representations
    (solid,) = rep.Items
    assert rep.RepresentationType == "SweptSolid" and solid.is_a("IfcExtrudedAreaSolid")
    assert solid.SweptArea.is_a("IfcArbitraryClosedProfileDef")
    pts = [tuple(p.Coordinates) for p in solid.SweptArea.OuterCurve.Points]
    assert pts[0] == pts[-1] and same_ring(pts[:-1], OUTLINE, 1e-9)
    # slab-gf: top at 0.0, 0.15 m thick; the solid runs SLAB_CUT_MARGIN past both faces
    top = placement.get_local_placement(opening.ObjectPlacement)[2][3]
    assert tuple(solid.ExtrudedDirection.DirectionRatios) == (0.0, 0.0, -1.0)
    assert top == pytest.approx(SLAB_CUT_MARGIN)
    assert solid.Depth == pytest.approx(0.15 + 2 * SLAB_CUT_MARGIN)


def test_the_geometry_engine_cuts_the_hole_through_the_slab(tmp_path):
    import ifcopenshell.geom
    ifc = _export(EXAMPLE, tmp_path)
    slab = _slab_void(ifc).RelatingBuildingElement
    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)
    verts = ifcopenshell.geom.create_shape(settings, slab).geometry.verts
    corners = {(round(verts[i], 4), round(verts[i + 1], 4)) for i in range(0, len(verts), 3)}
    assert set(OUTLINE) <= corners


@pytest.mark.parametrize("change, ifc_class", [
    (lambda s: s.update(ifc_type="IfcRoof"), "IfcRoof"),
    (lambda s: s.update(function="membrane"), "IfcCovering"),
])
def test_a_slab_exported_as_a_roof_or_a_membrane_is_still_voided(tmp_path, bundle, change, ifc_class):
    edit(bundle / "slabs" / "slab-gf.json", change)
    ifc = _export(bundle, tmp_path)
    assert _slab_void(ifc).RelatingBuildingElement.is_a(ifc_class)


def test_the_bundle_record_keeps_the_slab_opening_and_its_path(tmp_path):
    ifc = _export(EXAMPLE, tmp_path)
    props = psets(ifc.by_type("IfcProject")[0])["OEBF_Bundle"]
    openings, paths = json.loads(props["Openings"]), json.loads(props["Paths"])
    assert openings == {"opening-slab-gf-soil-stack": load(EXAMPLE / OPENING)}
    assert paths["path-opening-slab-gf-soil-stack"] == load(EXAMPLE / "paths" / "path-opening-slab-gf-soil-stack.json")


def test_a_slab_opening_whose_slab_is_missing_is_skipped(tmp_path, bundle, capsys):
    edit(bundle / "model.json", lambda m: m.update(slabs=[s for s in m["slabs"] if s != "slab-gf"]))
    ifc = _export(bundle, tmp_path)
    assert not [r for r in ifc.by_type("IfcRelVoidsElement") if oebf_id(r.RelatedOpeningElement) == "opening-slab-gf-soil-stack"]
    assert "skipping opening opening-slab-gf-soil-stack" in capsys.readouterr().out


# ── import ───────────────────────────────────────────────────────────────────

def _round_trip(src, tmp_path, strip_ids=False):
    path = tmp_path / "x.ifc"
    export_ifc(src, path)
    if strip_ids:
        model = ifcopenshell.open(str(path))
        for product in list(model.by_type("IfcProduct")) + list(model.by_type("IfcProject")):
            for name, pset in list(psets(product).items()):
                if name.startswith("OEBF_"):
                    ifcopenshell.api.pset.remove_pset(model, product=product, pset=model.by_id(pset["id"]))
        model.write(str(path))
    out = tmp_path / "out.oebf"
    import_ifc(path, out)
    return out


def test_the_slab_opening_comes_back_from_the_bundle_record(tmp_path):
    out = _round_trip(EXAMPLE, tmp_path)
    doc = load(out / OPENING)
    assert {k: v for k, v in doc.items() if k != "provenance"} == load(EXAMPLE / OPENING)
    assert doc["provenance"]["ifc_class"] == "IfcOpeningElement"
    path = load(out / "paths" / "path-opening-slab-gf-soil-stack.json")
    assert same_ring(ring_of(path), OUTLINE)
    assert "opening-slab-gf-soil-stack" in load(out / "model.json")["openings"]
    assert validate_bundle(out) == []


def test_the_slab_opening_comes_back_from_its_shape_without_the_oebf_records(tmp_path):
    out = _round_trip(EXAMPLE, tmp_path, strip_ids=True)
    (doc,) = slab_openings(out)
    slab = load(out / "slabs" / f"{doc['host_element_id']}.json")
    assert slab["thickness_m"] == pytest.approx(0.15)
    path = load(out / "paths" / f"{doc['boundary_path_id']}.json")
    assert path["closed"] is True and same_ring(ring_of(path), OUTLINE)
    assert doc["provenance"]["ifc_class"] == "IfcOpeningElement" and doc["provenance"]["global_id"]
    assert doc["id"] in load(out / "model.json")["openings"]
    assert validate_bundle(out) == []


def test_an_arc_in_the_outline_survives_the_bundle_record(tmp_path, bundle):
    circle = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json", "id": "path-opening-slab-gf-soil-stack", "type": "Path", "closed": True,
        "segments": [
            {"type": "arc", "start": {"x": 4.6, "y": 7.65, "z": 0.0}, "mid": {"x": 4.75, "y": 7.5, "z": 0.0}, "end": {"x": 4.9, "y": 7.65, "z": 0.0}},
            {"type": "arc", "start": {"x": 4.9, "y": 7.65, "z": 0.0}, "mid": {"x": 4.75, "y": 7.8, "z": 0.0}, "end": {"x": 4.6, "y": 7.65, "z": 0.0}},
        ],
    }
    save(bundle / "paths" / "path-opening-slab-gf-soil-stack.json", circle)
    out = _round_trip(bundle, tmp_path)
    assert load(out / "paths" / "path-opening-slab-gf-soil-stack.json") == circle


def _outline(ifc, x, y):
    """An x by y polyline profile centred on the origin (the importer reads a slab from a polyline outline)."""
    corners = [(-x / 2, -y / 2), (x / 2, -y / 2), (x / 2, y / 2), (-x / 2, y / 2), (-x / 2, -y / 2)]
    return ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA",
                             OuterCurve=ifc.create_entity("IfcPolyline", Points=[_pt(ifc, *c) for c in corners]))


def _foreign_slab(ifc, context, storey, origin=(0.0, 0.0, 3.0)):
    """A 4 x 3 m, 0.2 m slab extruded down from its top at `origin` (its placement), centred on it in plan."""
    slab = _product(ifc, storey, context, "IfcSlab", [_extrusion(ifc, _outline(ifc, 4.0, 3.0), 0.2, direction=(0, 0, -1))], "Floor")
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=slab, matrix=[
        [1.0, 0.0, 0.0, origin[0]], [0.0, 1.0, 0.0, origin[1]], [0.0, 0.0, 1.0, origin[2]]])
    return slab


def test_a_foreign_opening_element_in_a_slab_becomes_a_slab_opening(tmp_path):
    ifc, context, _, storey = _file()
    slab = _foreign_slab(ifc, context, storey, origin=(10.0, 20.0, 3.0))
    # a 0.5 x 0.4 m opening centred 1 m east of the slab's centre, in its own placement
    opening = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement", name="Stair well")
    opening.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body", RepresentationType="SweptSolid",
        Items=[_extrusion(ifc, _rect(ifc, 0.5, 0.4), 0.3, position=_place(ifc, (0, 0, -0.25)))])])
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=opening, matrix=[
        [1.0, 0.0, 0.0, 11.0], [0.0, 1.0, 0.0, 20.0], [0.0, 0.0, 1.0, 3.0]])
    ifcopenshell.api.feature.add_feature(ifc, feature=opening, element=slab)
    out = _import(ifc, tmp_path)
    (doc,) = slab_openings(out)
    slab_doc = load(out / "slabs" / f"{doc['host_element_id']}.json")
    assert same_ring(ring_of(load(out / "paths" / f"{slab_doc['boundary_path_id']}.json")), [(8, 18.5), (12, 18.5), (12, 21.5), (8, 21.5)])
    assert same_ring(ring_of(load(out / "paths" / f"{doc['boundary_path_id']}.json")),
                     [(10.75, 19.8), (11.25, 19.8), (11.25, 20.2), (10.75, 20.2)])
    assert doc["description"] == "Stair well" and doc["provenance"]["global_id"] == opening.GlobalId
    assert validate_bundle(out) == [] and [p for p in check_rules(out) if p.code == "opening-outside-slab"] == []


def test_a_foreign_slab_cut_by_a_boolean_gets_a_slab_opening(tmp_path):
    ifc, context, _, storey = _file()
    body = _extrusion(ifc, _outline(ifc, 4.0, 3.0), 0.2, direction=(0, 0, -1))
    cutter = _extrusion(ifc, _rect(ifc, 0.6, 0.6, (-1.0, 0.5)), 0.4, position=_place(ifc, (0, 0, -0.3)))
    cut = ifc.create_entity("IfcBooleanResult", Operator="DIFFERENCE", FirstOperand=body, SecondOperand=cutter)
    slab = _product(ifc, storey, context, "IfcSlab", [cut], "Cut floor", rep_type="CSG")
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=slab, matrix=[
        [1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 3.0]])
    out = _import(ifc, tmp_path)
    (slab_file,) = (out / "slabs").glob("*.json")
    slab_doc = json.loads(slab_file.read_text())
    assert slab_doc["thickness_m"] == pytest.approx(0.2) and slab_doc["elevation_m"] == pytest.approx(3.0)
    (doc,) = slab_openings(out)
    assert doc["host_element_id"] == slab_doc["id"] and "global_id" not in doc["provenance"]
    assert same_ring(ring_of(load(out / "paths" / f"{doc['boundary_path_id']}.json")),
                     [(-1.3, 0.2), (-0.7, 0.2), (-0.7, 0.8), (-1.3, 0.8)])
    assert validate_bundle(out) == []


def test_a_slab_opening_with_no_shape_is_skipped_with_a_warning(tmp_path, capsys):
    ifc, context, _, storey = _file()
    slab = _foreign_slab(ifc, context, storey)
    opening = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement", name="Shapeless")
    ifcopenshell.api.feature.add_feature(ifc, feature=opening, element=slab)
    out = _import(ifc, tmp_path)
    assert slab_openings(out) == [] and "openings" not in load(out / "model.json")
    assert "skipped IfcOpeningElement Shapeless: its plan outline in the slab" in capsys.readouterr().out
    assert validate_bundle(out) == []
