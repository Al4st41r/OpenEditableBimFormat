"""A new opening, door or window on a wall kept from the first IFC file is measured along the kept path (#388).

The cases of fixtures/geo/merge-remeasure.json are shared with the browser importer. The end-to-end checks work out
world positions from the merged bundle's own paths, not with the code under test."""

import copy
import json
import math
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.root
import pytest

from oebf.georeference import write_georeference
from oebf.ifc_importer import import_ifc
from oebf.ifc_merge import merge_bundle
from oebf.path_remeasure import remeasure

from test_ifc_import_gaps import _extrusion, _place, _product, _rect
from test_ifc_import_shapes import _file
from test_ifc_merge_327 import _errors, _storey
from test_ifc_merge_move_360 import GEO_A, GEO_B, _bundle, _docs, _import_cli, _json, _line_path, local_to_map

SHARED = json.loads((Path(__file__).resolve().parents[2] / "fixtures" / "geo" / "merge-remeasure.json").read_text())
WALL_GID = "1wAllSharedGlobalId388"
STOREY_GID = "3sToreyGlobalIdShare38"


@pytest.mark.parametrize("case", SHARED["cases"], ids=lambda c: c["name"])
def test_shared_cases(case):
    given = copy.deepcopy(case)
    found = remeasure(case["folder"], case["in"], case["from"], case["to"])
    assert case == given   # nothing is changed
    if case["out"] is None:
        assert found is None
        return
    doc, beyond = found
    assert beyond is case["beyond"]
    assert set(doc) == set(case["out"])
    for key, want in case["out"].items():
        assert doc[key] == (want if isinstance(want, str) else pytest.approx(want, abs=1e-4)), key
    assert "-0.0," not in json.dumps(doc) + ","


def test_a_malformed_segment_cannot_be_measured_along():
    good = _line_path("p", (0, 0, 0), (5, 0, 0))
    bad = {"segments": good["segments"] + [{"type": "line", "start": {"x": 5, "y": 0, "z": 0}}]}
    doc = {"path_position": 1.0, "width_m": 1.0}
    assert remeasure("openings", doc, good, bad) is None
    assert remeasure("openings", doc, bad, good) is None
    assert remeasure("openings", doc, good, None) is None


# ── end to end ───────────────────────────────────────────────────────────────

def _model_file(path, length, start=0.0, reverse=False, windows=(), doors=(), georef=None, turn=0.0,
                at=(0.0, 0.0, 0.0), elevation=0.0):
    """A file with the shared wall from x = `start` over `length` (run from its far end when `reverse`), windows in
    openings and doors in none, each (x, width) in the building's frame; the whole placed by `turn` and `at`."""
    ifc, context, _, ground = _file()
    ground.Name, ground.GlobalId = "G", STOREY_GID
    r = math.radians(turn)

    def placement(z=0.0):
        return ifc.create_entity("IfcLocalPlacement", RelativePlacement=_place(
            ifc, (at[0], at[1], at[2] + z), axis=(0, 0, 1), ref=(math.cos(r), math.sin(r), 0)))

    ground.ObjectPlacement, ground.Elevation = placement(elevation), elevation + at[2]
    origin, ref = ((start + length, 0, 0), (-1, 0, 0)) if reverse else ((start, 0, 0), (1, 0, 0))
    wall = _product(ifc, ground, context, "IfcWall", [_extrusion(
        ifc, _rect(ifc, length, 0.3, (length / 2, 0)), 2.7, _place(ifc, origin, axis=(0, 0, 1), ref=ref))], "shared wall")
    wall.GlobalId = WALL_GID
    placed = [wall]
    for x, width in windows:
        hole = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement", name="hole")
        body = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                                 RepresentationType="SweptSolid", Items=[_extrusion(
                                     ifc, _rect(ifc, width, 0.4, (x + width / 2, 0)), 1.2, _place(ifc, (0, 0, 0.9)))])
        hole.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[body])
        ifc.create_entity("IfcRelVoidsElement", GlobalId=ifcopenshell.guid.new(), RelatingBuildingElement=wall,
                          RelatedOpeningElement=hole)
        window = _product(ifc, ground, context, "IfcWindow", [_extrusion(
            ifc, _rect(ifc, width, 0.05, (x + width / 2, 0)), 1.2, _place(ifc, (0, 0, 0.9)))], "window")
        ifc.create_entity("IfcRelFillsElement", GlobalId=ifcopenshell.guid.new(), RelatingOpeningElement=hole,
                          RelatedBuildingElement=window)
        placed += [hole, window]
    for x, width in doors:
        placed.append(_product(ifc, ground, context, "IfcDoor", [_extrusion(
            ifc, _rect(ifc, width, 0.05, (x + width / 2, 0)), 2.1)], "door"))
    for product in placed:
        product.ObjectPlacement = placement()
    if georef:
        write_georeference(ifc, georef, context, ifc.by_type("IfcSite")[0])
    ifc.write(str(path))
    return path


def _kept_wall(out):
    (wall,) = _docs(out, "elements").values()
    seg, = _json(out / "paths" / f"{wall['path_id']}.json")["segments"]
    return wall, tuple(seg["start"][k] for k in "xyz"), tuple(seg["end"][k] for k in "xyz")


def _along(out, s):
    _, a, b = _kept_wall(out)
    return tuple(p + s / math.dist(a, b) * (q - p) for p, q in zip(a, b))


def _check_on_the_kept_wall(out):
    """The window in its opening at x 3..4 and the door at x 1..1.9, in the first file's frame."""
    wall, start, end = _kept_wall(out)
    assert (start, end) == (pytest.approx((0, 0, 0), abs=1e-3), pytest.approx((5, 0, 0), abs=1e-3))
    assert [f.stem for f in (out / "paths").glob("*.json")] == [wall["path_id"]]   # no orphan, no -2 copy
    (opening,) = _docs(out, "openings").values()
    objects = {d["ifc_type"]: d for d in _docs(out, "objects").values()}
    for doc in (opening, *objects.values()):
        assert (doc["path_id"], doc["host_element_id"]) == (wall["path_id"], wall["id"])
    assert _along(out, opening["path_position"] + opening["width_m"] / 2) == pytest.approx((3.5, 0, 0), abs=1e-3)
    assert opening["sill_height_m"] == pytest.approx(0.9, abs=1e-3)
    assert objects["IfcWindow"]["opening_id"] == opening["id"]
    assert _along(out, objects["IfcWindow"]["path_position"]) == pytest.approx((3.5, 0, 0), abs=1e-3)
    assert _along(out, objects["IfcDoor"]["path_position"]) == pytest.approx((1.45, 0, 0), abs=1e-3)
    assert objects["IfcDoor"]["base_height_m"] == pytest.approx(0.0, abs=1e-3)
    assert _errors(out) == []


def test_a_storey_matched_by_global_id_keeps_the_first_level(tmp_path):
    a = _model_file(tmp_path / "a.ifc", 5.0, elevation=3.0)
    b = _model_file(tmp_path / "b.ifc", 5.0, elevation=3.5)
    out = tmp_path / "out.oebf"
    _import_cli(a, b, "-o", out)
    model = _json(out / "model.json")
    (storey,) = model["storeys"]
    nodes = [model["hierarchy"]]
    for node in nodes:
        nodes += [c for c in node.get("children", []) if isinstance(c, dict)]
    (node,) = [n for n in nodes if n["type"] == "Storey"]
    assert node["elevation"] == _json(out / "groups" / f"{storey}.json")["z_m"] == pytest.approx(3.0)


def test_openings_and_doors_of_a_reversed_wall_are_measured_along_the_kept_path(tmp_path):
    a = _model_file(tmp_path / "a.ifc", 5.0)
    b = _model_file(tmp_path / "b.ifc", 5.0, start=1.0, reverse=True, windows=[(3.0, 1.0)], doors=[(1.0, 0.9)])
    alone = tmp_path / "alone.oebf"
    import_ifc(b, alone)
    assert _kept_wall(alone)[1] == pytest.approx((6, 0, 0))   # the later wall does start elsewhere and run back
    out = tmp_path / "out.oebf"
    result = _import_cli(a, b, "-o", out)
    assert "beyond" not in result.output and "cannot be measured" not in result.output
    _check_on_the_kept_wall(out)


def test_the_same_with_another_map_conversion(tmp_path):
    ca, cb = GEO_A["map_conversion"], GEO_B["map_conversion"]
    e, n, h = local_to_map(GEO_A, 0, 0, 0)
    a_axis, o_axis = cb["x_axis_abscissa"], cb["x_axis_ordinate"]
    de, dn = e - cb["eastings"], n - cb["northings"]
    turn = math.degrees(math.atan2(ca["x_axis_ordinate"], ca["x_axis_abscissa"]) - math.atan2(o_axis, a_axis))
    at = (a_axis * de + o_axis * dn, -o_axis * de + a_axis * dn, h - cb["orthogonal_height"])
    a = _model_file(tmp_path / "a.ifc", 5.0, georef=GEO_A)
    b = _model_file(tmp_path / "b.ifc", 5.0, start=1.0, reverse=True, windows=[(3.0, 1.0)], doors=[(1.0, 0.9)],
                    georef=GEO_B, turn=turn, at=at)
    out = tmp_path / "out.oebf"
    assert "was moved into the bundle's" in _import_cli(a, b, "-o", out).output
    _check_on_the_kept_wall(out)


def test_an_opening_beyond_the_kept_wall_is_written_with_one_warning(tmp_path):
    a = _model_file(tmp_path / "a.ifc", 3.0)
    b = _model_file(tmp_path / "b.ifc", 6.0, windows=[(4.0, 1.0)])
    out = tmp_path / "out.oebf"
    text = _import_cli(a, b, "-o", out).output
    wall = _kept_wall(out)[0]
    (opening,) = _docs(out, "openings").values()
    assert opening["path_position"] == pytest.approx(4.0, abs=1e-3) and opening["path_id"] == wall["path_id"]
    lines = [line for line in text.splitlines() if "beyond the end" in line]
    assert len(lines) == 1 and opening["id"] in lines[0] and wall["id"] in lines[0]   # not again for its window


def _element(eid, path_id, gid=None, file="a.ifc"):
    return {"id": eid, "type": "Element", "path_id": path_id,
            "provenance": {"file": file, **({"global_id": gid} if gid else {})}}


def _opening(oid, host, path_id):
    return {"id": oid, "type": "Opening", "host_element_id": host, "path_id": path_id, "path_position": 0.5,
            "width_m": 1.0, "height_m": 1.0, "sill_height_m": 0.9}


def test_another_element_on_the_later_path_keeps_it_under_its_new_id(tmp_path):
    dest = _bundle(tmp_path / "dest", {("elements", "w"): _element("w", "p", "g"),
                                       ("paths", "p"): _line_path("p", (0, 0, 0), (5, 0, 0))})
    src = _bundle(tmp_path / "src", {("elements", "w"): _element("w", "p", "g", "b.ifc"),
                                     ("elements", "other"): _element("other", "p", file="b.ifc"),
                                     ("paths", "p"): _line_path("p", (5, 0, 0), (0, 0, 0)),
                                     ("openings", "o"): _opening("o", "w", "p")},
                  {"elements": ["w", "other"], "openings": ["o"]})
    before = {f: f.read_bytes() for f in src.rglob("*.json")}
    merge_bundle(src, dest)
    assert {f: f.read_bytes() for f in src.rglob("*.json")} == before
    opening = _json(dest / "openings" / "o.json")
    assert (opening["path_id"], opening["host_element_id"], opening["path_position"]) == ("p", "w", 3.5)
    assert _json(dest / "elements" / "other.json")["path_id"] == "p-2"
    assert _json(dest / "paths" / "p.json")["segments"][0]["start"]["x"] == 0
    assert _json(dest / "paths" / "p-2.json")["segments"][0]["start"]["x"] == 5


def test_a_kept_wall_with_no_path_file_keeps_the_numbers_and_warns(tmp_path, capsys):
    dest = _bundle(tmp_path / "dest", {("elements", "w"): _element("w", "gone", "g")})
    src = _bundle(tmp_path / "src", {("elements", "w"): _element("w", "p", "g", "b.ifc"),
                                     ("paths", "p"): _line_path("p", (5, 0, 0), (0, 0, 0)),
                                     ("openings", "o"): _opening("o", "w", "p")}, {"openings": ["o"]})
    merge_bundle(src, dest)
    opening = _json(dest / "openings" / "o.json")
    assert (opening["path_id"], opening["path_position"]) == ("gone", 0.5)
    assert "o on wall w cannot be measured" in capsys.readouterr().out
    assert not (dest / "paths").exists() or not list((dest / "paths").glob("*.json"))
