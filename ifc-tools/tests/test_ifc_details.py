"""
test_ifc_details.py — the junction detail link survives IFC (issue #81, phase 5).

IFC has no junction or detail concept, so OEBF carries them in property sets:

  OEBF_Element            { OebfId }               on every exported element and slab
  OEBF_Junction_<id>      { JunctionId, Rule, Priority, Elements, DetailId, GridId,
                            AxisA, AxisB, LevelId, LevelOffsetM, Mirrored,
                            Override_<parameter> }  on each member element of a junction
  OEBF_Bundle (project)   { Details, Grids, Levels }  JSON text, so an import can restore them

Other IFC tools ignore these; OEBF restores them on import.
"""

import json
import pathlib
import shutil

import ifcopenshell
import ifcopenshell.util.element as ifc_element
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

REPO = pathlib.Path(__file__).parent.parent.parent
EXAMPLE = REPO / "example" / "terraced-house.oebf"
DETAIL = "detail-corner-cavity-butt"


@pytest.fixture
def bundle(tmp_path):
    dst = tmp_path / "src.oebf"
    shutil.copytree(EXAMPLE, dst)
    return dst


def export(bundle, tmp_path):
    out = tmp_path / "out.ifc"
    export_ifc(bundle, out)
    return ifcopenshell.open(str(out))


def by_name(model, name):
    return next(e for e in model.by_type("IfcWall") if (ifc_element.get_psets(e).get("OEBF_Element") or {}).get("OebfId") == name)


def psets(entity):
    return ifc_element.get_psets(entity)


def _no_provenance(doc):
    """An import records where each entity came from (#287); the example does not carry that."""
    return {k: v for k, v in doc.items() if k != "provenance"}


def load(p):
    return json.loads(pathlib.Path(p).read_text())


# ── export ───────────────────────────────────────────────────────────────────

def test_every_element_records_its_oebf_id(bundle, tmp_path):
    model = export(bundle, tmp_path)
    ids = {psets(e)["OEBF_Element"]["OebfId"] for e in list(model.by_type("IfcWall")) + list(model.by_type("IfcSlab"))}
    assert ids == {"element-wall-south-gf", "element-wall-north-gf", "element-wall-east-gf", "element-wall-west-gf", "slab-gf"}


def test_junction_pset_carries_rule_and_detail_reference(bundle, tmp_path):
    model = export(bundle, tmp_path)
    p = psets(by_name(model, "element-wall-east-gf"))["OEBF_Junction_junction-ne-corner"]
    assert p["JunctionId"] == "junction-ne-corner"
    assert p["Rule"] == "butt"
    assert p["DetailId"] == DETAIL
    assert p["Priority"] == "element-wall-east-gf"
    assert set(p["Elements"].split(",")) == {"element-wall-north-gf", "element-wall-east-gf"}


def test_junction_location_is_written_as_plain_properties(bundle, tmp_path):
    p = psets(by_name(export(bundle, tmp_path), "element-wall-north-gf"))["OEBF_Junction_junction-ne-corner"]
    assert (p["GridId"], p["AxisA"], p["AxisB"], p["LevelId"], p["LevelOffsetM"]) == ("grid-structural", "2", "B", "storey-gf", 0.0)


def test_overrides_and_the_mirror_flag_are_written(bundle, tmp_path):
    j = bundle / "junctions" / "junction-nw-corner.json"
    d = load(j); d["detail_mirrored"] = True; j.write_text(json.dumps(d))
    model = export(bundle, tmp_path)
    se = psets(by_name(model, "element-wall-east-gf"))["OEBF_Junction_junction-se-corner"]
    assert se["Override_cavity_closer_width_m"] == pytest.approx(0.075)
    assert psets(by_name(model, "element-wall-west-gf"))["OEBF_Junction_junction-nw-corner"]["Mirrored"] is True
    assert "Mirrored" not in psets(by_name(model, "element-wall-north-gf"))["OEBF_Junction_junction-ne-corner"]


def test_a_junction_with_no_detail_still_records_its_rule(bundle, tmp_path):
    p = psets(by_name(export(bundle, tmp_path), "element-wall-east-gf"))["OEBF_Junction_junction-ne-padstone"]
    assert p["Rule"] == "custom"
    assert "DetailId" not in p and "GridId" not in p


def test_an_element_in_two_junctions_carries_both_psets(bundle, tmp_path):
    names = set(psets(by_name(export(bundle, tmp_path), "element-wall-east-gf")))
    assert {"OEBF_Junction_junction-ne-corner", "OEBF_Junction_junction-se-corner", "OEBF_Junction_junction-ne-padstone"} <= names


def test_the_project_carries_details_grids_and_levels_as_json(bundle, tmp_path):
    model = export(bundle, tmp_path)
    p = psets(model.by_type("IfcProject")[0])["OEBF_Bundle"]
    assert json.loads(p["Details"])[DETAIL]["members"][0]["role"] == "through-wall"
    assert [g["id"] for g in json.loads(p["Grids"])] == ["grid-structural"]
    assert json.loads(p["Levels"]) == [{"id": "storey-gf", "elevation": 0.0, "name": "Ground Floor"}]


def test_levels_also_come_from_storey_groups(bundle, tmp_path):
    m = load(bundle / "model.json"); m.pop("hierarchy"); m["storeys"] = ["storey-gf"]
    (bundle / "model.json").write_text(json.dumps(m))
    (bundle / "groups").mkdir(exist_ok=True)
    (bundle / "groups" / "storey-gf.json").write_text(json.dumps({"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json", "id": "storey-gf", "type": "Group", "ifc_type": "IfcBuildingStorey", "description": "Ground", "name": "Ground", "z_m": 0}))
    p = psets(export(bundle, tmp_path).by_type("IfcProject")[0])["OEBF_Bundle"]
    assert json.loads(p["Levels"]) == [{"id": "storey-gf", "elevation": 0, "name": "Ground"}]


def test_a_bundle_with_no_details_gets_no_bundle_pset_entries_for_them(bundle, tmp_path):
    m = load(bundle / "model.json"); m["details"] = []
    (bundle / "model.json").write_text(json.dumps(m))
    p = psets(export(bundle, tmp_path).by_type("IfcProject")[0]).get("OEBF_Bundle", {})
    assert "Details" not in p


def test_a_junction_whose_elements_were_not_exported_is_skipped_quietly(bundle, tmp_path):
    m = load(bundle / "model.json"); m["elements"] = ["element-wall-south-gf"]
    (bundle / "model.json").write_text(json.dumps(m))
    model = export(bundle, tmp_path)
    assert "OEBF_Junction_junction-ne-corner" not in psets(by_name(model, "element-wall-south-gf"))


def test_the_ifc_file_is_still_readable_by_plain_ifc_tools(bundle, tmp_path):
    model = export(bundle, tmp_path)
    assert len(model.by_type("IfcWall")) == 4 and len(model.by_type("IfcSlab")) == 1


# ── round trip ───────────────────────────────────────────────────────────────

@pytest.fixture
def round_trip(bundle, tmp_path):
    ifc = tmp_path / "rt.ifc"
    export_ifc(bundle, ifc)
    out = tmp_path / "back.oebf"
    import_ifc(ifc, out)
    return out


def test_element_ids_survive(round_trip):
    assert {p.stem for p in (round_trip / "elements").glob("*.json")} >= {"element-wall-east-gf", "element-wall-north-gf", "element-wall-south-gf", "element-wall-west-gf"}


def test_junctions_come_back_with_their_detail_reference(round_trip):
    ne = load(round_trip / "junctions" / "junction-ne-corner.json")
    assert ne["detail_id"] == DETAIL
    assert ne["rule"] == "butt"
    assert ne["priority"] == ["element-wall-east-gf"]
    assert set(ne["elements"]) == {"element-wall-north-gf", "element-wall-east-gf"}
    assert ne["location"] == {"grid_id": "grid-structural", "axes": ["2", "B"], "level_id": "storey-gf", "level_offset_m": 0.0}
    assert ne["$schema"] == "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json" and ne["type"] == "Junction"


def test_overrides_and_mirroring_survive(bundle, tmp_path):
    j = bundle / "junctions" / "junction-nw-corner.json"
    d = load(j); d["detail_mirrored"] = True; j.write_text(json.dumps(d))
    ifc = tmp_path / "m.ifc"; export_ifc(bundle, ifc)
    out = tmp_path / "m.oebf"; import_ifc(ifc, out)
    assert load(out / "junctions" / "junction-se-corner.json")["detail_overrides"] == {"cavity_closer_width_m": pytest.approx(0.075)}
    assert load(out / "junctions" / "junction-nw-corner.json")["detail_mirrored"] is True
    assert "detail_mirrored" not in load(out / "junctions" / "junction-ne-corner.json")


def test_a_junction_without_a_detail_comes_back_without_one(round_trip):
    pad = load(round_trip / "junctions" / "junction-ne-padstone.json")
    assert pad["rule"] == "custom" and "detail_id" not in pad and "location" not in pad


def test_the_detail_and_grid_files_are_restored_exactly(round_trip):
    assert load(round_trip / "details" / f"{DETAIL}.json") == load(EXAMPLE / "details" / f"{DETAIL}.json")
    assert load(round_trip / "grids" / "grid-structural.json") == load(EXAMPLE / "grids" / "grid-structural.json")


def test_model_json_registers_what_was_restored(round_trip):
    m = load(round_trip / "model.json")
    # Every detail comes back, including one no junction uses (detail-wall-cavity-section, #167).
    assert DETAIL in m["details"] and set(m["details"]) == set(load(EXAMPLE / "model.json")["details"])
    assert m["grids"] == ["grid-structural"]
    assert set(m["junctions"]) == {"junction-sw-corner", "junction-se-corner", "junction-nw-corner", "junction-ne-corner", "junction-ne-padstone"}


def test_levels_come_back_as_storeys_so_locations_resolve(round_trip):
    def storeys(n):
        return [n] if n.get("type") == "Storey" else [s for c in n.get("children", []) if isinstance(c, dict) for s in storeys(c)]
    assert [(s["id"], s["elevation"]) for s in storeys(load(round_trip / "model.json")["hierarchy"])] == [("storey-gf", 0.0)]


def test_no_detail_system_problems_after_the_round_trip(round_trip):
    """Imported elements still get placeholder profiles (an existing importer limit); nothing about details is broken."""
    detail_codes = {"detail-missing", "location-grid", "location-axis", "location-parallel", "location-level", "override-undeclared",
                    "override-range", "override-no-detail", "param-undeclared", "param-default-range", "condition-count",
                    "condition-kinds", "role-duplicate", "unlisted-file", "missing-file", "element-missing", "priority-subset"}
    bad = [p for p in validate_bundle(round_trip) if p.code in detail_codes]
    assert bad == []


def test_export_then_import_twice_is_stable(bundle, tmp_path):
    ifc1 = tmp_path / "1.ifc"; export_ifc(bundle, ifc1)
    b1 = tmp_path / "b1.oebf"; import_ifc(ifc1, b1)
    ifc2 = tmp_path / "2.ifc"; export_ifc(b1, ifc2)
    b2 = tmp_path / "b2.oebf"; import_ifc(ifc2, b2)
    assert load(b2 / "junctions" / "junction-ne-corner.json")["detail_id"] == DETAIL
    assert load(b2 / "details" / f"{DETAIL}.json") == load(EXAMPLE / "details" / f"{DETAIL}.json")


def test_importing_a_plain_ifc_is_unchanged(minimal_wall_ifc, tmp_path):
    out = tmp_path / "plain.oebf"
    import_ifc(minimal_wall_ifc, out)
    m = load(out / "model.json")
    assert m["junctions"] == [] and m.get("details", []) == []


# ── import completeness (issue #106) ─────────────────────────────────────────
# An OEBF export carries the entities it cannot express in IFC (paths, element and slab
# files, profiles with their SVG, materials) in OEBF_Bundle, so an OEBF import restores a
# complete bundle. IFC from other tools has no such record and gets a placeholder profile.

SCHEMAS = REPO / "spec" / "schema"


def test_the_imported_bundle_validates_cleanly(round_trip):
    assert validate_bundle(round_trip) == []


def test_the_schemas_are_copied_into_the_imported_bundle(round_trip):
    names = {p.name for p in (round_trip / "schema").glob("*.schema.json")}
    assert names == {p.name for p in SCHEMAS.glob("*.schema.json")}
    assert load(round_trip / "schema" / "element.schema.json") == load(SCHEMAS / "element.schema.json")
    assert (round_trip / "schema" / "oebf-schema.json").is_file()


def test_profiles_come_back_with_their_svg(round_trip):
    assert load(round_trip / "profiles" / "profile-cavity-250.json") == load(EXAMPLE / "profiles" / "profile-cavity-250.json")
    assert (round_trip / "profiles" / "profile-cavity-250.svg").read_text() == (EXAMPLE / "profiles" / "profile-cavity-250.svg").read_text()


def test_materials_come_back_with_their_properties(round_trip):
    back = {m["id"]: m for m in load(round_trip / "materials" / "library.json")["materials"]}
    want = {m["id"]: m for m in load(EXAMPLE / "materials" / "library.json")["materials"]}
    assert back == want


def test_elements_keep_their_profile_group_and_properties(round_trip):
    for name in ("element-wall-south-gf", "element-wall-east-gf"):
        assert _no_provenance(load(round_trip / "elements" / f"{name}.json")) == load(EXAMPLE / "elements" / f"{name}.json")
        assert load(round_trip / "paths" / f"path-{name[len('element-'):]}.json") == load(EXAMPLE / "paths" / f"path-{name[len('element-'):]}.json")


def test_the_slab_comes_back_as_a_slab_not_an_element(round_trip):
    assert _no_provenance(load(round_trip / "slabs" / "slab-gf.json")) == load(EXAMPLE / "slabs" / "slab-gf.json")
    assert load(round_trip / "paths" / "path-slab-gf.json") == load(EXAMPLE / "paths" / "path-slab-gf.json")
    m = load(round_trip / "model.json")
    assert m["slabs"] == ["slab-gf"] and "slab-gf" not in m["elements"]
    assert not (round_trip / "elements" / "slab-gf.json").exists()


def test_the_imported_bundle_can_be_exported_again_with_the_slab(round_trip, tmp_path):
    again = tmp_path / "again.ifc"
    export_ifc(round_trip, again)
    model = ifcopenshell.open(str(again))
    assert len(model.by_type("IfcWall")) == 4 and len(model.by_type("IfcSlab")) == 1


@pytest.fixture
def foreign(bundle, tmp_path):
    """The export with every OEBF property set removed: IFC as another tool would write it."""
    import ifcopenshell.api.pset
    ifc = tmp_path / "plain.ifc"
    export_ifc(bundle, ifc)
    model = ifcopenshell.open(str(ifc))
    for product in list(model.by_type("IfcProduct")) + list(model.by_type("IfcProject")):
        for pset in (ifc_element.get_psets(product) or {}):
            if pset.startswith("OEBF_"):
                ifcopenshell.api.pset.remove_pset(model, product=product, pset=model.by_id(ifc_element.get_psets(product)[pset]["id"]))
    model.write(str(ifc))
    out = tmp_path / "foreign.oebf"
    import_ifc(ifc, out)
    return out


def test_ifc_from_another_tool_still_gets_a_valid_bundle(foreign):
    assert validate_bundle(foreign) == []


def test_foreign_elements_get_a_parent_group(foreign):
    elements = list((foreign / "elements").glob("*.json"))
    assert elements
    groups = {load(p)["parent_group_id"] for p in elements}
    assert len(groups) == 1 and groups != {None}


def test_a_foreign_slab_becomes_a_slab_from_its_outline(foreign):
    slabs = list((foreign / "slabs").glob("*.json"))
    assert len(slabs) == 1
    slab = load(slabs[0])
    assert slab["type"] == "Slab" and slab["thickness_m"] == pytest.approx(0.15)
    path = load(foreign / "paths" / f"{slab['boundary_path_id']}.json")
    assert path["closed"] is True and len(path["segments"]) == 4
    assert slabs[0].stem in load(foreign / "model.json")["slabs"]


def test_the_foreign_fixture_really_has_no_oebf_record(foreign):
    """Guards the three tests above: they must exercise the fallback, not the restored sidecar."""
    for p in (foreign / "elements").glob("*.json"):
        assert load(p)["properties"]["imported_from_ifc"] is True
    assert load(next((foreign / "slabs").glob("*.json")))["properties"]["imported_from_ifc"] is True


def test_a_restored_path_cannot_name_a_file_outside_the_bundle(tmp_path):
    """A crafted OEBF_Bundle must not write through a path id such as '../../escape'."""
    from oebf.ifc_importer import _restore_entity
    out = tmp_path / "bundle.oebf"
    (out / "paths").mkdir(parents=True)
    bundle = {
        "Elements": {"wall-a": {"id": "wall-a", "path_id": "../../escape"}},
        "Paths": {"../../escape": {"id": "../../escape", "segments": []}},
    }
    assert _restore_entity(bundle, "wall-a", out) is None
    assert not (tmp_path / "escape.json").exists()
    assert not (out / "elements" / "wall-a.json").exists()


# ── IFC from other tools: rebuilt from what the IFC holds (issue #108) ───────────────────────

def test_a_foreign_wall_gets_its_build_up_from_the_material_layer_set(foreign):
    # the walls only: the wall ties, objects in the bundle, come back as elements of their own (#298)
    elements = [e for e in (load(p) for p in (foreign / "elements").glob("*.json")) if e["ifc_type"] == "IfcWall"]
    ids = {e["profile_id"] for e in elements}
    assert "profile-imported-placeholder" not in ids and len(ids) == 1
    profile = load(foreign / "profiles" / f"{ids.pop()}.json")
    original = load(EXAMPLE / "profiles" / "profile-cavity-250.json")["assembly"]
    assert [(l["name"], l["thickness"]) for l in profile["assembly"]] == [(l["name"], l["thickness"]) for l in original]
    # each layer points at a material the imported library has
    library = {m["id"] for m in load(foreign / "materials" / "library.json")["materials"]}
    assert {l["material_id"] for l in profile["assembly"]} <= library
    assert (foreign / "profiles" / f"{profile['id']}.svg").exists()


def test_layer_functions_are_guessed_from_their_names(foreign):
    wall = next(e for e in (load(p) for p in (foreign / "elements").glob("*.json")) if e["ifc_type"] == "IfcWall")
    profile = load(foreign / "profiles" / f"{wall['profile_id']}.json")
    by_name = {l["name"]: l["function"] for l in profile["assembly"]}
    assert by_name["External Brick Leaf"] == "finish"
    assert by_name["Cavity + PIR"] == "insulation"


def test_a_foreign_wall_keeps_its_axis_from_the_geometry(foreign):
    south = next(load(p) for p in (foreign / "elements").glob("*.json") if "South" in load(p)["description"])
    seg = load(foreign / "paths" / f"{south['path_id']}.json")["segments"][0]
    assert (seg["start"]["x"], seg["start"]["y"], seg["end"]["x"], seg["end"]["y"]) == (5.4, 0.0, 0.0, 0.0)


def test_property_sets_come_back_as_element_properties(foreign):
    south = next(load(p) for p in (foreign / "elements").glob("*.json") if "South" in load(p)["description"])
    props = south["properties"]
    assert props["fire_rating"] == "REI 60" and props["load_bearing"] is True and props["thermal_transmittance"] == 0.18


def test_the_imported_mapping_sends_properties_back_to_their_sets(foreign, tmp_path):
    mapping = load(foreign / "ifc" / "mapping.json")
    assert mapping["property_sets"]["fire_rating"] == {"pset": "Pset_WallCommon", "name": "FireRating"}
    assert validate_bundle(foreign) == []
    again = tmp_path / "again.ifc"
    export_ifc(foreign, again)
    wall = next(w for w in ifcopenshell.open(str(again)).by_type("IfcWall") if "South" in (w.Name or ""))
    assert ifc_element.get_psets(wall)["Pset_WallCommon"]["FireRating"] == "REI 60"


@pytest.mark.parametrize("raw, per_metre", [("METERS", 1), ("MILLIMETERS", 1000)])
def test_a_vertical_footprint_wall_from_another_tool_gives_axis_thickness_and_height(tmp_path, raw, per_metre):
    """The common way other tools write a wall: a rectangle footprint, extruded up, placed anywhere, in any length unit."""
    import ifcopenshell.api.context, ifcopenshell.api.geometry, ifcopenshell.api.project, ifcopenshell.api.root, ifcopenshell.api.unit
    f = ifcopenshell.api.project.create_file(version="IFC4")
    ifcopenshell.api.root.create_entity(f, ifc_class="IfcProject", name="P")
    ifcopenshell.api.unit.assign_unit(f, length={"is_metric": True, "raw": raw})
    ctx = ifcopenshell.api.context.add_context(f, context_type="Model", context_identifier="Body", target_view="MODEL_VIEW")
    wall = ifcopenshell.api.root.create_entity(f, ifc_class="IfcWall", name="Turned wall")
    # placed at (10, 4) m, turned 90 degrees, so its length runs along +Y (the API takes the matrix in metres)
    ifcopenshell.api.geometry.edit_object_placement(f, product=wall, matrix=[[0, -1, 0, 10], [1, 0, 0, 4], [0, 0, 1, 0]])
    rect = f.create_entity("IfcRectangleProfileDef", ProfileType="AREA", XDim=3.0 * per_metre, YDim=0.2 * per_metre,
                           Position=f.create_entity("IfcAxis2Placement2D", Location=f.create_entity("IfcCartesianPoint", Coordinates=[1.5 * per_metre, 0.0])))
    solid = f.create_entity("IfcExtrudedAreaSolid", SweptArea=rect, Depth=2.6 * per_metre,
                            Position=f.create_entity("IfcAxis2Placement3D", Location=f.create_entity("IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])),
                            ExtrudedDirection=f.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0]))
    wall.Representation = f.create_entity("IfcProductDefinitionShape", Representations=[f.create_entity(
        "IfcShapeRepresentation", ContextOfItems=ctx, RepresentationIdentifier="Body", RepresentationType="SweptSolid", Items=[solid])])
    ifc = tmp_path / "turned.ifc"
    f.write(str(ifc))
    out = tmp_path / "turned.oebf"
    import_ifc(ifc, out)
    el = next(load(p) for p in (out / "elements").glob("*.json"))
    seg = load(out / "paths" / f"{el['path_id']}.json")["segments"][0]
    assert (round(seg["start"]["x"], 3), round(seg["start"]["y"], 3)) == (10.0, 4.0)
    assert (round(seg["end"]["x"], 3), round(seg["end"]["y"], 3)) == (10.0, 7.0)


def test_a_wall_moved_in_the_other_tool_is_reported_but_the_record_wins(bundle, tmp_path, capsys):
    ifc = tmp_path / "moved.ifc"
    export_ifc(bundle, ifc)
    model = ifcopenshell.open(str(ifc))
    wall = next(w for w in model.by_type("IfcWall") if "South" in (w.Name or ""))
    from ifcopenshell.api import geometry as ifc_geometry
    ifc_geometry.edit_object_placement(model, product=wall, matrix=[[-1, 0, 0, 9.0], [0, -1, 0, 9.0], [0, 0, 1, 0]])
    model.write(str(ifc))
    out = tmp_path / "moved.oebf"
    import_ifc(ifc, out)
    assert "element-wall-south-gf was moved" in capsys.readouterr().out
    assert load(out / "paths" / "path-wall-south-gf.json") == load(EXAMPLE / "paths" / "path-wall-south-gf.json")


def test_a_profile_that_only_a_region_stands_for_survives_the_round_trip(bundle, tmp_path):
    profile = load(bundle / "profiles" / "profile-cavity-250.json") | {"id": "profile-stood-for"}
    (bundle / "profiles" / "profile-stood-for.json").write_text(json.dumps(profile))
    path = bundle / "details" / "detail-corner-cavity-butt.json"
    detail = load(path)
    detail["geometry"]["regions"][0]["stands_for"] = {"profile_id": "profile-stood-for", "layer": 1}
    path.write_text(json.dumps(detail))
    export(bundle, tmp_path)
    import_ifc(tmp_path / "out.ifc", tmp_path / "back.oebf")
    assert load(tmp_path / "back.oebf" / "profiles" / "profile-stood-for.json") == profile
    assert validate_bundle(tmp_path / "back.oebf") == []
