"""A roof with edge slopes read back from its IFC solids, else kept as a mesh (#371, #390), and the PredefinedType of
an exported slab. The foreign files are shared with viewer/src/ifc/ifcRoofRead371.test.js."""

import json
import math
import shutil
import subprocess
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.element as ifc_element
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.slab_profile import sloped_solids

from test_ifc_import_shapes import _file
from test_roof_slopes import CASES, ELL, GABLE, RECT, _roof_bundle, ring, roof

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "fixtures" / "roof-slopes"
TESTS = Path(__file__).parent
node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _strip(path):
    """The file as another tool would write it: nothing for the importer to restore from."""
    model = ifcopenshell.open(str(path))
    for pset in model.by_type("IfcPropertySet"):
        if pset.Name.startswith("OEBF_"):
            pset.Name = "Other_" + pset.Name[5:]
    model.write(str(path))


def _exported(tmp_path, slopes, outline=RECT, **extra):
    bundle = _roof_bundle(tmp_path, roof(slopes, ifc_type="IfcSlab", **extra), outline)
    out = tmp_path / "roof.ifc"
    export_ifc(bundle, out)
    return bundle, out


def _docs(bundle, folder):
    return [json.loads(p.read_text()) for p in sorted((bundle / folder).glob("*.json"))]


def _import(tmp_path, ifc_path, name="read.oebf"):
    out = tmp_path / name
    import_ifc(ifc_path, out)
    return out


def _outline(bundle, slab):
    path = json.loads((bundle / "paths" / f"{slab['boundary_path_id']}.json").read_text())
    return [(s["start"]["x"], s["start"]["y"]) for s in path["segments"]]


def _normal(outline, slopes):
    """Anticlockwise, with neighbouring edges in one line and of one slope made one."""
    pts, s, n = list(outline), list(slopes), len(outline)
    if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1])) < 0:
        pts, s = pts[::-1], [slopes[(2 * n - 2 - i) % n] for i in range(n)]
    i = 0
    while i < len(pts):
        a, p, b = pts[i - 1], pts[i], pts[(i + 1) % len(pts)]
        if abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) < 1e-6 and s[i - 1] == s[i]:
            del pts[i], s[i]
            i = 0
        else:
            i += 1
    return pts, s


def _expect_roof(bundle, outline, slopes, thickness=0.2, elevation=3.0):
    (slab,) = _docs(bundle, "slabs")
    assert all(e["ifc_type"] == "IfcWall" for e in _docs(bundle, "elements"))   # the roof bundle's wall
    assert (slab["thickness_m"], slab["elevation_m"]) == pytest.approx((thickness, elevation), abs=1e-4)
    got, want = _normal(_outline(bundle, slab), slab["edge_slopes_deg"]), _normal(outline, slopes)
    assert len(got[0]) == len(want[0])
    k = next(i for i, p in enumerate(got[0]) if math.dist(p, want[0][0]) < 2e-4)
    for i, (p, s) in enumerate(zip(*want)):
        assert math.dist(got[0][(k + i) % len(got[0])], p) < 2e-4
        assert got[1][(k + i) % len(got[0])] == s
    return slab


ROOFS = [c for c in CASES if "error" not in c["expected"]]


@pytest.mark.parametrize("case", ROOFS, ids=[c["name"] for c in ROOFS])
def test_an_exported_roof_comes_back_with_its_edge_slopes(tmp_path, case, capsys):
    outline = [tuple(p) for p in case["outline"]]
    _, out = _exported(tmp_path, case["edge_slopes_deg"], outline)
    _strip(out)
    _expect_roof(_import(tmp_path, out), outline, case["edge_slopes_deg"])
    assert "not level" not in capsys.readouterr().out


@node
@pytest.mark.parametrize("slopes, outline", [(GABLE, RECT), ([40, None, 40, 40, None, 40], ELL)], ids=["gable", "l"])
def test_each_importer_reads_the_other_exporters_roof(tmp_path, slopes, outline):
    bundle, out = _exported(tmp_path, slopes, outline)
    js_out = tmp_path / "js.ifc"
    subprocess.run(["node", str(TESTS / "export_with_browser_exporter.mjs"), str(bundle), str(js_out)], check=True,
                   capture_output=True)
    _strip(js_out)
    _expect_roof(_import(tmp_path, js_out, "py.oebf"), outline, slopes)
    _strip(out)
    subprocess.run(["node", str(TESTS / "import_with_browser_importer.mjs"), str(out), str(tmp_path / "js.oebf")],
                   check=True, capture_output=True)
    _expect_roof(tmp_path / "js.oebf", outline, slopes)


MONO = [round(math.degrees(math.atan(0.2)), 4), None, None, None]
FOREIGN = {
    "gable": ([(20, 5), (20, 15), (14, 15), (14, 5)], [45, None, 45, None], 0.2),
    "mono": ([(0, 0), (4, 0), (4, 5), (0, 5)], MONO, 0.25),   # one face extruded vertically (#390)
}


@pytest.mark.parametrize("name", FOREIGN)
def test_a_foreign_roof_in_millimetres(tmp_path, name):
    outline, slopes, thickness = FOREIGN[name]
    bundle = _import(tmp_path, FIXTURES / f"foreign-{name}-mm.ifc")
    slab = _expect_roof(bundle, outline, slopes, thickness)
    if shutil.which("node") is None:
        return
    # the browser importer gives the same slab
    subprocess.run(["node", str(TESTS / "import_with_browser_importer.mjs"), str(FIXTURES / f"foreign-{name}-mm.ifc"),
                    str(tmp_path / "js.oebf")], check=True, capture_output=True)
    (js,) = _docs(tmp_path / "js.oebf", "slabs")
    # the outline may start at another corner
    _expect_roof(tmp_path / "js.oebf", _outline(bundle, slab), slab["edge_slopes_deg"], slab["thickness_m"])


def _signed_volume(mesh):
    v = mesh["vertices"]
    total = 0.0
    for t in mesh["triangles"]:
        a, b, c = (v[i] for i in t)
        total += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2])
                  + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
    return total


def test_faces_no_roof_gives_are_kept_as_a_mesh(tmp_path, capsys):
    bundle = _import(tmp_path, FIXTURES / "foreign-skew-mm.ifc")
    assert not _docs(bundle, "slabs") and not _docs(bundle, "elements")
    (obj,), (symbol,) = _docs(bundle, "objects"), _docs(bundle, "symbols")
    assert obj["symbol_id"] == symbol["id"]
    assert _signed_volume(symbol["mesh"]) == pytest.approx(11 * 0.2, abs=1e-3)
    assert "its body is tilted solids that give no roof; it was kept as a mesh" in capsys.readouterr().out


def _square_extruded(tmp_path, faces):
    """A foreign file whose slab is tilted solids, each extruded square to its own plane."""
    ifc, context, _, storey = _file()
    product = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSlab", name="Pitched")
    items = sloped_solids(ifc, [{"poly": [{"x": x, "y": y, "rise": z} for x, y, z in f]} for f in faces], 0.0, 0.2)
    for item in items:
        item.ExtrudedDirection = ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, -1.0])
    product.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
        "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
        RepresentationType="SweptSolid", Items=items)])
    path = tmp_path / "square.ifc"
    ifc.write(str(path))
    return path


SOUTH = [(0, 0, 3), (10, 0, 3), (10, 3, 6), (0, 3, 6)]
NORTH = [(10, 6, 3), (0, 6, 3), (0, 3, 6), (10, 3, 6)]


def test_one_square_extruded_face_is_a_slab_and_two_are_a_mesh(tmp_path):
    one = _import(tmp_path, _square_extruded(tmp_path, [SOUTH]), "one.oebf")   # its edges made upright (#395)
    assert not _docs(one, "objects")
    _expect_roof(one, [p[:2] for p in SOUTH], [45, None, None, None], 0.2828)
    two = _import(tmp_path, _square_extruded(tmp_path, [SOUTH, NORTH]), "two.oebf")
    assert not _docs(two, "slabs") and not _docs(two, "elements") and len(_docs(two, "objects")) == 1


@pytest.mark.parametrize("slopes, want", [(GABLE, "ROOF"), ([30, 30], None)], ids=["pitched", "no roof"])
def test_predefined_type_of_an_exported_slab(tmp_path, slopes, want):
    _, out = _exported(tmp_path, slopes)
    (slab,) = ifcopenshell.open(str(out)).by_type("IfcSlab")
    assert ifc_element.get_predefined_type(slab) == want


def test_the_bands_of_a_stacked_profile_are_one_face(tmp_path):
    bands = [{"layer": i + 1, "name": f"L{i}", "material_id": "mat-block", "thickness": t, "function": "structure"}
             for i, t in enumerate((0.05, 0.15))]
    profile = {"id": "pr1", "type": "Profile", "name": "Roof", "profile_type": "slab", "alignment": "top-face",
               "width": 1, "assembly": bands}
    bundle = _roof_bundle(tmp_path, roof(GABLE, ifc_type="IfcSlab", profile_id="pr1"), RECT, profile=profile)
    out = tmp_path / "roof.ifc"
    export_ifc(bundle, out)
    _strip(out)
    (slab,) = ifcopenshell.open(str(out)).by_type("IfcSlab")
    assert len(slab.Representation.Representations[0].Items) == 4   # two faces, two bands each
    _expect_roof(_import(tmp_path, out), RECT, GABLE)


def test_an_upright_cutter_through_both_faces_is_one_opening(tmp_path):
    ifc = ifcopenshell.open(str(FIXTURES / "foreign-gable-mm.ifc"))
    (rep,) = ifc.by_type("IfcSlab")[0].Representation.Representations
    ring_ = [ifc.create_entity("IfcCartesianPoint", Coordinates=[x, y]) for x, y in
             ((4000.0, 2000.0), (5000.0, 2000.0), (5000.0, 4000.0), (4000.0, 4000.0))]
    cutter = ifc.create_entity(
        "IfcExtrudedAreaSolid", Depth=9000.0,
        SweptArea=ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA",
                                    OuterCurve=ifc.create_entity("IfcPolyline", Points=ring_ + ring_[:1])),
        Position=ifc.create_entity("IfcAxis2Placement3D",
                                   Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])),
        ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0]))
    rep.Items = [ifc.create_entity("IfcBooleanResult", Operator="DIFFERENCE", FirstOperand=item, SecondOperand=cutter)
                 for item in rep.Items]
    rep.RepresentationType = "CSG"
    path = tmp_path / "cut.ifc"
    ifc.write(str(path))
    bundles = [_import(tmp_path, path)]
    if shutil.which("node"):
        subprocess.run(["node", str(TESTS / "import_with_browser_importer.mjs"), str(path), str(tmp_path / "js.oebf")],
                       check=True, capture_output=True)
        bundles.append(tmp_path / "js.oebf")
    for bundle in bundles:
        _expect_roof(bundle, *FOREIGN["gable"])
        (opening,) = _docs(bundle, "openings")
        assert opening["host_element_id"] == _docs(bundle, "slabs")[0]["id"]


@pytest.mark.parametrize("ifc_class, slopes", [("IfcRoof", GABLE), ("IfcCovering", GABLE), ("IfcRoof", None)],
                         ids=["roof", "covering", "flat roof"])
def test_a_roof_or_covering_with_its_own_body_is_a_slab_in_both_importers(tmp_path, ifc_class, slopes):
    extra = {"ifc_type": "IfcRoof"} if ifc_class == "IfcRoof" else {"ifc_type": "IfcSlab", "function": "membrane"}
    slab = {**roof(GABLE), **extra}
    if slopes is None:
        slab.pop("edge_slopes_deg")
    out = tmp_path / "roof.ifc"
    export_ifc(_roof_bundle(tmp_path, slab, RECT), out)
    _strip(out)
    assert len(ifcopenshell.open(str(out)).by_type(ifc_class)) == 1
    bundles = [_import(tmp_path, out)]
    if shutil.which("node"):
        subprocess.run(["node", str(TESTS / "import_with_browser_importer.mjs"), str(out), str(tmp_path / "js.oebf")],
                       check=True, capture_output=True)
        bundles.append(tmp_path / "js.oebf")
    for bundle in bundles:
        (doc,) = _docs(bundle, "slabs")
        assert doc["ifc_type"] == extra["ifc_type"] and doc.get("function") == extra.get("function")
        assert (doc["thickness_m"], doc["elevation_m"]) == pytest.approx((0.2, 3.0), abs=1e-4)
        if slopes:
            _expect_roof(bundle, RECT, slopes)
        else:
            assert "edge_slopes_deg" not in doc
