"""
test_validate.py — the `oebf validate` bundle checker (issue #81, phase 5).

Checks a bundle against the schemas it carries and the cross-references JSON
Schema cannot express. Each negative test breaks a copy of the example bundle
in one way an LLM (or a person) plausibly would, and expects that problem code.
"""

import json
import pathlib
import shutil

import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.validate import validate_bundle

REPO = pathlib.Path(__file__).parent.parent.parent
EXAMPLE = REPO / "example" / "terraced-house.oebf"


@pytest.fixture
def bundle(tmp_path):
    dst = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, dst)
    return dst


def load(p):
    return json.loads(pathlib.Path(p).read_text())


def save(p, data):
    pathlib.Path(p).write_text(json.dumps(data, indent=2))


def edit(path, fn):
    d = load(path)
    fn(d)
    save(path, d)


def codes(bundle_dir):
    return [p.code for p in validate_bundle(bundle_dir)]


# ── the good bundle ──────────────────────────────────────────────────────────

def test_example_bundle_has_no_problems(bundle):
    assert validate_bundle(bundle) == []


def test_problems_carry_code_path_and_message(bundle):
    (bundle / "details" / "detail-corner-cavity-butt.json").unlink()
    p = validate_bundle(bundle)[0]
    assert p.code and p.path and p.message


# ── model.json registration ──────────────────────────────────────────────────

def test_detail_file_not_listed_in_model(bundle):
    edit(bundle / "model.json", lambda m: m.update(details=[]))
    assert "unlisted-file" in codes(bundle)


def test_model_lists_a_detail_with_no_file(bundle):
    edit(bundle / "model.json", lambda m: m.update(details=m["details"] + ["detail-ghost"]))
    assert "missing-file" in codes(bundle)


def test_junction_geometry_payload_is_not_treated_as_an_unlisted_junction(bundle):
    assert "unlisted-file" not in codes(bundle)   # junction-ne-padstone-geometry.json is a payload


# ── schema and ids ───────────────────────────────────────────────────────────

def test_schema_violation_is_reported_with_the_file(bundle):
    edit(bundle / "details" / "detail-corner-cavity-butt.json", lambda d: d.pop("datum"))
    ps = [p for p in validate_bundle(bundle) if p.code == "schema"]
    assert ps and "details/detail-corner-cavity-butt.json" in ps[0].path


def test_id_must_match_the_filename(bundle):
    edit(bundle / "details" / "detail-corner-cavity-butt.json", lambda d: d.update(id="detail-other-name"))
    assert "id-filename" in codes(bundle)


def test_unknown_schema_id_is_reported(bundle):
    edit(bundle / "details" / "detail-corner-cavity-butt.json", lambda d: d.update({"$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/nonsense.schema.json"}))
    assert "schema-unknown" in codes(bundle)


def test_a_bundle_with_no_schema_folder_reports_it_once_and_does_not_crash(bundle):
    shutil.rmtree(bundle / "schema")
    cs = codes(bundle)
    assert cs.count("schemas-missing") == 1


def test_missing_manifest_is_reported(bundle):
    (bundle / "manifest.json").unlink()
    assert "missing-file" in codes(bundle)


# ── detail references ────────────────────────────────────────────────────────

def test_junction_pointing_at_a_missing_detail(bundle):
    edit(bundle / "junctions" / "junction-se-corner.json", lambda j: j.update(detail_id="detail-ghost"))
    assert "detail-missing" in codes(bundle)


def test_location_with_unknown_grid_axis_or_level(bundle):
    p = bundle / "junctions" / "junction-se-corner.json"
    edit(p, lambda j: j["location"].update(grid_id="grid-ghost"))
    assert "location-grid" in codes(bundle)
    edit(p, lambda j: j["location"].update(grid_id="grid-structural", axes=["2", "Z"]))
    assert "location-axis" in codes(bundle)
    edit(p, lambda j: j["location"].update(axes=["2", "A"], level_id="storey-ghost"))
    assert "location-level" in codes(bundle)


def test_location_with_parallel_axes(bundle):
    edit(bundle / "junctions" / "junction-se-corner.json", lambda j: j["location"].update(axes=["1", "2"]))
    assert "location-parallel" in codes(bundle)


def test_override_for_an_undeclared_parameter(bundle):
    edit(bundle / "junctions" / "junction-se-corner.json", lambda j: j.update(detail_overrides={"ghost_m": 0.05}))
    assert "override-undeclared" in codes(bundle)


def test_override_outside_the_parameter_range(bundle):
    edit(bundle / "junctions" / "junction-se-corner.json", lambda j: j.update(detail_overrides={"cavity_closer_width_m": 0.5}))
    assert "override-range" in codes(bundle)


def test_override_with_no_detail(bundle):
    edit(bundle / "junctions" / "junction-ne-padstone.json", lambda j: j.update(detail_overrides={"cavity_closer_width_m": 0.05}))
    assert "override-no-detail" in codes(bundle)


def test_location_with_no_detail_is_allowed(bundle):
    edit(bundle / "junctions" / "junction-ne-padstone.json", lambda j: j.update(location={"grid_id": "grid-structural", "axes": ["2", "B"], "level_id": "storey-gf"}))
    assert validate_bundle(bundle) == []


def test_detail_member_profile_missing(bundle):
    edit(bundle / "details" / "detail-corner-cavity-butt.json", lambda d: d["members"][0].update(profile_id="profile-ghost"))
    assert "profile-missing" in codes(bundle)


def test_detail_region_material_missing(bundle):
    edit(bundle / "details" / "detail-corner-cavity-butt.json", lambda d: d["geometry"]["regions"][0].update(material_id="mat-ghost"))
    assert "material-missing" in codes(bundle)


def test_region_coordinate_uses_an_undeclared_parameter(bundle):
    def f(d):
        d["geometry"]["regions"][0]["vertices"][2]["y"]["param"] = "ghost_m"
    edit(bundle / "details" / "detail-corner-cavity-butt.json", f)
    assert "param-undeclared" in codes(bundle)


def test_parameter_default_outside_its_range(bundle):
    edit(bundle / "details" / "detail-corner-cavity-butt.json", lambda d: d["parameters"]["cavity_closer_width_m"].update(default=0.5))
    assert "param-default-range" in codes(bundle)


def test_condition_must_match_members(bundle):
    p = bundle / "details" / "detail-corner-cavity-butt.json"
    edit(p, lambda d: d["condition"].update(member_count=3))
    assert "condition-count" in codes(bundle)
    edit(p, lambda d: d["condition"].update(member_count=2, member_kinds=["wall", "slab"]))
    assert "condition-kinds" in codes(bundle)


def test_member_roles_must_be_unique(bundle):
    edit(bundle / "details" / "detail-corner-cavity-butt.json", lambda d: d["members"][1].update(role="through-wall"))
    assert "role-duplicate" in codes(bundle)


# ── other references the example already satisfies ───────────────────────────

def test_junction_element_missing_and_priority_not_a_subset(bundle):
    p = bundle / "junctions" / "junction-se-corner.json"
    edit(p, lambda j: j.update(elements=["element-wall-south-gf", "element-ghost"]))
    assert "element-missing" in codes(bundle)
    edit(p, lambda j: j.update(elements=["element-wall-south-gf", "element-wall-east-gf"], priority=["element-wall-north-gf"]))
    assert "priority-subset" in codes(bundle)


def test_junction_may_join_a_slab(bundle):
    """A wall on a slab is a junction too (#310): a slab id is a valid junction element."""
    p = bundle / "junctions" / "junction-se-corner.json"
    edit(p, lambda j: j.update(elements=["element-wall-south-gf", "slab-gf"], priority=["slab-gf"]))
    assert "element-missing" not in codes(bundle)


def test_element_with_missing_path_or_profile(bundle):
    p = bundle / "elements" / "element-wall-south-gf.json"
    edit(p, lambda e: e.update(path_id="path-ghost"))
    assert "path-missing" in codes(bundle)
    edit(p, lambda e: e.update(path_id="path-wall-south-gf", profile_id="profile-ghost"))
    assert "profile-missing" in codes(bundle)


def test_profile_layer_with_unknown_material(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json", lambda p: p["assembly"][0].update(material_id="mat-ghost"))
    assert "material-missing" in codes(bundle)


def test_array_and_opening_references(bundle):
    edit(bundle / "arrays" / "array-front-fence-posts.json", lambda a: a.update(path_id="path-ghost"))
    assert "path-missing" in codes(bundle)
    shutil.copy(EXAMPLE / "arrays" / "array-front-fence-posts.json", bundle / "arrays" / "array-front-fence-posts.json")
    edit(bundle / "openings" / "opening-door-south-gf.json", lambda o: o.update(host_element_id="element-ghost"))
    assert "element-missing" in codes(bundle)


# ── CLI ──────────────────────────────────────────────────────────────────────

def test_cli_reports_a_clean_bundle(bundle):
    r = CliRunner().invoke(cli, ["validate", str(bundle)])
    assert r.exit_code == 0
    assert "No problems" in r.output


def test_cli_lists_problems_and_exits_non_zero(bundle):
    edit(bundle / "junctions" / "junction-se-corner.json", lambda j: j.update(detail_id="detail-ghost"))
    r = CliRunner().invoke(cli, ["validate", str(bundle)])
    assert r.exit_code == 1
    assert "detail-missing" in r.output and "junction-se-corner" in r.output


def test_cli_help_lists_validate():
    assert "validate" in CliRunner().invoke(cli, ["--help"]).output


# ── bundles made in the editor: storeys are groups, there is no hierarchy ────

def _editor_style(bundle):
    edit(bundle / "model.json", lambda m: (m.pop("hierarchy"), m.update(storeys=["storey-gf"])))
    save(bundle / "groups" / "storey-gf.json", {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json", "id": "storey-gf", "type": "Group", "ifc_type": "IfcBuildingStorey",
        "description": "Ground floor", "name": "Ground", "z_m": 0,
    }) if (bundle / "groups").mkdir(exist_ok=True) is None else None


def test_levels_may_come_from_storey_groups(bundle):
    _editor_style(bundle)
    assert validate_bundle(bundle) == []


def test_a_location_on_a_level_with_no_storey_group_is_still_reported(bundle):
    _editor_style(bundle)
    edit(bundle / "junctions" / "junction-se-corner.json", lambda j: j["location"].update(level_id="storey-ghost"))
    assert "location-level" in codes(bundle)


def test_a_group_that_is_not_a_storey_does_not_provide_a_level(bundle):
    _editor_style(bundle)
    edit(bundle / "groups" / "storey-gf.json", lambda g: g.update(ifc_type="IfcBuilding"))
    assert "location-level" in codes(bundle)


# ── LLM scenario: add a new detail and use it ────────────────────────────────

NEW_DETAIL = {
    "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/detail.schema.json",
    "id": "detail-wall-slab-dpc",
    "type": "Detail",
    "description": "Cavity wall meeting the ground slab at DPC level",
    "condition": {"rule": "custom", "member_count": 2, "member_kinds": ["wall", "wall"]},
    "members": [
        {"role": "wall", "kind": "wall", "profile_id": "profile-cavity-250", "placement": {"offset_x_m": 0, "offset_y_m": 0, "rotation_deg": 0}},
        {"role": "support", "kind": "wall", "profile_id": "profile-cavity-250", "placement": {"offset_x_m": 0, "offset_y_m": -0.145, "rotation_deg": 90}},
    ],
    "datum": {"kind": "storey", "reference": "elevation"},
    "plane": "plan",
    "geometry": {"extrusion_m": 0.15, "regions": [{"material_id": "mat-dense-aggregate", "vertices": [
        {"x": 0, "y": 0.145}, {"x": 0.1, "y": 0.145}, {"x": 0.1, "y": {"param": "dpc_width_m", "offset": 0.145}}, {"x": 0, "y": {"param": "dpc_width_m", "offset": 0.145}},
    ]}]},
    "parameters": {"dpc_width_m": {"default": 0.1, "min": 0.05, "max": 0.2}},
}


def add_detail(bundle, detail=NEW_DETAIL):
    save(bundle / "details" / f"{detail['id']}.json", detail)
    edit(bundle / "model.json", lambda m: m["details"].append(detail["id"]))


def test_llm_adds_a_detail_and_uses_it_validates_clean(bundle):
    add_detail(bundle)
    edit(bundle / "junctions" / "junction-ne-padstone.json", lambda j: j.update(
        detail_id="detail-wall-slab-dpc",
        location={"grid_id": "grid-structural", "axes": ["2", "B"], "level_id": "storey-gf"},
        detail_overrides={"dpc_width_m": 0.15},
    ))
    assert validate_bundle(bundle) == []


def test_llm_uses_a_detail_it_never_wrote(bundle):
    edit(bundle / "junctions" / "junction-ne-padstone.json", lambda j: j.update(
        detail_id="detail-wall-slab-dpc", location={"grid_id": "grid-structural", "axes": ["2", "B"], "level_id": "storey-gf"}))
    assert "detail-missing" in codes(bundle)


def test_llm_writes_the_detail_but_forgets_to_register_it(bundle):
    save(bundle / "details" / "detail-wall-slab-dpc.json", NEW_DETAIL)
    assert "unlisted-file" in codes(bundle)


def test_llm_overrides_with_a_value_outside_the_range_it_declared(bundle):
    add_detail(bundle)
    edit(bundle / "junctions" / "junction-ne-padstone.json", lambda j: j.update(
        detail_id="detail-wall-slab-dpc", location={"grid_id": "grid-structural", "axes": ["2", "B"], "level_id": "storey-gf"},
        detail_overrides={"dpc_width_m": 0.5}))
    assert "override-range" in codes(bundle)


def test_llm_places_a_detail_on_two_parallel_axes_or_a_level_that_does_not_exist(bundle):
    add_detail(bundle)
    p = bundle / "junctions" / "junction-ne-padstone.json"
    edit(p, lambda j: j.update(detail_id="detail-wall-slab-dpc", location={"grid_id": "grid-structural", "axes": ["A", "B"], "level_id": "storey-gf"}))
    assert "location-parallel" in codes(bundle)
    edit(p, lambda j: j.update(location={"grid_id": "grid-structural", "axes": ["2", "B"], "level_id": "ground-floor"}))
    assert "location-level" in codes(bundle)


def test_llm_binds_a_coordinate_to_a_parameter_it_did_not_declare(bundle):
    broken = json.loads(json.dumps(NEW_DETAIL))
    broken["parameters"] = {}
    add_detail(bundle, broken)
    assert "param-undeclared" in codes(bundle)


# ── repeating region units ───────────────────────────────────────────────────

def _first_region(bundle, fn):
    path = next((bundle / "details").glob("*.json"))
    d = load(path)
    r = d["geometry"]["regions"][0]
    # Numeric vertices: a 200 mm by 100 mm unit. (The example's own region uses parameters, which the check skips.)
    r["vertices"] = [{"x": 0, "y": 0}, {"x": 0.2, "y": 0}, {"x": 0.2, "y": 0.1}, {"x": 0, "y": 0.1}]
    fn(r)
    save(path, d)


def test_region_repeat_that_fits_passes(bundle):
    _first_region(bundle, lambda r: r.update(repeat_x_m=0.21, count_x=3))
    assert validate_bundle(bundle) == []


def test_region_repeat_pitch_smaller_than_unit_is_an_overlap(bundle):
    _first_region(bundle, lambda r: r.update(repeat_x_m=0.1, count_x=3))
    assert "repeat-overlap" in codes(bundle)


def test_region_depth_must_match_the_drawn_unit(bundle):
    _first_region(bundle, lambda r: r.update(depth_m=0.5, repeat_x_m=0.6, count_x=2))
    assert "repeat-depth-mismatch" in codes(bundle)


# ── classification tags (detail review overlays) ─────────────────────────────

NMB = REPO / "example" / "nmb-two-storey.oebf"


@pytest.fixture
def nmb_bundle(tmp_path):
    dst = tmp_path / "nmb.oebf"
    shutil.copytree(NMB, dst)
    return dst


def test_nmb_bundle_with_classification_has_no_problems(nmb_bundle):
    assert validate_bundle(nmb_bundle) == []


@pytest.mark.parametrize("bad", [{"package": "bricks"}, {"barrier": ["steam"]}, {"fire_role": "sprinkler"}, {"colour": "red"}])
def test_material_classification_with_a_bad_value_is_a_problem(nmb_bundle, bad):
    edit(nmb_bundle / "materials" / "library.json", lambda d: d["materials"][0].__setitem__("classification", bad))
    assert validate_bundle(nmb_bundle) != []


def test_detail_region_tags_are_checked(nmb_bundle):
    path = nmb_bundle / "details" / "detail-nmb-ew-slab-edge-section.json"
    edit(path, lambda d: d["geometry"]["regions"][0].__setitem__("tags", {"package": "mep"}))
    assert validate_bundle(nmb_bundle) == []
    edit(path, lambda d: d["geometry"]["regions"][0].__setitem__("tags", {"package": "nope"}))
    assert validate_bundle(nmb_bundle) != []


def test_carbonbench_link_fields_are_accepted_and_checked(nmb_bundle):
    lib = nmb_bundle / "materials" / "library.json"
    assert any("carbonbench_id" in m for m in load(lib)["materials"])
    assert validate_bundle(nmb_bundle) == []
    edit(lib, lambda d: d["materials"][0].__setitem__("carbon_match", "guess"))
    assert validate_bundle(nmb_bundle) != []


def test_a_malformed_ifc_mapping_is_reported(bundle):
    edit(bundle / "ifc" / "mapping.json", lambda d: d["property_sets"].update({"fire_rating": {"pset": "Pset_WallCommon"}}))
    assert "schema" in codes(bundle)


def test_an_ifc_mapping_naming_an_unknown_material_is_reported(bundle):
    edit(bundle / "ifc" / "mapping.json", lambda d: d["materials"].update({"mat-does-not-exist": "Mystery"}))
    assert "material-missing" in codes(bundle)


def test_a_bundle_without_an_ifc_mapping_is_fine(bundle):
    (bundle / "ifc" / "mapping.json").unlink()
    assert validate_bundle(bundle) == []


def test_an_object_with_a_missing_symbol_or_host_is_reported(bundle):
    edit(bundle / "objects" / "object-door-south-gf.json", lambda d: d.update(symbol_id="symbol-nope", host_element_id="element-nope"))
    found = codes(bundle)
    assert "symbol-missing" in found and "element-missing" in found


def test_a_group_naming_a_missing_child_is_reported(bundle):
    edit(bundle / "groups" / "group-external-doors.json", lambda d: d["children"].append("object-nope"))
    assert "child-missing" in codes(bundle)


def test_a_part_with_an_unknown_material_a_part_with_no_size_and_a_huge_array_are_reported(tmp_path):
    import shutil, json
    bundle = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE_BUNDLE if "EXAMPLE_BUNDLE" in globals() else __import__("pathlib").Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf", bundle)
    sym = bundle / "symbols" / "symbol-wall-tie.json"
    doc = json.loads(sym.read_text())
    doc["parts"][0]["material_id"] = "mat-nope"
    doc["parts"].append({"shape": "box"})
    sym.write_text(json.dumps(doc))
    obj = bundle / "objects" / "object-wall-ties-south-gf.json"
    o = json.loads(obj.read_text())
    o["array"] = {"count_along": 300, "spacing_along_m": 0.01, "count_up": 300, "spacing_up_m": 0.01}
    obj.write_text(json.dumps(o))
    found = codes(bundle)
    assert {"material-missing", "part-incomplete", "array-too-large"} <= set(found)


# ── repeat on a profile region layer, and a plan's cut height (#167) ─────────

BRICK_UNIT = {
    "layer": 5, "name": "Facing brick", "material_id": "mat-brick-common", "function": "finish", "type": "region",
    "vertices": [{"x": 0, "y": 0}, {"x": 0.1025, "y": 0}, {"x": 0.1025, "y": 0.065}, {"x": 0, "y": 0.065}],
    "depth_m": 0.215, "repeat_x_m": 0.225, "repeat_y_m": 0.075, "offset_x_m": 0.1125,
}


def _with_layer(bundle, layer):
    edit(bundle / "profiles" / "profile-cavity-250.json", lambda p: p["assembly"].append(layer))


def test_a_layer_repeat_that_fits_passes(bundle):
    _with_layer(bundle, BRICK_UNIT)
    assert validate_bundle(bundle) == []


def test_a_layer_pitch_shorter_than_the_unit_is_an_overlap(bundle):
    _with_layer(bundle, {**BRICK_UNIT, "repeat_x_m": 0.2})
    assert "layer-repeat-overlap" in codes(bundle)


def test_a_layer_row_pitch_lower_than_the_unit_is_an_overlap(bundle):
    _with_layer(bundle, {**BRICK_UNIT, "repeat_y_m": 0.05})
    assert "layer-repeat-overlap" in codes(bundle)


def test_a_layer_pitch_equal_to_the_unit_is_allowed(bundle):
    _with_layer(bundle, {**BRICK_UNIT, "repeat_x_m": 0.215, "repeat_y_m": 0.065})
    assert validate_bundle(bundle) == []


def test_a_layer_repeat_needs_depth_and_pitch_together(bundle):
    _with_layer(bundle, {k: v for k, v in BRICK_UNIT.items() if k != "depth_m"})
    assert "layer-repeat-incomplete" in codes(bundle)


def test_repeat_fields_on_a_band_layer_are_reported(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json", lambda p: p["assembly"][0].update(depth_m=0.215, repeat_x_m=0.225))
    assert "layer-repeat-band" in codes(bundle)


def test_a_plan_cut_height_within_the_detail_passes(bundle):
    edit(bundle / "details" / "detail-corner-cavity-butt.json", lambda d: d.update(cut_height_m=1.0))
    assert validate_bundle(bundle) == []


def test_a_cut_height_on_a_section_or_above_the_detail_is_reported(bundle):
    path = bundle / "details" / "detail-corner-cavity-butt.json"
    edit(path, lambda d: d.update(cut_height_m=9.0))
    assert "cut-height-range" in codes(bundle)
    edit(path, lambda d: d.update(cut_height_m=1.0, plane="section"))
    assert "cut-height-plane" in codes(bundle)


def test_a_region_priority_is_checked_by_the_schema(bundle):
    path = bundle / "details" / "detail-corner-cavity-butt.json"
    edit(path, lambda d: d["geometry"]["regions"][0].update(priority=2))
    assert validate_bundle(bundle) == []
    edit(path, lambda d: d["geometry"]["regions"][0].update(priority=1.5))
    assert "schema" in codes(bundle)


# ── slabs laid up from a profile (#221) ──────────────────────────────────────

def _slab_with_profile(bundle, **profile_edit):
    """Add a face-aligned slab profile (bands total 0.15 m) and point slab-gf at it."""
    prof = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json", "id": "profile-slab-stack", "type": "Profile",
        "width": 0.6, "height": 0.15, "origin": {"x": 0.0, "y": 0.0}, "alignment": "top-face", "profile_type": "slab",
        "assembly": [
            {"layer": 1, "name": "Deck", "material_id": "mat-dense-aggregate", "thickness": 0.05, "function": "finish"},
            {"layer": 2, "name": "Fill", "material_id": "mat-dense-aggregate", "thickness": 0.1, "function": "structure"},
        ],
    }
    prof.update(profile_edit)
    save(bundle / "profiles" / "profile-slab-stack.json", prof)
    model = load(bundle / "model.json")
    if "profile-slab-stack" not in model.get("profiles", []):
        model.setdefault("profiles", []).append("profile-slab-stack")
        save(bundle / "model.json", model)
    edit(bundle / "slabs" / "slab-gf.json", lambda d: d.update(profile_id="profile-slab-stack", profile_x_axis={"x": 0, "y": 1}))


def test_slab_profile_good(bundle):
    _slab_with_profile(bundle)
    assert "slab-profile-invalid" not in codes(bundle)
    assert "slab-thickness-mismatch" not in codes(bundle)
    assert "profile-missing" not in codes(bundle)


def test_slab_profile_missing(bundle):
    edit(bundle / "slabs" / "slab-gf.json", lambda d: d.update(profile_id="profile-nope"))
    assert "profile-missing" in codes(bundle)


def test_slab_profile_not_aligned_to_a_face(bundle):
    _slab_with_profile(bundle, alignment="centre")
    assert "slab-profile-invalid" in codes(bundle)


def test_slab_profile_not_a_slab_profile(bundle):
    _slab_with_profile(bundle, profile_type="wall")
    assert "slab-profile-invalid" in codes(bundle)


def test_slab_thickness_differs_from_band_total(bundle):
    _slab_with_profile(bundle)
    edit(bundle / "slabs" / "slab-gf.json", lambda d: d.update(thickness_m=0.2))
    assert "slab-thickness-mismatch" in codes(bundle)


# ── joint material of a repeating profile region ─────────────────────────────

def _brick_profile_joint(bundle, joint):
    path = bundle / "profiles" / "profile-brick-leaf-coursed.json"
    d = load(path)
    next(l for l in d["assembly"] if l.get("type") == "region").update(joint_material_id=joint)
    save(path, d)


def test_joint_material_missing(bundle):
    _brick_profile_joint(bundle, "mat-ghost")
    assert "material-missing" in codes(bundle)


def test_joint_material_in_library_passes(bundle):
    _brick_profile_joint(bundle, "mat-brick-common")
    assert validate_bundle(bundle) == []


# ── machine-readable output: pointer, hint, severity, --json ────────────────

import re
import subprocess

from oebf.validate import Problem, has_errors

CATALOGUE_SRC = REPO / "spec" / "validation-codes.json"
PACKAGE_COPY = REPO / "ifc-tools" / "src" / "oebf" / "validation-codes.json"
VALIDATE_SRC = REPO / "ifc-tools" / "src" / "oebf" / "validate.py"
RULES_SRC = REPO / "ifc-tools" / "src" / "oebf" / "rules.py"


def find(bundle_dir, code, path=None):
    return [p for p in validate_bundle(bundle_dir) if p.code == code and (path is None or p.path == path)]


def test_problem_positional_and_fills_from_catalogue():
    p = Problem("path-missing", "elements/e.json", "x")
    assert p.pointer == "" and p.severity == "error" and p.hint
    assert Problem("schemas-missing", "schema/", "x").severity == "warning"
    assert list(p.to_dict()) == ["code", "path", "pointer", "message", "hint", "severity"]
    assert str(Problem("path-missing", "elements/e.json", "m", "/path_id")) == f'{"path-missing":<20} elements/e.json#/path_id: m'
    assert str(Problem("path-missing", "elements/e.json", "m")) == f'{"path-missing":<20} elements/e.json: m'


def test_has_errors():
    assert not has_errors([Problem("schemas-missing", "schema/", "x")])
    assert has_errors([Problem("schemas-missing", "schema/", "x"), Problem("json-invalid", "a", "b")])


def test_pointer_schema_error_deep_path(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json",
         lambda p: p["assembly"][1].update(thickness="thick"))
    ps = find(bundle, "schema", "profiles/profile-cavity-250.json")
    assert any(p.pointer == "/assembly/1/thickness" for p in ps), [p.pointer for p in ps]


def test_pointer_id_filename_and_element_path(bundle):
    edit(bundle / "elements" / "element-wall-south-gf.json", lambda e: e.update(id="other", path_id="ghost"))
    assert find(bundle, "id-filename")[0].pointer == "/id"
    assert find(bundle, "path-missing")[0].pointer == "/path_id"


def test_pointer_model_listing_index(bundle):
    edit(bundle / "model.json", lambda m: m["elements"].insert(1, "ghost"))
    p = find(bundle, "missing-file", "model.json")[0]
    assert p.pointer == "/elements/1"


def test_pointer_junction_location_axis_index(bundle):
    jp = bundle / "junctions" / "junction-se-corner.json"
    j = load(jp)
    if not j.get("location"):
        pytest.skip("example junction has no location")
    j["location"]["axes"].append("ghost-axis")
    save(jp, j)
    p = find(bundle, "location-axis")[0]
    assert p.pointer == f"/location/axes/{len(j['location']['axes']) - 1}"


def test_pointer_profile_layer_material_and_repeat(bundle):
    pp = bundle / "profiles" / "profile-cavity-250.json"
    edit(pp, lambda p: p["assembly"][0].update(material_id="ghost", joint_material_id="ghost2", repeat_x_m=0.2))
    ps = {p.code: p.pointer for p in validate_bundle(bundle) if p.path.startswith("profiles/")}
    mats = [p.pointer for p in find(bundle, "material-missing")]
    assert "/assembly/0/material_id" in mats and "/assembly/0/joint_material_id" in mats
    assert ps["layer-repeat-band"] == "/assembly/0"


def test_pointer_layer_repeat_overlap_and_incomplete(bundle):
    pp = bundle / "profiles" / "profile-cavity-250.json"

    def region(p):
        p["assembly"][0].update(type="region", depth_m=0.2, repeat_x_m=0.1,
                                vertices=[{"x": 0, "y": 0}, {"x": 0.2, "y": 0}, {"x": 0.2, "y": 0.1}])
    edit(pp, region)
    assert "/assembly/0/repeat_x_m" in [p.pointer for p in find(bundle, "layer-repeat-overlap")]
    edit(pp, lambda p: p["assembly"][0].pop("depth_m"))
    assert find(bundle, "layer-repeat-incomplete")[0].pointer == "/assembly/0/depth_m"


def test_pointer_detail_region_vertex_param(bundle):
    dp = bundle / "details" / "detail-corner-cavity-butt.json"
    d = load(dp)
    regions = d.get("geometry", {}).get("regions", [])
    if not regions:
        pytest.skip("example detail has no regions")
    regions[0]["vertices"][0]["x"] = {"param": "ghost"}
    save(dp, d)
    assert find(bundle, "param-undeclared")[0].pointer == "/geometry/regions/0/vertices/0/x/param"


def test_pointer_escaping():
    from oebf.validate import _pointer
    assert _pointer("a/b", "c~d", 3) == "/a~1b/c~0d/3"


def test_catalogue_matches_source_codes():
    cat = json.loads(CATALOGUE_SRC.read_text())["codes"]
    pattern = r'\badd\(\s*"([a-z-]+)"'
    used = set(re.findall(pattern, VALIDATE_SRC.read_text()))
    used_rules = set(re.findall(pattern, RULES_SRC.read_text()))
    rule_codes = {c for c, v in cat.items() if v.get("tier") == "rules"}
    browser_codes = {c for c, v in cat.items() if v.get("tier") == "browser-rules"}
    assert used <= set(cat) - rule_codes - browser_codes, used - (set(cat) - rule_codes - browser_codes)
    assert set(cat) - rule_codes - browser_codes - used == {"archive-invalid"}
    assert browser_codes == {"region-member-overlap", "detail-ends-loose"}
    assert used_rules == rule_codes, used_rules ^ rule_codes
    assert all(v["severity"] in ("error", "warning") and v["hint"] for v in cat.values())


def test_package_catalogue_equals_spec():
    assert PACKAGE_COPY.read_bytes() == CATALOGUE_SRC.read_bytes()


def run_json(*args):
    r = CliRunner().invoke(cli, ["validate", *args, "--json"])
    return r, json.loads(r.output)


def test_json_clean_bundle(bundle):
    r, doc = run_json(str(bundle))
    assert r.exit_code == 0
    assert doc == {"bundle": str(bundle), "ok": True, "errors": 0, "warnings": 0, "problems": []}


def test_json_broken_bundle(bundle):
    edit(bundle / "junctions" / "junction-se-corner.json", lambda j: j.update(detail_id="detail-ghost"))
    r, doc = run_json(str(bundle))
    assert r.exit_code == 1 and doc["ok"] is False and doc["errors"] >= 1
    for p in doc["problems"]:
        assert list(p) == ["code", "path", "pointer", "message", "hint", "severity"]
    hit = next(p for p in doc["problems"] if p["code"] == "detail-missing")
    assert hit["pointer"] == "/detail_id" and hit["severity"] == "error" and hit["hint"]


def test_json_warnings_only_exits_zero(bundle):
    shutil.rmtree(bundle / "schema")
    ps = validate_bundle(bundle)
    assert [p.code for p in ps] == ["schemas-missing"]
    r, doc = run_json(str(bundle))
    assert r.exit_code == 0 and doc["ok"] is True and doc["warnings"] == 1 and doc["errors"] == 0
    r = CliRunner().invoke(cli, ["validate", str(bundle)])
    assert r.exit_code == 0 and "1 problem(s)" in r.output and "0 error" not in r.output


def test_json_archive_invalid(tmp_path):
    bogus = tmp_path / "bogus.oebfz"
    bogus.write_bytes(b"not an archive")
    r, doc = run_json(str(bogus))
    assert r.exit_code == 1 and doc["ok"] is False and doc["errors"] == 1
    p = doc["problems"][0]
    assert p["code"] == "archive-invalid" and p["path"] == "" and p["pointer"] == "" and p["message"]


_CONVERSION = {"eastings": 1, "northings": 2, "orthogonal_height": 3}
_CRS = {"name": "EPSG:27700"}


@pytest.mark.parametrize("georef,expected", [
    ({"projected_crs": _CRS, "map_conversion": _CONVERSION}, []),                                      # default axis
    ({"projected_crs": _CRS, "map_conversion": {**_CONVERSION, "x_axis_abscissa": 3, "x_axis_ordinate": 4}}, []),
    ({"projected_crs": _CRS, "map_conversion": {**_CONVERSION, "x_axis_abscissa": 0, "x_axis_ordinate": 1}}, []),
    ({"projected_crs": _CRS, "map_conversion": {**_CONVERSION, "x_axis_abscissa": 0}},
     [("georeference-axis-zero", "/georeference/map_conversion", "error")]),                           # ordinate defaults to 0
    ({"projected_crs": _CRS, "map_conversion": {**_CONVERSION, "x_axis_abscissa": 0, "x_axis_ordinate": 0.0}},
     [("georeference-axis-zero", "/georeference/map_conversion", "error")]),
    ({"map_conversion": _CONVERSION}, [("georeference-no-crs", "/georeference", "warning")]),
    ({"projected_crs": {"name": ""}, "map_conversion": _CONVERSION}, [("georeference-no-crs", "/georeference", "warning")]),
    ({"projected_crs": _CRS}, []),
    ({"site": {"latitude_deg": 1}}, []),
    ({"projected_crs": "EPSG:27700", "map_conversion": {**_CONVERSION, "x_axis_abscissa": False}}, []),  # wrong types
    ({"projected_crs": _CRS, "map_conversion": {**_CONVERSION, "x_axis_abscissa": "0"}}, []),
    ({"map_conversion": [0, 0]}, []),
    ("here", []),
])
def test_georeference_codes(bundle, georef, expected):
    edit(bundle / "model.json", lambda m: m.update(georeference=georef))
    found = [(p.code, p.pointer, p.severity) for p in validate_bundle(bundle) if p.code.startswith("georeference")]
    assert found == expected
