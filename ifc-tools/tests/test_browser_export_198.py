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


# --- Start and end offsets, region sections and ifc_material_name (#315) -------------------------------------------

def _export_both(bundle, out):
    """(Python IFC, browser IFC) of a bundle, both opened."""
    py, js = out / "py.ifc", out / "js.ifc"
    export_ifc(bundle, py)
    run = subprocess.run(["node", str(SCRIPT), str(bundle), str(js)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    return ifcopenshell.open(str(py)), ifcopenshell.open(str(js))


def _same_solid(jp, pp):
    assert _volume(jp) == pytest.approx(_volume(pp), rel=1e-5)
    (vj, _), (vp, _) = _verts(jp), _verts(pp)
    assert vj.min(axis=0) == pytest.approx(vp.min(axis=0), abs=1e-5)
    assert vj.max(axis=0) == pytest.approx(vp.max(axis=0), abs=1e-5)


def _edit(path, **changes):
    path.write_text(json.dumps({**json.loads(path.read_text()), **changes}))


OFFSET_CASES = {
    "straight, trimmed": ([{"type": "line", "start": _p(0, 0), "end": _p(4, 0)}], 0.5, 0.25),
    "straight, extended": ([{"type": "line", "start": _p(0, 0), "end": _p(4, 0)}], -0.3, -0.6),
    "sloping straight": ([{"type": "line", "start": _p(0, 0, 0.0), "end": _p(4, 0, 1.0)}], 0.4, -0.2),
    "L, first leg swallowed": (_legs((0, 0, 0)), 4.5, 0.5),
    "L, extended": (_legs((0, 0, 0)), -0.5, -0.4),
    "arc, trimmed": ([ARC], 0.6, 0.3),
    "arc, extended": ([ARC], -0.5, -0.5),
    "clockwise arc, trimmed and extended": ([{**ARC, "start": ARC["end"], "end": ARC["start"]}], 0.7, -0.4),
}


@pytest.mark.parametrize("case", OFFSET_CASES)
def test_browser_start_and_end_offsets_match_the_python_exporter(tmp_path, case):
    """start_offset / end_offset trim the path (negative extends it along the end tangent) in both exporters (#315)."""
    segments, start, end = OFFSET_CASES[case]
    (tmp_path / "b").mkdir()
    bundle = _bundle(tmp_path / "b", segments, origin_x=0.15)
    _edit(bundle / "elements" / "wall-a.json", start_offset=start, end_offset=end)
    py, js = _export_both(bundle, tmp_path)
    jw, pw = js.by_type("IfcWall")[0], py.by_type("IfcWall")[0]
    _same_solid(jw, pw)
    plain = tmp_path / "plain"
    plain.mkdir()
    export_ifc(_bundle(plain, segments, origin_x=0.15), plain / "py.ifc")
    assert _volume(pw) != pytest.approx(_volume(ifcopenshell.open(str(plain / "py.ifc")).by_type("IfcWall")[0]), rel=1e-3)


def _elements_by_id(f):
    return {E.get_pset(p, "OEBF_Element", "OebfId"): p for p in f.by_type("IfcElement")
            if not p.is_a("IfcOpeningElement") and not p.is_a("IfcBuildingElementPart") and p.Representation}


def test_browser_element_solids_match_the_python_exporter_in_the_nmb_bundle(both_exports):
    """Every element of the example bundles, NMB's walls with their start and end offsets and its columns among them:
    the same class, volume and extent from both exporters (#315)."""
    bundle, py, js = both_exports
    model = json.loads((bundle / "model.json").read_text())
    js_e, py_e = _elements_by_id(js), _elements_by_id(py)
    ids = set(model["elements"])
    assert ids <= js_e.keys() and ids <= py_e.keys()
    for oebf_id in sorted(ids):
        assert js_e[oebf_id].is_a() == py_e[oebf_id].is_a(), oebf_id
        _same_solid(js_e[oebf_id], py_e[oebf_id])
    if bundle.name.startswith("nmb"):
        assert sum(1 for i in ids if js_e[i].is_a("IfcColumn")) >= 8


def _section_bundle(tmp_path, segments, ifc_type, regions):
    b = tmp_path / "s.oebf"
    for sub in ("elements", "paths", "profiles", "materials"):
        (b / sub).mkdir(parents=True)
    write = lambda rel, doc: (b / rel).write_text(json.dumps(doc))
    write("manifest.json", {"project_name": "Sections"})
    write("model.json", {"elements": ["member-a"], "slabs": []})
    write("materials/library.json", {"materials": [
        {"id": "mat-steel", "type": "Material", "name": "Steel", "category": "metal", "colour_hex": "#888888"},
        {"id": "mat-fire", "type": "Material", "name": "Fire board", "category": "board", "colour_hex": "#cccccc",
         "ifc_material_name": "Fire board (IFC)"}]})
    write("elements/member-a.json", {"id": "member-a", "type": "Element", "description": "Member A", "ifc_type": ifc_type,
                                     "path_id": "path-a", "profile_id": "profile-a", "cap_start": "flat", "cap_end": "flat"})
    write("paths/path-a.json", {"id": "path-a", "type": "Path", "closed": False, "segments": segments})
    write("profiles/profile-a.json", {"id": "profile-a", "type": "Profile", "width": 0.3, "origin": {"x": 0.0, "y": 0.0},
                                      "assembly": regions})
    return b


def _rect(name, material_id, x0, y0, x1, y1):
    layer = {"type": "region", "name": name, "function": "structure",
             "vertices": [{"x": x0, "y": y0}, {"x": x1, "y": y0}, {"x": x1, "y": y1}, {"x": x0, "y": y1}]}
    return {**layer, "material_id": material_id} if material_id else layer


SECTION = [_rect("Steel core", "mat-steel", -0.1, 0.0, 0.1, 0.2),
           _rect("Fire board, left", "mat-fire", -0.12, 0.0, -0.1, 0.2),
           _rect("Packer", None, 0.1, 0.05, 0.13, 0.15)]

SECTION_CASES = {
    "column on a vertical path": ("IfcColumn", [{"type": "line", "start": _p(1, 2, 0.0), "end": _p(1, 2, 3.0)}]),
    "beam on a level L": ("IfcBeam", _legs((2.5, 2.5, 2.5))),
    "beam on an arc": ("IfcBeam", [ARC]),
    "sloping rafter": ("IfcMember", [{"type": "line", "start": _p(0, 0, 2.5), "end": _p(3, 1, 4.0)}]),
}


def _profile_set(product):
    usage = E.get_material(product, should_skip_usage=False)
    assert usage is not None and usage.is_a("IfcMaterialProfileSetUsage")
    return usage.ForProfileSet.Name, [(p.Name, p.Material.Name) for p in usage.ForProfileSet.MaterialProfiles]


@pytest.mark.parametrize("case", SECTION_CASES)
def test_browser_region_sections_match_the_python_exporter(tmp_path, case):
    """A column or beam whose profile has regions and no bands: one solid per region and run, and an
    IfcMaterialProfileSet of the regions with a material, in both exporters (#315)."""
    ifc_type, segments = SECTION_CASES[case]
    py, js = _export_both(_section_bundle(tmp_path, segments, ifc_type, SECTION), tmp_path)
    (jp,), (pp,) = js.by_type(ifc_type), py.by_type(ifc_type)
    assert not js.by_type("IfcWall")
    _same_solid(jp, pp)
    assert len(jp.Representation.Representations[0].Items) == len(pp.Representation.Representations[0].Items)
    assert _profile_set(jp) == _profile_set(pp) == ("Member A", [("Steel core", "Steel"), ("Fire board, left", "Fire board (IFC)")])
    assert not js.by_type("IfcMaterialLayerSet")


def test_browser_region_section_with_offsets_matches_the_python_exporter(tmp_path):
    bundle = _section_bundle(tmp_path, _legs((2.5, 2.5, 2.5)), "IfcBeam", SECTION)
    _edit(bundle / "elements" / "member-a.json", start_offset=0.5, end_offset=-0.4)
    py, js = _export_both(bundle, tmp_path)
    _same_solid(js.by_type("IfcBeam")[0], py.by_type("IfcBeam")[0])


def test_ifc_material_name_comes_between_the_mapping_and_the_library_name(tmp_path):
    """Both exporters name an IfcMaterial by the mapping, else the library's ifc_material_name, else its name (#315)."""
    (tmp_path / "b").mkdir()
    bundle = _bundle(tmp_path / "b", [{"type": "line", "start": _p(0, 0), "end": _p(4, 0)}])
    lib_path = bundle / "materials" / "library.json"
    lib = json.loads(lib_path.read_text())
    for m in lib["materials"]:
        if m["id"] in ("mat-brick", "mat-pir"):
            m["ifc_material_name"] = f"{m['name']} (IFC)"
    lib_path.write_text(json.dumps(lib))
    (bundle / "ifc").mkdir()
    (bundle / "ifc" / "mapping.json").write_text(json.dumps({"materials": {"mat-pir": "PIR board, mapped"}}))
    py, js = _export_both(bundle, tmp_path)
    names = lambda f: {m.Name for m in f.by_type("IfcMaterial")}
    assert names(js) == names(py) == {"Brick (IFC)", "PIR board, mapped", "Block"}


# --- Spaces (#302, #339) ------------------------------------------------------------------------------------------

def _spaces(f):
    """{OebfId: IfcSpace}."""
    out = {E.get_pset(s, "OEBF_Element", "OebfId"): s for s in f.by_type("IfcSpace")}
    assert len(out) == len(f.by_type("IfcSpace"))
    return out


def _quantities(space):
    """{quantity name: (IFC class, value)} of Qto_SpaceBaseQuantities, empty without one."""
    for rel in space.IsDefinedBy or ():
        qto = rel.RelatingPropertyDefinition
        if qto.Name == "Qto_SpaceBaseQuantities":
            return {q.Name: (q.is_a(), q[3]) for q in qto.Quantities}
    return {}


def _same_spaces(js, py):
    """The same IfcSpaces from both exporters; returns {OebfId: browser IfcSpace}."""
    js_s, py_s = _spaces(js), _spaces(py)
    assert js_s.keys() == py_s.keys()
    for oebf_id, ps in py_s.items():
        s = js_s[oebf_id]
        assert (s.Name, s.LongName) == (ps.Name, ps.LongName)
        for f, space in ((js, s), (py, ps)):
            assert E.get_aggregate(space).is_a("IfcBuildingStorey")
            assert not [r for r in f.by_type("IfcRelContainedInSpatialStructure") if space in r.RelatedElements]
        assert E.get_aggregate(s).Name == E.get_aggregate(ps).Name
        jq, pq = _quantities(s), _quantities(ps)
        assert jq.keys() == pq.keys()
        for name, (cls, value) in pq.items():
            assert jq[name][0] == cls
            assert jq[name][1] == pytest.approx(value, abs=1e-6)
        assert (s.Representation is None) == (ps.Representation is None)
        if ps.Representation is not None:
            _same_solid(s, ps)
    # the property sets, value types and values: OEBF_Element and OEBF_Properties
    assert _psets_by_id(js, js_s.keys()) == _psets_by_id(py, py_s.keys())
    return js_s


def test_browser_spaces_match_the_python_exporter(both_exports):
    bundle, py, js = both_exports
    spaces = _same_spaces(js, py)
    assert set(spaces) == ({"space-living-gf"} if bundle.name.startswith("terraced") else set())


def test_browser_spaces_with_no_number_and_no_enclosure_match(tmp_path):
    """A second room with a non-ASCII name and no number, and one the walls do not enclose (no body or quantities)."""
    bundle = tmp_path / "t.oebf"
    shutil.copytree(EXAMPLES / "terraced-house.oebf", bundle)
    living = json.loads((bundle / "spaces" / "space-living-gf.json").read_text())
    extra = {"space-study": ("Bureau – séjour", {"x": 1.2, "y": 1.5}, {"occupancy": "Étude", "seats": 2}),
             "space-outside": ("Garden", {"x": 20.0, "y": 4.25}, {"occupancy": "None"})}
    for space_id, (name, seed, props) in extra.items():
        doc = {**living, "id": space_id, "name": name, "seed": seed, "properties": props}
        (bundle / "spaces" / f"{space_id}.json").write_text(json.dumps(doc))
    model = json.loads((bundle / "model.json").read_text())
    _edit(bundle / "model.json", spaces=model["spaces"] + list(extra))
    py, js = _export_both(bundle, tmp_path)
    spaces = _same_spaces(js, py)
    assert set(spaces) == {"space-living-gf", *extra}
    assert spaces["space-study"].Name == "Bureau – séjour" and spaces["space-study"].LongName is None
    assert _quantities(spaces["space-study"]) and spaces["space-study"].Representation is not None
    assert spaces["space-outside"].Representation is None and not _quantities(spaces["space-outside"])
