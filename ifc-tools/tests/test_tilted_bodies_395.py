"""Tilted slab bodies the importer reads as slabs, or keeps as a mesh (#395): level and tilted parts in one body, a
panel extruded square to its plane, and cuts that are not upright. The cases and files are shared with the browser."""

import json
import math
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.group
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.ifc_merge import merge_bundle
from oebf.roof_read import panel_on_slab, read_roof_parts, read_square_roof, rings_overlap
from oebf.validate import validate_bundle

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "roof-slopes"
CASES = json.loads((FIXTURES / "read-parts.json").read_text())
GABLE = ([(0, 0), (10, 0), (10, 6), (0, 6)], [45, None, 45, None])
LEVEL = ([(10, 0), (14, 0), (14, 6), (10, 6)], None)


def _file(name):
    return FIXTURES / f"foreign-{name}-mm.ifc"


def _docs(bundle, folder):
    return [json.loads(p.read_text()) for p in sorted((bundle / folder).glob("*.json"), key=lambda p: p.stem)]


def _model(bundle):
    return json.loads((bundle / "model.json").read_text())


def _import(tmp_path, ifc, name="read.oebf"):
    """The bundle of an IFC file, or of an open model."""
    if not isinstance(ifc, Path):
        path = tmp_path / f"{name}.ifc"
        ifc.write(str(path))
        ifc = path
    out = tmp_path / name
    report = import_ifc(ifc, out)
    assert [p for p in validate_bundle(out) if p.severity == "error"] == []
    return out, report


def _warnings(capsys):
    return [line.strip()[9:] for line in capsys.readouterr().out.splitlines() if line.startswith("  Warning: ")]


def _children(node, node_id):
    """The children of a node of the hierarchy, found at any depth."""
    if node["id"] == node_id:
        return node["children"]
    return next((c for n in node.get("children", []) if isinstance(n, dict) and (c := _children(n, node_id))), None)


def _held(node):
    """Every entity id the hierarchy holds."""
    return [i for c in node.get("children", []) for i in ([c] if isinstance(c, str) else _held(c))]


def _ring(bundle, doc):
    path = json.loads((bundle / "paths" / f"{doc['boundary_path_id']}.json").read_text())
    return [(s["start"]["x"], s["start"]["y"]) for s in path["segments"]]


def _same_outline(got, got_slopes, want, want_slopes):
    assert len(got) == len(want)
    k = next(i for i, p in enumerate(got) if math.dist(p, want[0]) < 1e-3)
    for i, p in enumerate(want):
        assert math.dist(got[(k + i) % len(got)], p) < 1e-3
        if want_slopes is not None:
            assert got_slopes[(k + i) % len(got)] == pytest.approx(want_slopes[i], abs=1e-3)
    assert (got_slopes is None) == (want_slopes is None)


def _expect_slab(bundle, slab, outline, slopes, thickness=0.2, elevation=3.0):
    _same_outline(_ring(bundle, slab), slab.get("edge_slopes_deg"), outline, slopes)
    assert (slab["thickness_m"], slab["elevation_m"]) == pytest.approx((thickness, elevation), abs=1e-3)


def _expect_part(got, want):
    _same_outline(got["outline"], got["edge_slopes_deg"], want["outline"], want["edge_slopes_deg"])
    assert (got["thickness"], got["elevation"]) == pytest.approx((want["thickness"], want["elevation"]), abs=1e-3)
    assert got["solids"] == want["solids"]


# ── the pure readers ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("case", CASES["parts"], ids=[c["name"] for c in CASES["parts"]])
def test_shared_parts(case):
    got = read_roof_parts(case["solids"])
    if case["expected"] is None:
        assert got is None
        return
    assert len(got) == len(case["expected"])
    for g, w in zip(got, case["expected"]):
        _expect_part(g, w)


@pytest.mark.parametrize("case", CASES["square"], ids=[c["name"] for c in CASES["square"]])
def test_shared_square(case):
    got = read_square_roof(case["solid"])
    if case["expected"] is None:
        assert got is None
    else:
        _expect_part(got, case["expected"])


def _box(x0, y0, x1, y1, z, depth=0.2):
    return {"base": [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)], "run": (0, 0, -depth)}


SOUTH, NORTH = CASES["parts"][0]["solids"][:2]


def test_level_bands_with_a_gap_are_two_slabs():
    got = read_roof_parts([SOUTH, NORTH, _box(10, 0, 14, 6, 3.0), _box(10, 0, 14, 6, 2.0)])
    assert [(p["elevation"], p["solids"]) for p in got] == [(3.0, [0, 1]), (3.0, [2]), (2.0, [3])]


def test_a_level_outline_is_anticlockwise_without_corners_in_a_line():
    level = {"base": [(10, 0, 3), (10, 6, 3), (14, 6, 3), (14, 0, 3), (12, 0, 3)], "run": (0, 0, -0.2)}
    got = read_roof_parts([SOUTH, NORTH, level])[1]
    _same_outline(got["outline"], None, *LEVEL)


def test_a_panel_beside_a_level_solid_is_no_one_slab():
    square = CASES["square"][0]["solid"]
    swept = next(c["solid"] for c in CASES["square"] if "swept" in c["name"])
    assert panel_on_slab([_box(10, 0, 14, 6, 3), square])
    assert not panel_on_slab([_box(10, 0, 14, 6, 3), swept]) and not panel_on_slab([square])


SQUARE = [(0, 0), (4, 0), (4, 4), (0, 4)]
U = [(0, 0), (6, 0), (6, 6), (4, 6), (4, 2), (2, 2), (2, 6), (0, 6)]


@pytest.mark.parametrize("a, b, want", [
    (SQUARE, [(3, 3), (5, 3), (5, 5), (3, 5)], True),
    (SQUARE, [(3, 5), (5, 5), (5, 3), (3, 3)], True),          # clockwise
    (SQUARE, [(1, 1), (2, 1), (2, 2), (1, 2)], True),          # inside
    (SQUARE, SQUARE, True),
    (SQUARE, [(-1, 1), (5, 1), (5, 2), (-1, 2)], True),        # across, no corner of either in the other
    (SQUARE, [(4, 0), (8, 0), (8, 4), (4, 4)], False),         # an edge shared
    (SQUARE, [(3.9999, 0), (8, 0), (8, 4), (3.9999, 4)], False),   # as near as rounding leaves it
    (SQUARE, [(4, 4), (6, 4), (6, 6), (4, 6)], False),         # a corner shared
    (SQUARE, [(9, 0), (10, 0), (10, 1)], False),
    (U, [(2.5, 3), (3.5, 3), (3.5, 5), (2.5, 5)], False),      # in the mouth of the U
    (U, [(2.5, 1), (3.5, 1), (3.5, 5), (2.5, 5)], True),
    (SQUARE, [(4, 1), (5, 0), (5, 2)], False),                 # a corner on an edge
    (SQUARE, [(3.95, 1), (4.05, 1), (4.05, 1.1), (3.95, 1.1)], True),   # a small hole over the edge
])
def test_rings_overlap(a, b, want):
    assert rings_overlap(a, b) is want and rings_overlap(b, a) is want


# ── the files ────────────────────────────────────────────────────────────────

def test_a_body_with_a_level_part_is_a_slab_per_part(tmp_path, capsys):
    bundle, report = _import(tmp_path, _file("level-part"))
    assert _warnings(capsys) == ["IfcSlab level-part: its body has level and tilted parts; it was read as 2 slabs"]
    gable, level = _docs(bundle, "slabs")
    assert level["id"] == f"{gable['id']}-part-2"
    _expect_slab(bundle, gable, *GABLE)
    _expect_slab(bundle, level, *LEVEL)
    for key in ("material_id", "properties", "provenance", "parent_group_id", "ifc_type"):
        assert gable[key] == level[key]
    assert gable["provenance"]["global_id"]
    assert _model(bundle)["slabs"] == [gable["id"], level["id"]]
    assert _children(_model(bundle)["hierarchy"], gable["parent_group_id"]) == [gable["id"], level["id"]]
    assert [p["id"] for p in report.to_dict()["products"] if p["ifc_class"] == "IfcSlab"] == [gable["id"]]
    assert not _docs(bundle, "objects") and not _docs(bundle, "elements")
    # the file cuts every solid with the one cutter, which reaches the level part only
    openings = _docs(bundle, "openings")
    assert [o["host_element_id"] for o in openings] == [level["id"]]
    for o in openings:
        _same_outline(_ring(bundle, o), None, [(11, 2), (12, 2), (12, 4), (11, 4)], None)


def _signed_volume(mesh):
    v, total = mesh["vertices"], 0.0
    for t in mesh["triangles"]:
        a, b, c = (v[i] for i in t)
        total += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2])
                  + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
    return total


def test_a_body_kept_as_a_mesh_has_its_cuts(tmp_path, capsys):
    bundle, _ = _import(tmp_path, _file("cut-mesh"))
    assert not _docs(bundle, "slabs") and not _docs(bundle, "openings")
    (symbol,) = _docs(bundle, "symbols")
    assert _signed_volume(symbol["mesh"]) == pytest.approx(5.6, abs=1e-3)
    assert _warnings(capsys) == ["IfcSlab cut-mesh: its body is tilted solids that give no roof; it was kept as a mesh"]


@pytest.mark.parametrize("name, slab_as", [("slanted-cut", GABLE), ("flat-slanted-cut", LEVEL)])
def test_a_cut_that_is_not_upright_is_named_once(tmp_path, capsys, name, slab_as):
    bundle, _ = _import(tmp_path, _file(name))
    (slab,) = _docs(bundle, "slabs")
    _expect_slab(bundle, slab, *slab_as)
    assert not _docs(bundle, "openings")
    assert _warnings(capsys) == [f"IfcSlab {name}: 1 cut in its body is not upright; left out of the slab"]


def _half_space(ifc):
    point = ifc.create_entity("IfcCartesianPoint", Coordinates=[0.0, 0.0, 2900.0])
    plane = ifc.create_entity("IfcPlane", Position=ifc.create_entity("IfcAxis2Placement3D", Location=point))
    return ifc.create_entity("IfcHalfSpaceSolid", BaseSurface=plane, AgreementFlag=True)


def test_two_cuts_not_upright_and_an_upright_one(tmp_path, capsys):
    """A half-space counts; the upright cut beside them is an opening."""
    ifc = ifcopenshell.open(str(_file("flat-slanted-cut")))
    (rep,) = ifc.by_type("IfcSlab")[0].Representation.Representations
    slanted = ifc.by_type("IfcBooleanResult")[0].SecondOperand
    upright = ifc.create_entity("IfcExtrudedAreaSolid", SweptArea=slanted.SweptArea, Position=slanted.Position, Depth=9000.0,
                                ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0]))
    for cutter in (_half_space(ifc), upright):
        rep.Items = [ifc.create_entity("IfcBooleanResult", Operator="DIFFERENCE", FirstOperand=rep.Items[0],
                                       SecondOperand=cutter)]
    bundle, _ = _import(tmp_path, ifc)
    assert len(_docs(bundle, "slabs")) == len(_docs(bundle, "openings")) == 1
    assert _warnings(capsys) == ["IfcSlab flat-slanted-cut: 2 cuts in its body are not upright; left out of the slab"]


def test_a_panel_extruded_square_is_a_slab(tmp_path, capsys):
    bundle, _ = _import(tmp_path, _file("square"))
    (slab,) = _docs(bundle, "slabs")
    _expect_slab(bundle, slab, [(0, 0), (10, 0), (10, 3), (0, 3)], [45, None, None, None], 0.2828)
    assert not _docs(bundle, "elements") and not _docs(bundle, "objects")
    assert _warnings(capsys) == ["IfcSlab square: its edges are cut square to its slope; they were made upright, "
                                 "its top face and volume kept"]


def test_a_square_panel_beside_a_level_solid_is_a_mesh(tmp_path):
    ifc = ifcopenshell.open(str(_file("level-part")))
    (rep,) = ifc.by_type("IfcSlab")[0].Representation.Representations
    south, _, level = (i.FirstOperand for i in rep.Items)
    south.ExtrudedDirection = ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, -1.0])
    rep.Items = [south, level]
    bundle, _ = _import(tmp_path, ifc)
    assert not _docs(bundle, "slabs") and not _docs(bundle, "elements") and len(_docs(bundle, "objects")) == 1
    (symbol,) = _docs(bundle, "symbols")
    assert _signed_volume(symbol["mesh"]) == pytest.approx(math.sqrt(18) * 10 * 0.2 + 24 * 0.2, abs=3e-3)   # its corners are rounded


# ── openings, groups and merges of a product read in parts ───────────────────

def _void(ifc, x0, y0, x1, y1):
    """An IfcOpeningElement in the file's slab, an upright box (millimetres)."""
    slab = ifc.by_type("IfcSlab")[0]
    points = [ifc.create_entity("IfcCartesianPoint", Coordinates=[float(x), float(y)])
              for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
    solid = ifc.create_entity(
        "IfcExtrudedAreaSolid", Depth=9000.0,
        SweptArea=ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA",
                                    OuterCurve=ifc.create_entity("IfcPolyline", Points=points + points[:1])),
        Position=ifc.create_entity("IfcAxis2Placement3D", Location=ifc.create_entity(
            "IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])),
        ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0]))
    opening = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement", name="Shaft")
    rep = ifc.create_entity("IfcShapeRepresentation", RepresentationIdentifier="Body", RepresentationType="SweptSolid",
                            ContextOfItems=slab.Representation.Representations[0].ContextOfItems, Items=[solid])
    opening.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[rep])
    ifc.create_entity("IfcRelVoidsElement", GlobalId=ifcopenshell.guid.new(), RelatingBuildingElement=slab,
                      RelatedOpeningElement=opening)
    return opening


@pytest.mark.parametrize("box, hosts", [
    ((9500, 1000, 10500, 2000), ["", "-part-2"]),     # over the line between the parts
    ((12500, 1000, 13500, 2000), ["-part-2"]),
    ((10000, 1000, 10500, 2000), ["-part-2"]),        # touches the gable
    ((20000, 1000, 21000, 2000), [""]),               # off both
], ids=["both", "level", "touching", "neither"])
def test_an_opening_element_cuts_the_parts_it_overlaps(tmp_path, box, hosts):
    ifc = ifcopenshell.open(str(_file("level-part")))
    opening = _void(ifc, *box)
    bundle, report = _import(tmp_path, ifc)
    first = _docs(bundle, "slabs")[0]["id"]
    docs = [o for o in _docs(bundle, "openings") if o["provenance"].get("global_id") == opening.GlobalId]
    assert [o["host_element_id"] for o in docs] == [first + h for h in hosts]
    assert [o["id"] for o in docs] == [docs[0]["id"], f"{docs[0]['id']}-part-2"][:len(hosts)]
    assert {o["id"] for o in docs} <= set(_model(bundle)["openings"])
    assert [p["id"] for p in report.to_dict()["products"] if p["ifc_class"] == "IfcOpeningElement"] == [docs[0]["id"]]


def _in_groups(ifc):
    """The file's slab aggregated with a second one in an IfcRoof, and both listed by an IfcGroup."""
    slab, storey = ifc.by_type("IfcSlab")[0], ifc.by_type("IfcBuildingStorey")[0]
    other = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSlab", name="other")
    other.ObjectPlacement = slab.ObjectPlacement
    level = slab.Representation.Representations[0].Items[2].FirstOperand
    rep = ifc.create_entity("IfcShapeRepresentation", RepresentationIdentifier="Body", RepresentationType="SweptSolid",
                            ContextOfItems=slab.Representation.Representations[0].ContextOfItems, Items=[level])
    other.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[rep])
    roof = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcRoof", name="roof")
    ifcopenshell.api.spatial.unassign_container(ifc, products=[slab])
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[roof])
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=roof, products=[slab, other])
    group = ifcopenshell.api.group.add_group(ifc, name="phase 1")
    ifcopenshell.api.group.assign_group(ifc, products=[slab, other], group=group)
    return ifc


def test_groups_hold_every_part(tmp_path):
    bundle, report = _import(tmp_path, _in_groups(ifcopenshell.open(str(_file("level-part")))))
    first = next(s["id"] for s in _docs(bundle, "slabs") if s.get("edge_slopes_deg"))
    groups = {g.get("name"): g for g in _docs(bundle, "groups")}
    for name in ("roof", "phase 1"):
        children = groups[name]["children"]
        assert len(children) == 3 and f"{first}-part-2" == children[children.index(first) + 1]
    (listed,) = report.to_dict()["groups"]
    assert listed["members"] == [2, 2]   # products, not slabs


def _snapshot(bundle):
    return {p.relative_to(bundle): p.read_bytes() for p in bundle.rglob("*") if p.is_file() and p.name != "manifest.json"}


def test_merging_the_same_file_again_changes_nothing(tmp_path):
    ifc = _in_groups(ifcopenshell.open(str(_file("level-part"))))
    _void(ifc, 9500, 1000, 10500, 2000)
    path = tmp_path / "in.ifc"
    ifc.write(str(path))
    out, _ = _import(tmp_path, path, "out.oebf")
    before = _snapshot(out)
    for n in range(2):
        again, _ = _import(tmp_path, path, f"again-{n}.oebf")
        result = merge_bundle(again, out)
        assert result["renamed"] == []
        gids = [d["global_id"] for d in result["duplicates"]]
        assert gids and len(gids) == len(set(gids))   # a product is listed once
        assert _snapshot(out) == before


def test_parts_exported_come_back_and_merge_with_the_first_file(tmp_path, capsys):
    ifc = ifcopenshell.open(str(_file("level-part")))
    _void(ifc, 9500, 1000, 10500, 2000)
    path = tmp_path / "in.ifc"
    ifc.write(str(path))
    first, _ = _import(tmp_path, path, "first.oebf")
    export_ifc(first, tmp_path / "out.ifc")
    products = ifcopenshell.open(str(tmp_path / "out.ifc")).by_type("IfcSlab")
    assert len({p.GlobalId for p in products}) == 2 and ifc.by_type("IfcSlab")[0].GlobalId in {p.GlobalId for p in products}
    back, _ = _import(tmp_path, tmp_path / "out.ifc", "back.oebf")
    drop = lambda docs: [{k: v for k, v in d.items() if k != "provenance"} for d in docs]
    for folder in ("slabs", "openings", "paths"):
        assert drop(_docs(back, folder)) == drop(_docs(first, folder))
    # the export gives the second part a GlobalId of its own; the first file's part is still known by its id
    slabs = _docs(back, "slabs")
    merge_bundle(first, back)
    assert _docs(back, "slabs") == slabs
    assert [p for p in validate_bundle(back) if p.severity == "error"] == []
    assert sorted(_held(_model(back)["hierarchy"])) == sorted(s["id"] for s in slabs)
