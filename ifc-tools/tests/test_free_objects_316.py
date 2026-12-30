"""Free-standing objects (#316): an Object with a position instead of a host wall. Validation, query, IFC export, and
the IFC import of stairs, ramps, railings and furniture as free-standing Objects with a box Symbol of their size."""

import json
import math
import shutil
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.geometry
import ifcopenshell.util.element as el
import ifcopenshell.util.placement as placement
import numpy as np
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import free_box, import_ifc
from oebf.query import run_query
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _extrusion, _product, _rect
from test_ifc_import_shapes import _file

TH = Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf"


def _errors(bundle):
    return [p for p in validate_bundle(bundle) if getattr(p, "severity", "error") == "error"]


def _with_free_table(tmp_path, **extra):
    """The terraced house with a free-standing table: a 1.2 x 0.6 x 0.75 m box at (2, 3, 0.1), turned 30 degrees."""
    bundle = tmp_path / "b.oebf"
    shutil.copytree(TH, bundle)
    (bundle / "symbols" / "symbol-table.json").write_text(json.dumps({
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/symbol.schema.json", "id": "symbol-table", "type": "Symbol", "description": "Table",
        "ifc_type": "IfcFurniture", "geometry_definition": "box",
        "parameters": {"width_m": 1.2, "depth_m": 0.6, "height_m": 0.75}}, indent=2))
    obj = {"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json", "id": "object-table", "type": "Object", "description": "Table",
           "ifc_type": "IfcFurniture", "symbol_id": "symbol-table", "position": {"x": 2.0, "y": 3.0, "z": 0.1},
           "rotation_deg": 30, "parent_group_id": "storey-gf", **extra}
    (bundle / "objects" / "object-table.json").write_text(json.dumps(obj, indent=2))
    model = json.loads((bundle / "model.json").read_text())
    model["objects"].append("object-table")
    (bundle / "model.json").write_text(json.dumps(model, indent=2))
    return bundle


# ── validation and query ─────────────────────────────────────────────────────

def test_a_free_object_validates_with_no_host_or_path(tmp_path):
    assert _errors(_with_free_table(tmp_path)) == []


def test_a_hosted_object_still_needs_its_host_and_path(tmp_path):
    bundle = _with_free_table(tmp_path)
    door = bundle / "objects" / "object-door-south-gf.json"
    doc = json.loads(door.read_text())
    doc["host_element_id"], doc["path_id"] = "element-nowhere", "path-nowhere"
    door.write_text(json.dumps(doc))
    codes = {(p.code, p.path) for p in _errors(bundle)}
    assert ("element-missing", "objects/object-door-south-gf.json") in codes
    assert ("path-missing", "objects/object-door-south-gf.json") in codes
    assert not [p for p in _errors(bundle) if p.path == "objects/object-table.json"]


def test_a_free_object_may_not_name_a_host(tmp_path):
    bundle = _with_free_table(tmp_path, host_element_id="element-wall-south-gf")
    assert any(p.path == "objects/object-table.json" for p in _errors(bundle))


def test_query_gives_a_free_object_its_position(tmp_path):
    bundle = _with_free_table(tmp_path)
    rows = run_query(bundle, "SELECT x, y, z, count, storey_id FROM objects WHERE id = 'object-table'")["rows"]
    assert rows == [[2.0, 3.0, 0.1, 1, "storey-gf"]] or rows == [(2.0, 3.0, 0.1, 1, "storey-gf")]


# ── IFC export ───────────────────────────────────────────────────────────────

def _by_oebf_id(ifc, oebf_id):
    return [p for p in ifc.by_type("IfcProduct")
            if (el.get_psets(p).get("OEBF_Element") or {}).get("OebfId") == oebf_id]


def test_a_free_object_exports_at_its_position_turned_by_its_rotation(tmp_path):
    bundle = _with_free_table(tmp_path)
    export_ifc(bundle, tmp_path / "o.ifc")
    ifc = ifcopenshell.open(str(tmp_path / "o.ifc"))
    (table,) = _by_oebf_id(ifc, "object-table")
    assert table.is_a("IfcFurniture") and table.Name == "Table"
    m = placement.get_local_placement(table.ObjectPlacement)
    assert np.allclose(m[:3, 3], [2.0, 3.0, 0.1])
    assert np.allclose(m[:2, 0], [math.cos(math.radians(30)), math.sin(math.radians(30))])
    box = table.Representation.Representations[0].Items[0]
    assert (box.SweptArea.XDim, box.SweptArea.YDim, box.Depth) == (1.2, 0.6, 0.75)
    assert el.get_container(table).is_a("IfcBuildingStorey")


def test_a_free_object_array_repeats_along_its_turned_width_and_up(tmp_path):
    bundle = _with_free_table(tmp_path, array={"count_along": 3, "spacing_along_m": 1.5, "count_up": 2, "spacing_up_m": 1.0})
    export_ifc(bundle, tmp_path / "o.ifc")
    ifc = ifcopenshell.open(str(tmp_path / "o.ifc"))
    tables = _by_oebf_id(ifc, "object-table")
    assert len(tables) == 6
    c, s = math.cos(math.radians(30)), math.sin(math.radians(30))
    got = sorted(tuple(np.round(placement.get_local_placement(t.ObjectPlacement)[:3, 3], 6)) for t in tables)
    want = sorted(tuple(np.round([2.0 + c * 1.5 * i, 3.0 + s * 1.5 * i, 0.1 + j], 6)) for i in range(3) for j in range(2))
    assert got == want


# ── IFC import ───────────────────────────────────────────────────────────────

def _place(ifc, product, at, turn_deg):
    r = math.radians(turn_deg)
    m = np.eye(4)
    m[:2, :2] = [[math.cos(r), -math.sin(r)], [math.sin(r), math.cos(r)]]
    m[:3, 3] = at
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=product, matrix=m, is_si=True)


def _import(ifc, tmp_path):
    src = tmp_path / "in.ifc"
    ifc.write(str(src))
    out = tmp_path / "out.oebf"
    return import_ifc(src, out).to_dict(), out


def test_free_box_in_a_turned_frame():
    pts = [(0, 0, 0), (1, 1, 0), (0, 2, 0), (-1, 1, 2)]   # a 45-degree square on its corner, 2 m high
    position, w, d, h = free_box(pts, 45)
    assert math.isclose(w, math.sqrt(2)) and math.isclose(d, math.sqrt(2)) and math.isclose(h, 2)
    assert position == {"x": 0.0, "y": 1.0, "z": 0.0}


def test_stairs_railings_and_furniture_import_as_free_standing_objects(tmp_path, capsys):
    ifc, context, _, storey = _file()
    flight = _product(ifc, storey, context, "IfcStairFlight", [_extrusion(ifc, _rect(ifc, 1.0, 3.0), 2.7)], "Flight")
    _place(ifc, flight, (5.0, 2.0, 0.0), 90)
    railing = _product(ifc, storey, context, "IfcRailing", [_extrusion(ifc, _rect(ifc, 2.0, 0.05, (1.0, 0)), 1.1)], "Rail")
    _place(ifc, railing, (0.0, 0.0, 1.0), 45)
    table = _product(ifc, storey, context, "IfcFurniture", [_extrusion(ifc, _rect(ifc, 1.2, 0.6, (1.0, 1.0)), 0.75)], "Table")
    table.PredefinedType = "TABLE"
    chair_a = _product(ifc, storey, context, "IfcFurniture", [_extrusion(ifc, _rect(ifc, 0.5, 0.5), 0.9)], "Chair A")
    chair_b = _product(ifc, storey, context, "IfcFurniture", [_extrusion(ifc, _rect(ifc, 0.5, 0.5), 0.9)], "Chair B")
    _place(ifc, chair_b, (3.0, 0.0, 0.0), 0)
    report, out = _import(ifc, tmp_path)

    classes = {c["ifc_class"]: c for c in report["classes"]}
    assert classes["IfcStairFlight"]["imported"] == {"object": 1}
    assert classes["IfcRailing"]["imported"] == {"object": 1}
    assert classes["IfcFurniture"]["imported"] == {"object": 3}
    assert list((out / "elements").glob("*.json")) == []
    model = json.loads((out / "model.json").read_text())
    objs = {o["description"]: o for o in (json.loads((out / "objects" / f"{i}.json").read_text()) for i in model["objects"])}
    assert set(objs) == {"Flight", "Rail", "Table", "Chair A", "Chair B"}
    storey_children = model["hierarchy"]["children"][0]["children"][0]["children"][0]["children"]
    assert set(storey_children) == set(model["objects"])

    f = objs["Flight"]
    assert f["ifc_type"] == "IfcStairFlight" and f["rotation_deg"] == 90.0
    assert f["position"] == {"x": 5.0, "y": 2.0, "z": 0.0}
    assert "host_element_id" not in f and "path_id" not in f and "base_height_m" not in f
    assert f["provenance"]["global_id"] == flight.GlobalId and f["provenance"]["ifc_class"] == "IfcStairFlight"
    assert f["properties"]["imported_from_ifc"] is True
    assert f["parent_group_id"] == model["storeys"][0]
    sym = json.loads((out / "symbols" / f"{f['symbol_id']}.json").read_text())
    assert f["symbol_id"] == "symbol-imported-stair-flight-1000x3000x2700"
    assert sym["geometry_definition"] == "box" and sym["ifc_type"] == "IfcStairFlight"
    assert sym["parameters"] == {"width_m": 1.0, "depth_m": 3.0, "height_m": 2.7}

    r = objs["Rail"]
    assert r["rotation_deg"] == 45.0
    assert r["position"]["z"] == 1.0
    assert math.isclose(r["position"]["x"], math.cos(math.pi / 4), abs_tol=1e-4)
    assert math.isclose(r["position"]["y"], math.sin(math.pi / 4), abs_tol=1e-4)
    assert json.loads((out / "symbols" / f"{r['symbol_id']}.json").read_text())["parameters"] == {
        "width_m": 2.0, "depth_m": 0.05, "height_m": 1.1}

    t = objs["Table"]
    assert t["position"] == {"x": 1.0, "y": 1.0, "z": 0.0} and t["rotation_deg"] == 0.0
    tsym = json.loads((out / "symbols" / f"{t['symbol_id']}.json").read_text())
    assert t["symbol_id"] == "symbol-imported-furniture-1200x600x750" and tsym["ifc_predefined_type"] == "TABLE"

    # two chairs of one size share one symbol
    assert objs["Chair A"]["symbol_id"] == objs["Chair B"]["symbol_id"]
    assert len(list((out / "symbols").glob("*.json"))) == 4
    assert _errors(out) == []
    assert "Warning" not in capsys.readouterr().out


def test_an_exported_free_object_round_trips_with_its_id_position_and_rotation(tmp_path):
    bundle = _with_free_table(tmp_path, array={"count_along": 2, "spacing_along_m": 1.5})
    export_ifc(bundle, tmp_path / "o.ifc")
    out = tmp_path / "back.oebf"
    report = import_ifc(tmp_path / "o.ifc", out).to_dict()
    obj = json.loads((out / "objects" / "object-table.json").read_text())
    assert obj["position"] == {"x": 2.0, "y": 3.0, "z": 0.1}
    assert obj["rotation_deg"] == 30.0
    sym = json.loads((out / "symbols" / f"{obj['symbol_id']}.json").read_text())
    assert sym["parameters"] == {"width_m": 1.2, "depth_m": 0.6, "height_m": 0.75}
    assert obj["symbol_id"] == "symbol-table" and obj["array"] == {"count_along": 2, "spacing_along_m": 1.5}
    # the second instance of the array is folded into the object (#349), not imported as one of its own
    furniture = {c["ifc_class"]: c for c in report["classes"]}["IfcFurniture"]
    assert furniture["imported"] == {"object": 1} and furniture["folded"] == 1
    assert not (out / "objects" / "object-table-2.json").exists()
    assert not [p for p in _errors(out) if p.path.startswith("objects/") or p.path.startswith("symbols/")]


def test_a_void_in_furniture_is_folded_into_its_free_standing_object(tmp_path):
    import ifcopenshell.api.feature
    ifc, context, _, storey = _file()
    worktop = _product(ifc, storey, context, "IfcFurniture", [_extrusion(ifc, _rect(ifc, 2.0, 0.6), 0.9)], "Worktop")
    hole = _product(ifc, storey, context, "IfcOpeningElement", [_extrusion(ifc, _rect(ifc, 0.5, 0.4), 0.9)], "Sink hole")
    ifcopenshell.api.feature.add_feature(ifc, feature=hole, element=worktop)
    report, out = _import(ifc, tmp_path)
    entry = next(p for p in report["products"] if p["ifc_class"] == "IfcOpeningElement")
    assert entry["outcome"] == "folded" and "free-standing object" in entry["into"]
    assert not list((out / "openings").glob("*.json"))
    assert _errors(out) == []
