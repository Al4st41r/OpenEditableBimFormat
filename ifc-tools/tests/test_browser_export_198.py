"""The viewer's IFC exporter against the Python one (#198): angled ends, and sloping multi-leg, curved and closed walls.
Each bundle is exported by both, then measured through IfcOpenShell's geometry engine: the solids must have the same
volume and the same extent. (viewer/node_modules is needed for nothing here: the exporter has no dependencies.)"""

import json
from collections import Counter, defaultdict
import math
import shutil
import subprocess
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.element as E
import numpy as np
import pytest

from oebf.ifc_exporter import export_ifc

from test_ifc_walls_180 import _bundle, _p, _verts, _volume
from test_ifc_walls_190 import ARC, _closed, _legs, _square

SCRIPT = Path(__file__).with_name("export_with_browser_exporter.mjs")
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")

ANGLED = {"cap_start": "angled", "cap_start_angle_deg": 20.0, "cap_end": "angled", "cap_end_angle_deg": -30.0}


def _both(tmp_path, segments, closed=False, **kw):
    """(browser wall, python wall) for the same bundle."""
    (tmp_path / "b").mkdir()
    bundle = _bundle(tmp_path / "b", segments, **kw)
    if closed:
        _closed(bundle)
    py, js = tmp_path / "py.ifc", tmp_path / "js.ifc"
    export_ifc(bundle, py)
    run = subprocess.run(["node", str(SCRIPT), str(bundle), str(js)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    return ifcopenshell.open(str(js)).by_type("IfcWall")[0], ifcopenshell.open(str(py)).by_type("IfcWall")[0], run.stderr


def _same(tmp_path, segments, **kw):
    js, py, stderr = _both(tmp_path, segments, **kw)
    assert _volume(js) == pytest.approx(_volume(py), rel=1e-5)
    (vj, _), (vp, _) = _verts(js), _verts(py)
    assert vj.min(axis=0) == pytest.approx(vp.min(axis=0), abs=1e-5)
    assert vj.max(axis=0) == pytest.approx(vp.max(axis=0), abs=1e-5)
    return js, stderr


def test_a_straight_wall_with_angled_ends_is_cut_not_left_square(tmp_path):
    js, stderr = _same(tmp_path, [{"type": "line", "start": _p(0, 0), "end": _p(4, 0)}], caps=ANGLED)
    assert js.Representation.Representations[0].Items[0].is_a("IfcBooleanClippingResult")
    assert "exported square" not in stderr
    # the faces are at y = +0.1 and -0.2; the start cut leans 20 degrees, the end cut -30: the extremes are on the left face
    v, _ = _verts(js)
    assert v[:, 0].min() == pytest.approx(-0.1 * math.tan(math.radians(20.0)), abs=1e-5)
    assert v[:, 0].max() == pytest.approx(4 + 0.1 * math.tan(math.radians(30.0)), abs=1e-5)


def test_a_sloping_straight_wall_with_angled_ends_matches(tmp_path):
    _same(tmp_path, [{"type": "line", "start": _p(0, 0, 0.0), "end": _p(4, 0, 1.0)}], caps=ANGLED)


def test_an_l_wall_with_angled_ends_matches(tmp_path):
    _same(tmp_path, _legs((0, 0, 0)), caps=ANGLED)


def test_a_curved_wall_with_an_angled_end_is_cut_on_the_end_tangent_and_matches(tmp_path):
    _same(tmp_path, [ARC], origin_x=0.15, caps={"cap_end": "angled", "cap_end_angle_deg": 30.0})


def test_a_sloping_l_wall_is_mitred_per_leg_and_matches(tmp_path):
    js, stderr = _same(tmp_path, _legs((0.5, 1.0, 2.0)))
    assert "not level" not in stderr
    assert len(js.Representation.Representations[0].Items) == 2


def test_a_sloping_l_wall_with_angled_ends_matches(tmp_path):
    _same(tmp_path, _legs((0.0, 0.5, 1.0)), caps=ANGLED)


def test_a_sloping_curved_wall_matches(tmp_path):
    arc = [{"type": "arc", "start": _p(3, 0, 0.0), "mid": _p(3 * math.cos(math.pi / 4), 3 * math.sin(math.pi / 4), 0.5), "end": _p(0, 3, 1.0)}]
    js, _ = _same(tmp_path, arc, origin_x=0.15)
    assert len(js.Representation.Representations[0].Items) == 18


def test_a_sloping_closed_loop_matches(tmp_path):
    segs = [{**s, "start": {**s["start"], "z": s["start"]["x"] * 0.1}, "end": {**s["end"], "z": s["end"]["x"] * 0.1}} for s in _square()]
    js, _ = _same(tmp_path, segs, closed=True)
    assert _volume(js) == pytest.approx((4.4 ** 2 - 3.8 ** 2) * 2.5, rel=1e-5)


# --- Storeys: the browser exporter against the Python one ---------------------------------------------------------

EXAMPLES = Path(__file__).resolve().parents[2] / "example"


@pytest.fixture(scope="module", params=["nmb-two-storey", "terraced-house"])
def both_exports(request, tmp_path_factory):
    """(bundle path, Python IFC, browser IFC) for an example bundle, exported once per module."""
    bundle = EXAMPLES / f"{request.param}.oebf"
    out = tmp_path_factory.mktemp(request.param)
    py, js = out / "py.ifc", out / "js.ifc"
    export_ifc(bundle, py)
    run = subprocess.run(["node", str(SCRIPT), str(bundle), str(js)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    return bundle, ifcopenshell.open(str(py)), ifcopenshell.open(str(js))


def _storeys(f):
    return [(s.Name, round(s.Elevation, 6)) for s in f.by_type("IfcBuildingStorey")]


def _placed(f, keep=lambda p: True):
    """{product name: Counter of the storey names holding products of that name}; no container counts as None."""
    out = defaultdict(Counter)
    for p in f.by_type("IfcElement"):
        if p.is_a("IfcOpeningElement") or p.is_a("IfcBuildingElementPart") or not keep(p):
            continue
        c = E.get_container(p)
        out[p.Name][c.Name if c else None] += 1
    return out


def test_browser_storeys_match_the_python_exporter(both_exports):
    _, py, js = both_exports
    assert _storeys(js) == _storeys(py)


def test_browser_containment_matches_the_python_exporter(both_exports):
    """Every product (elements, slabs, doors, ties: #282) in the same storey; openings are in none."""
    bundle, py, js = both_exports
    js_p, py_p = _placed(js), _placed(py)
    assert not any(None in c for c in js_p.values()), "a browser product has no container"
    assert js_p == py_p
    if bundle.name.startswith("nmb"):
        assert len(js_p) > 10
        assert len({s for n in js_p for s in js_p[n]}) == 3
    else:
        # every name has an em dash: the browser exporter must STEP-encode it (#247) for the names to match at all;
        # five walls and slabs, a door and 24 ties
        assert len(js_p) == 30


# --- Property sets: the browser exporter against the Python one (#248) --------------------------------------------

def _psets_by_id(f, ids):
    """{OebfId: {pset name: {property: (IFC value type, value)}}} for the products whose OEBF_Element id is in ids.
    The OEBF_Junction_<id> sets are left out: they are compared on their own (#282)."""
    out = {}
    for p in f.by_type("IfcProduct"):
        oebf_id = E.get_pset(p, "OEBF_Element", "OebfId")
        if oebf_id not in ids:
            continue
        sets = {}
        for rel in p.IsDefinedBy or ():
            pset = rel.RelatingPropertyDefinition
            if not pset.is_a("IfcPropertySet") or pset.Name.startswith("OEBF_Junction_"):
                continue
            props = {}
            for prop in pset.HasProperties:
                v = prop.NominalValue
                props[prop.Name] = (v.is_a(), round(v.wrappedValue, 9) if isinstance(v.wrappedValue, float) else v.wrappedValue)
            sets[pset.Name] = props
        out[oebf_id] = sets
    return out


@pytest.fixture(scope="module", params=["nmb-two-storey", "terraced-house", "membrane-trial"])
def pset_exports(request, tmp_path_factory):
    bundle = EXAMPLES / f"{request.param}.oebf"
    out = tmp_path_factory.mktemp(f"psets-{request.param}")
    py, js = out / "py.ifc", out / "js.ifc"
    export_ifc(bundle, py)
    run = subprocess.run(["node", str(SCRIPT), str(bundle), str(js)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    return bundle, ifcopenshell.open(str(py)), ifcopenshell.open(str(js))


def test_browser_property_sets_match_the_python_exporter(pset_exports):
    """Per element and slab: the same set names, property names, value types and values (#248)."""
    bundle, py, js = pset_exports
    model = json.loads((bundle / "model.json").read_text())
    ids = set(model.get("elements", [])) | set(model.get("slabs", []))
    js_p, py_p = _psets_by_id(js, ids), _psets_by_id(py, ids)
    assert js_p, "the browser export has no OEBF_Element identity sets"
    # every entity the browser exports, the Python exporter exports too (it also writes some the browser skips)
    assert js_p.keys() <= py_p.keys()
    assert {i: js_p[i] for i in js_p} == {i: py_p[i] for i in js_p}
    if bundle.name.startswith("terraced"):
        assert any("Pset_WallCommon" in s for s in js_p.values())
    if bundle.name.startswith("nmb"):
        assert any("OEBF_Properties" in s for s in js_p.values())


def test_browser_fits_common_sets_to_the_class_as_the_python_exporter(tmp_path):
    """A membrane IfcCovering, a slab and walls under a mapping that also changes the wall class (#219, #248):
    Pset_CoveringCommon without LoadBearing, Pset_SlabCommon, Pset_WallCommon on an IfcWallStandardCase, and the
    leftovers, a non-ASCII value among them, in OEBF_Properties, all as the Python exporter writes them."""
    bundle = tmp_path / "m.oebf"
    shutil.copytree(EXAMPLES / "membrane-trial.oebf", bundle)
    model = json.loads((bundle / "model.json").read_text())
    extra = {"fire_rating": "REI 30", "load_bearing": False, "u_value_W_m2K": 0.25, "note": "Façade – north",
             "count": 3, "ratio": 0.5, "nmb_type": None}
    for folder in ("elements", "slabs"):
        for oebf_id in model.get(folder, []):
            path = bundle / folder / f"{oebf_id}.json"
            data = json.loads(path.read_text())
            data["properties"] = {**data.get("properties", {}), **extra}
            path.write_text(json.dumps(data))
    (bundle / "ifc").mkdir(exist_ok=True)
    mapping = json.loads((EXAMPLES / "terraced-house.oebf" / "ifc" / "mapping.json").read_text())
    mapping["classes"] = {"IfcWall": "IfcWallStandardCase"}
    (bundle / "ifc" / "mapping.json").write_text(json.dumps(mapping))
    py, js = tmp_path / "py.ifc", tmp_path / "js.ifc"
    export_ifc(bundle, py)
    run = subprocess.run(["node", str(SCRIPT), str(bundle), str(js)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    ids = set(model.get("elements", [])) | set(model.get("slabs", []))
    js_f, py_f = ifcopenshell.open(str(js)), ifcopenshell.open(str(py))
    js_p, py_p = _psets_by_id(js_f, ids), _psets_by_id(py_f, ids)
    assert js_p.keys() == py_p.keys() == ids
    assert js_p == py_p
    covering = js_f.by_type("IfcCovering")[0]
    assert covering.PredefinedType == "MEMBRANE"
    sets = E.get_psets(covering)
    assert sets["Pset_CoveringCommon"]["FireRating"] == "REI 30"
    assert "LoadBearing" not in sets["Pset_CoveringCommon"]
    assert sets["OEBF_Properties"]["load_bearing"] is False
    assert sets["OEBF_Properties"]["note"] == "Façade – north"
    walls = js_f.by_type("IfcWallStandardCase")
    assert walls and "Pset_WallCommon" in E.get_psets(walls[0])


# --- Junctions, OEBF_Bundle, openings, objects and material names (#282) -------------------------------------------

def _value(v):
    return (v.is_a(), round(v.wrappedValue, 9) if isinstance(v.wrappedValue, float) else v.wrappedValue)


def _junction_sets(f):
    """{(OebfId, set name): {property: (IFC value type, value)}} for the OEBF_Junction_<id> sets."""
    out = {}
    for p in f.by_type("IfcProduct"):
        for rel in p.IsDefinedBy or ():
            pset = rel.RelatingPropertyDefinition
            if pset.is_a("IfcPropertySet") and pset.Name.startswith("OEBF_Junction_"):
                out[(E.get_pset(p, "OEBF_Element", "OebfId"), pset.Name)] = {q.Name: _value(q.NominalValue) for q in pset.HasProperties}
    return out


def test_browser_junction_sets_match_the_python_exporter(both_exports):
    """The same OEBF_Junction_<id> sets on the same members, with the same value types: LevelOffsetM is an IfcReal
    even when it is 0 (#282)."""
    bundle, py, js = both_exports
    js_j, py_j = _junction_sets(js), _junction_sets(py)
    assert js_j == py_j
    if bundle.name.startswith("nmb"):
        assert len(js_j) > 20
        assert any(props.get("LevelOffsetM") == ("IfcReal", 0.0) for props in js_j.values())


def test_browser_bundle_set_matches_the_python_exporter(both_exports):
    """The project's OEBF_Bundle holds the same JSON under the same keys (#282): details, grids, levels, elements,
    slabs, openings, paths, profiles with their SVG, and materials."""
    _, py, js = both_exports
    sets = [E.get_psets(f.by_type("IfcProject")[0])["OEBF_Bundle"] for f in (py, js)]
    py_b, js_b = ({k: json.loads(v) for k, v in s.items() if k != "id"} for s in sets)
    assert js_b.keys() == py_b.keys()
    assert {"Elements", "Paths", "Profiles", "Materials"} <= js_b.keys()
    assert js_b == py_b
    assert all(p["svg"] for p in js_b["Profiles"].values())


def _features(f):
    """{(OebfId, Instance): product} for the openings and the objects (doors, ties) in a file."""
    out = {}
    for p in f.by_type("IfcOpeningElement") + f.by_type("IfcDoor") + f.by_type("IfcWindow") + f.by_type("IfcMechanicalFastener"):
        out[(E.get_pset(p, "OEBF_Element", "OebfId"), E.get_pset(p, "OEBF_Element", "Instance"))] = p
    return out


def test_browser_openings_and_objects_match_the_python_exporter(both_exports):
    """Each wall and slab opening and each object instance: the same class, predefined type, name, host, filling,
    volume and extent (#282)."""
    bundle, py, js = both_exports
    js_f, py_f = _features(js), _features(py)
    assert js_f.keys() == py_f.keys()
    assert js_f
    for key, pp in py_f.items():
        jp = js_f[key]
        assert (jp.is_a(), getattr(jp, "PredefinedType", None), jp.Name) == (pp.is_a(), getattr(pp, "PredefinedType", None), pp.Name)
        assert _volume(jp) == pytest.approx(_volume(pp), rel=1e-5)
        (vj, _), (vp, _) = _verts(jp), _verts(pp)
        assert vj.min(axis=0) == pytest.approx(vp.min(axis=0), abs=1e-5)
        assert vj.max(axis=0) == pytest.approx(vp.max(axis=0), abs=1e-5)
        if jp.is_a("IfcOpeningElement"):
            host = lambda p: E.get_pset(p.VoidsElements[0].RelatingBuildingElement, "OEBF_Element", "OebfId")
            assert host(jp) == host(pp)
            assert not jp.ContainedInStructure
    fills = lambda f: sorted((r.RelatingOpeningElement.Name, r.RelatedBuildingElement.Name) for r in f.by_type("IfcRelFillsElement"))
    assert fills(js) == fills(py)
    if bundle.name.startswith("terraced"):
        assert fills(js) and len(js.by_type("IfcMechanicalFastener")) == 24
        tie = js.by_type("IfcMechanicalFastener")[0]
        assert E.get_material(tie).is_a("IfcMaterialConstituentSet")


def test_browser_material_names_follow_the_mapping_as_the_python_exporter(tmp_path):
    """ifc/mapping.json's materials rename the IfcMaterials of wall layers, slabs and object parts in both exporters;
    a material it does not name keeps its library name (#282)."""
    bundle = tmp_path / "t.oebf"
    shutil.copytree(EXAMPLES / "terraced-house.oebf", bundle)
    mapping_path = bundle / "ifc" / "mapping.json"
    mapping = json.loads(mapping_path.read_text())
    library = json.loads((bundle / "materials" / "library.json").read_text())["materials"]
    used = {m["id"] for m in library}
    renames = {mid: f"Mapped {mid} – \u00e9" for mid in sorted(used)[:3]} | {"mat-stainless-steel": "Steel, A4 stainless"}
    mapping["materials"] = renames
    mapping_path.write_text(json.dumps(mapping))
    py, js = tmp_path / "py.ifc", tmp_path / "js.ifc"
    export_ifc(bundle, py)
    run = subprocess.run(["node", str(SCRIPT), str(bundle), str(js)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    names = lambda f: Counter(m.Name for m in ifcopenshell.open(str(f)).by_type("IfcMaterial"))
    js_n, py_n = names(js), names(py)
    assert set(js_n) == set(py_n)
    assert "Steel, A4 stainless" in js_n
    assert any(n.startswith("Mapped ") for n in js_n)
