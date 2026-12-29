"""
test_rules.py — the design-rule tier of validation (`oebf check`, issue #286).

Each negative test makes one minimal edit to a copy of the terraced-house example and expects the rule's code, with
the right pointer and severity. Rules run on bundles that pass the first tier, so most edits here are schema-valid.
"""

import json
import math
import pathlib

import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.rules import check_bundle, check_rules, overlap_area, path_length
from oebf.validate import validate_bundle

from test_validate import EXAMPLE, REPO, bundle, edit, load, save  # noqa: F401  (bundle is a fixture)

SOUTH_OPENING = "openings/opening-door-south-gf.json"
CORNER = "junctions/junction-se-corner.json"
DETAIL = "details/detail-corner-cavity-butt.json"
SOUTH_WALL = "elements/element-wall-south-gf.json"
EAST_WALL = "elements/element-wall-east-gf.json"
EXAMPLES = ["terraced-house.oebf", "nmb-two-storey.oebf", "membrane-trial.oebf"]


def find(bundle_dir, code, path=None):
    return [p for p in check_rules(bundle_dir) if p.code == code and (path is None or p.path == path)]


def severity(code):
    cat = json.loads((REPO / "spec" / "validation-codes.json").read_text())["codes"]
    return cat[code]["severity"]


def new_profile(bundle_dir, pid, fn=None):
    """Copy profile-cavity-250 as `pid`, change it with fn, and return its id."""
    d = load(bundle_dir / "profiles" / "profile-cavity-250.json")
    d["id"] = pid
    if fn:
        fn(d)
    save(bundle_dir / "profiles" / f"{pid}.json", d)
    return pid


def use_profile(bundle_dir, element_file, pid):
    edit(bundle_dir / element_file, lambda e: e.update(profile_id=pid))


# ── the example bundles ──────────────────────────────────────────────────────

@pytest.mark.parametrize("name", EXAMPLES)
def test_examples_have_no_rule_errors(name):
    ps = check_rules(REPO / "example" / name)
    assert [p for p in ps if severity(p.code) == "error"] == []


@pytest.mark.parametrize("name", ["terraced-house.oebf", "membrane-trial.oebf"])
def test_examples_have_no_rule_problems(name):
    assert check_rules(REPO / "example" / name) == []


def test_check_bundle_is_both_tiers(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(width_m=9.0))
    assert [p.code for p in check_bundle(bundle)] == ["opening-too-wide"]
    assert validate_bundle(bundle) == []


# ── openings ─────────────────────────────────────────────────────────────────

def test_opening_wider_than_the_wall_path(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(width_m=5.5))
    (p,) = find(bundle, "opening-too-wide")
    assert p.path == SOUTH_OPENING and p.pointer == "/width_m" and severity(p.code) == "error"
    assert find(bundle, "opening-outside-host") == []


def test_opening_exactly_as_wide_as_the_wall_is_allowed(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(width_m=5.4, path_position=0))
    assert check_rules(bundle) == []


def test_opening_runs_past_the_end(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_position=4.8, width_m=0.9))
    (p,) = find(bundle, "opening-outside-host")
    assert p.path == SOUTH_OPENING and p.pointer == "/path_position" and severity(p.code) == "error"
    assert find(bundle, "opening-too-wide") == []


def test_opening_with_negative_position(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_position=-0.5))
    (p,) = find(bundle, "opening-outside-host")
    assert p.pointer == "/path_position"


def test_opening_on_a_different_path_from_its_host(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_id="path-wall-north-gf"))
    (p,) = find(bundle, "opening-path-host")
    assert p.path == SOUTH_OPENING and p.pointer == "/path_id" and severity(p.code) == "warning"


def test_opening_wider_than_the_wall_once_an_offset_is_removed(bundle):
    edit(bundle / SOUTH_WALL, lambda e: e.update(start_offset=0.2, end_offset=0.1))
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_position=0.2, width_m=5.2))
    (p,) = find(bundle, "opening-too-wide")
    assert p.pointer == "/width_m"
    assert p.message == ('width_m (5.2) is wider than host element "element-wall-south-gf", whose path is 5.4 m long '
                         "less its start_offset 0.2 and end_offset 0.1, so the wall is 5.1 m long")


def test_opening_in_the_trimmed_end_of_the_wall(bundle):
    edit(bundle / SOUTH_WALL, lambda e: e.update(start_offset=3.5))
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_position=2.25))
    (p,) = find(bundle, "opening-outside-host")
    assert p.pointer == "/path_position"
    assert p.message == ("the opening runs from 2.25 to 3.15 m along the path, but host element "
                         '"element-wall-south-gf" runs from 3.5 to 5.4 m (path length 5.4 m less start_offset 3.5 and end_offset 0)')


def test_opening_past_the_trimmed_end_of_the_wall(bundle):
    edit(bundle / SOUTH_WALL, lambda e: e.update(end_offset=0.6))
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_position=4.2))
    (p,) = find(bundle, "opening-outside-host")
    assert p.message == ("the opening runs from 4.2 to 5.1 m along the path, but host element "
                         '"element-wall-south-gf" runs from 0 to 4.8 m (path length 5.4 m less start_offset 0 and end_offset 0.6)')


def test_a_wall_extended_by_a_negative_offset_takes_a_wider_opening(bundle):
    edit(bundle / SOUTH_WALL, lambda e: e.update(start_offset=-1.0, end_offset=-1.0))
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_position=-0.5, width_m=6.0))
    assert find(bundle, "opening-too-wide") == [] and find(bundle, "opening-outside-host") == []


CURVED_PATHS = json.loads((REPO / "fixtures" / "opening-heights" / "curved-paths.json").read_text())["cases"]


@pytest.mark.parametrize("case", CURVED_PATHS, ids=[c["name"] for c in CURVED_PATHS])
def test_opening_heights_on_curved_and_unreadable_paths(bundle, case):
    edit(bundle / "paths" / "path-wall-south-gf.json", lambda p: p.update(segments=case["segments"]))
    edit(bundle / SOUTH_WALL, lambda e: e.update(case["element"]))
    edit(bundle / SOUTH_OPENING, lambda o: o.update(case["opening"]))
    for folder, entities in case.get("extra", {}).items():
        for eid, doc in entities.items():
            save(bundle / folder / f"{eid}.json", doc)
    assert [p.message for p in find(bundle, "opening-too-tall", SOUTH_OPENING)] == case["expected"]


def test_opening_taller_than_the_wall(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(sill_height_m=0.9, height_m=2.1))
    (p,) = find(bundle, "opening-too-tall")
    assert p.path == SOUTH_OPENING and p.pointer == "/height_m"
    assert p.message == ('sill_height_m (0.9) + height_m (2.1) puts the top of the opening at 3.0 m, above the 2.7 m height of '
                         'host element "element-wall-south-gf" (the default, as profile "profile-cavity-250" has no height_limit_m)')


def test_opening_taller_than_the_profile_height_limit(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json", lambda d: d.update(height_limit_m=2.05))
    (p,) = find(bundle, "opening-too-tall")
    assert p.message == ('sill_height_m (0) + height_m (2.1) puts the top of the opening at 2.1 m, above the 2.05 m height of '
                         'host element "element-wall-south-gf" (profile "profile-cavity-250" height_limit_m)')


def test_opening_reaching_the_top_of_the_wall_is_allowed(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json", lambda d: d.update(height_limit_m=3.0))
    edit(bundle / SOUTH_OPENING, lambda o: o.update(sill_height_m=0.9, height_m=2.1))
    assert find(bundle, "opening-too-tall") == []


def top_wall(bundle_dir, **wall):
    edit(bundle_dir / SOUTH_WALL, lambda e: e.update(**wall))


def level_plane(z, **extra):
    return {"type": "plane", "point": {"x": 0, "y": 0, "z": z}, "normal": {"x": 0, "y": 0, "z": 1}, **extra}


def too_tall(sill, height, top, wall, source):
    return (f"sill_height_m ({sill}) + height_m ({height}) puts the top of the opening at {top} m, above the {wall} m "
            f'height of host element "element-wall-south-gf" ({source})')


DEFAULT_SOURCE = 'the default, as profile "profile-cavity-250" has no height_limit_m'


def test_opening_above_the_low_end_of_a_sloping_top(bundle):
    top_wall(bundle, top={"type": "plane", "height_at_start_m": 2.0, "height_at_end_m": 4.0})
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_position=0.2))
    (p,) = find(bundle, "opening-too-tall")
    assert p.path == SOUTH_OPENING and p.pointer == "/height_m"
    assert p.message == too_tall(0, 2.1, 2.1, 2.0741, "its sloping or attached top, 0.2 m along the path")
    edit(bundle / SOUTH_OPENING, lambda o: o.update(path_position=4.3))
    assert find(bundle, "opening-too-tall") == []


def test_a_top_above_the_profile_height_raises_the_wall(bundle):
    top_wall(bundle, top={"type": "plane", "height_at_start_m": 3.5, "height_at_end_m": 3.5})
    edit(bundle / SOUTH_OPENING, lambda o: o.update(height_m=3.2))
    assert find(bundle, "opening-too-tall") == []


def test_opening_above_the_slab_the_wall_is_attached_to(bundle):
    slab = load(bundle / "slabs" / "slab-gf.json")
    slab.update(id="slab-low", thickness_m=0.2, elevation_m=2.2)
    save(bundle / "slabs" / "slab-low.json", slab)
    top_wall(bundle, top_attach="slab-low")
    (p,) = find(bundle, "opening-too-tall")
    assert p.message == too_tall(0, 2.1, 2.1, 2.0, "its sloping or attached top, 2.25 m along the path")


def test_a_missing_attachment_falls_back_to_the_profile_height(bundle, capsys):
    top_wall(bundle, top_attach="slab-missing")
    assert find(bundle, "opening-too-tall") == []
    edit(bundle / SOUTH_OPENING, lambda o: o.update(height_m=3.0))
    (p,) = find(bundle, "opening-too-tall")
    assert p.message == too_tall(0, 3.0, 3.0, 2.7, DEFAULT_SOURCE)
    assert capsys.readouterr().out == ""


def test_the_middle_of_an_opening_is_sampled_and_uncovered_samples_use_the_profile(bundle):
    middle = [{"x": x, "y": y} for x, y in ((2.6, -1), (2.8, -1), (2.8, 1), (2.6, 1))]
    top_wall(bundle, top=[level_plane(2.0, boundary=middle)])
    (p,) = find(bundle, "opening-too-tall")
    assert p.message == too_tall(0, 2.1, 2.1, 2.0, "its sloping or attached top, 2.7 m along the path")
    top_wall(bundle, top=[level_plane(3.5, boundary=middle)])
    edit(bundle / SOUTH_OPENING, lambda o: o.update(height_m=2.8))
    (p,) = find(bundle, "opening-too-tall")
    assert p.message == too_tall(0, 2.8, 2.8, 2.7, DEFAULT_SOURCE)


def test_heights_on_a_sloping_path_are_measured_at_the_middle_of_the_opening(bundle):
    edit(bundle / "paths" / "path-wall-south-gf.json", lambda p: p["segments"][0]["end"].update(z=1.0))
    top_wall(bundle, top=level_plane(3.0))
    edit(bundle / SOUTH_OPENING, lambda o: o.update(height_m=2.6))
    (p,) = find(bundle, "opening-too-tall")
    assert p.message == too_tall(0, 2.6, 2.6, 2.5084, "its sloping or attached top, 2.25 m along the path")

def second_opening(bundle_dir, **fields):
    d = load(bundle_dir / SOUTH_OPENING)
    d.update(id="opening-window-south-gf", ifc_type="IfcWindow", **fields)
    save(bundle_dir / "openings" / "opening-window-south-gf.json", d)


def test_openings_overlapping_along_the_wall_and_in_height(bundle):
    second_opening(bundle, path_position=2.85, width_m=0.9, sill_height_m=0.9, height_m=1.2)
    (p,) = find(bundle, "opening-overlap")
    assert p.path == "openings/opening-window-south-gf.json" and p.pointer == "/path_position"
    assert p.message == ('overlaps opening "opening-door-south-gf" on host element "element-wall-south-gf" '
                         "by 0.3 m along the path and 1.2 m in height")


def test_a_window_above_a_door_does_not_overlap(bundle):
    second_opening(bundle, path_position=2.25, width_m=0.9, sill_height_m=2.1, height_m=0.5)
    assert find(bundle, "opening-overlap") == []


def test_openings_side_by_side_do_not_overlap(bundle):
    second_opening(bundle, path_position=3.15, width_m=0.9, sill_height_m=0, height_m=2.1)
    assert find(bundle, "opening-overlap") == []


# ── junction details ─────────────────────────────────────────────────────────

def test_detail_has_no_member_of_a_kind(bundle):
    edit(bundle / EAST_WALL, lambda e: e.update(ifc_type="IfcColumn"))
    ps = find(bundle, "detail-kind-missing", CORNER)
    assert [(p.pointer, severity(p.code)) for p in ps] == [("/elements/1", "warning")]
    assert "column" in ps[0].message


def test_detail_drawn_for_a_different_build_up(bundle):
    def thinner(d):
        d["assembly"][1]["thickness"] = 0.1
    use_profile(bundle, SOUTH_WALL, new_profile(bundle, "profile-cavity-275", thinner))
    ps = find(bundle, "detail-profile-mismatch", CORNER)
    assert [(p.pointer, severity(p.code)) for p in ps] == [("/elements/0", "warning")]


def test_same_layers_under_another_id_do_not_mismatch(bundle):
    use_profile(bundle, SOUTH_WALL, new_profile(bundle, "profile-cavity-250-copy"))
    assert find(bundle, "detail-profile-mismatch") == []


def test_junction_rule_differs_from_the_detail_condition(bundle):
    edit(bundle / CORNER, lambda j: j.update(rule="mitre"))
    (p,) = find(bundle, "detail-rule-mismatch")
    assert p.path == CORNER and p.pointer == "/rule" and severity(p.code) == "warning"


# ── stale details (#300) ─────────────────────────────────────────────────────

def thicker_insulation(d):
    """The BimDown review's change (#260): the cavity insulation 75 to 100 mm, the wall 0.290 to 0.315 m."""
    d["assembly"][1]["thickness"] = 0.1
    d["width"] = 0.315
    d["origin"]["x"] = 0.1575


def test_examples_record_the_profiles_their_details_were_drawn_for():
    for name in EXAMPLES:
        for f in (REPO / "example" / name / "details").glob("*.json"):
            assert all("drawn_for" in m for m in load(f)["members"]), f


def test_detail_drawn_for_a_thinner_wall_is_stale(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json", thicker_insulation)
    ps = find(bundle, "detail-stale", DETAIL)
    assert [(p.path, p.pointer, severity(p.code)) for p in ps] == [
        (DETAIL, "/members/0/drawn_for", "warning"), (DETAIL, "/members/1/drawn_for", "warning")]
    m = ps[0].message
    assert 'member "through-wall" was drawn for profile "profile-cavity-250" 0.29 m wide with layers 102, 75, 100, 13 mm' in m
    assert "now 0.315 m wide with layers 102, 100, 100, 13 mm" in m
    assert 'detail "detail-corner-cavity-butt"' in m
    assert "placed at junction-ne-corner, junction-nw-corner, junction-se-corner, junction-sw-corner" in m
    assert 'u_value_W_m2K of "element-wall-east-gf"' in m and "may also need recalculating" in m
    # the same profile id at every element and member, so the build-up check alone does not see it
    assert find(bundle, "detail-profile-mismatch") == []


def test_restamped_detail_is_no_longer_stale(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json", thicker_insulation)

    def restamp(d):
        for m in d["members"]:
            m["drawn_for"] = {"width_m": 0.315, "layers": [0.102, 0.1, 0.1, 0.013]}
    edit(bundle / DETAIL, restamp)
    assert find(bundle, "detail-stale", DETAIL) == []


def test_layer_added_to_the_profile_is_stale(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json",
         lambda d: d["assembly"].append({"layer": 5, "name": "Lining", "material_id": "mat-gypsum-plaster", "thickness": 0.0125, "function": "finish"}))
    assert len(find(bundle, "detail-stale", DETAIL)) == 2


def test_a_section_detail_off_any_junction_is_stale_too(bundle):
    edit(bundle / "profiles" / "profile-block-leaf-coursed.json", lambda d: d["assembly"][0]["vertices"][1].update(x=0.14))
    (p,) = find(bundle, "detail-stale")
    assert p.path == "details/detail-wall-cavity-section.json" and p.pointer == "/members/1/drawn_for"
    assert "with layers 100 mm" in p.message and "with layers 140 mm" in p.message and "placed at no junction" in p.message


def test_member_without_a_record_is_not_checked(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json", thicker_insulation)
    edit(bundle / DETAIL, lambda d: [m.pop("drawn_for") for m in d["members"]])
    assert find(bundle, "detail-stale", DETAIL) == []


def test_stale_record_is_valid_against_the_schema(bundle):
    edit(bundle / "profiles" / "profile-cavity-250.json", thicker_insulation)
    assert validate_bundle(bundle) == []


# ── regions that stand for a profile layer, and property_basis (#343) ────────

SECTION = "details/detail-wall-cavity-section.json"
CAVITY = "profiles/profile-cavity-250.json"
NOW_315 = "the profile is now 0.315 m wide with layers 102, 100, 100, 13 mm"
RECORD = {"width_m": 0.29, "layers": [0.102, 0.075, 0.1, 0.013]}


def regions(d):
    return d["geometry"]["regions"]


def test_a_region_standing_for_a_changed_profile_is_stale(bundle):
    edit(bundle / CAVITY, thicker_insulation)
    ps = find(bundle, "detail-stale", SECTION)
    assert [(p.pointer, severity(p.code)) for p in ps] == [
        ("/geometry/regions/0/stands_for/drawn_for", "warning"), ("/geometry/regions/1/stands_for/drawn_for", "warning")]
    assert ps[0].message == (
        'region 0 (mat-pir-insulation) stands for layer 2 of profile "profile-cavity-250", drawn when it was 0.29 m wide with '
        f"layers 102, 75, 100, 13 mm; {NOW_315}, so the region may describe the old build-up (placed at no junction)")


def test_a_current_region_record_is_not_flagged(bundle):
    assert find(bundle, "detail-stale") == []
    assert find(bundle, "detail-layer-missing") == []


def test_a_region_without_a_record_is_not_checked(bundle):
    edit(bundle / CAVITY, thicker_insulation)
    edit(bundle / SECTION, lambda d: [r["stands_for"].pop("drawn_for") for r in regions(d)])
    assert find(bundle, "detail-stale", SECTION) == []
    assert validate_bundle(bundle) == []


def test_a_region_standing_for_a_removed_layer(bundle):
    edit(bundle / SECTION, lambda d: regions(d)[1]["stands_for"].update(layer=7))
    (p,) = find(bundle, "detail-layer-missing")
    assert (p.path, p.pointer) == (SECTION, "/geometry/regions/1/stands_for/layer")
    assert p.message == ('region 1 (mat-gypsum-plaster) stands for layer 7, but profile "profile-cavity-250" has layers '
                         "1, 2, 3, 4")


def test_a_region_standing_for_a_missing_profile(bundle):
    edit(bundle / SECTION, lambda d: regions(d)[0]["stands_for"].update(profile_id="profile-ghost"))
    (p,) = validate_bundle(bundle)
    assert (p.code, p.path, p.pointer) == ("profile-missing", SECTION, "/geometry/regions/0/stands_for/profile_id")
    assert p.message == 'region 0 stands for a layer of profile "profile-ghost", which does not exist'


@pytest.mark.parametrize("change", [
    lambda sf: sf.pop("layer"),
    lambda sf: sf.update(layer=0),
    lambda sf: sf.update(note="x"),
    lambda sf: sf["drawn_for"].update(height_m=1),
])
def test_a_malformed_stands_for_fails_the_schema(bundle, change):
    edit(bundle / SECTION, lambda d: change(regions(d)[0]["stands_for"]))
    assert [p.path for p in validate_bundle(bundle)] == [SECTION]


def basis(bundle_dir, record=RECORD, **properties):
    def change(e):
        e.setdefault("properties", {}).update(properties)
        e["property_basis"] = {"u_value_W_m2K": record}
    edit(bundle_dir / EAST_WALL, change)


def test_a_property_worked_out_for_the_old_build_up_is_stale(bundle):
    basis(bundle)
    assert validate_bundle(bundle) == []
    assert find(bundle, "property-stale") == []
    edit(bundle / CAVITY, thicker_insulation)
    (p,) = find(bundle, "property-stale")
    assert (p.path, p.pointer, severity(p.code)) == (EAST_WALL, "/property_basis/u_value_W_m2K", "warning")
    assert p.message == (
        'u_value_W_m2K was worked out for profile "profile-cavity-250" 0.29 m wide with layers 102, 75, 100, 13 mm; '
        f"{NOW_315}, so the value may need recalculating")


def test_a_property_basis_is_compared_with_the_element_s_present_profile(bundle):
    basis(bundle)

    def thinner(d):
        d["assembly"][1]["thickness"] = 0.05
    use_profile(bundle, EAST_WALL, new_profile(bundle, "profile-cavity-thin", thinner))
    (p,) = find(bundle, "property-stale")
    assert 'profile "profile-cavity-thin"' in p.message


def test_a_basis_for_a_property_the_element_does_not_have_is_ignored(bundle):
    edit(bundle / EAST_WALL, lambda e: e.update(property_basis={"r_value": RECORD}))
    edit(bundle / CAVITY, thicker_insulation)
    assert find(bundle, "property-stale") == []


def test_property_basis_keys_are_sorted_and_escaped_in_the_pointer(bundle):
    def change(e):
        e["properties"].update({"z/~k": 1, "a": 2})
        e["property_basis"] = {"z/~k": RECORD, "a": RECORD}
    edit(bundle / EAST_WALL, change)
    edit(bundle / CAVITY, thicker_insulation)
    assert [p.pointer for p in find(bundle, "property-stale")] == ["/property_basis/a", "/property_basis/z~1~0k"]


def test_the_thermal_suffix_leaves_out_a_property_with_a_basis(bundle):
    edit(bundle / CAVITY, thicker_insulation)
    before = find(bundle, "detail-stale", DETAIL)[0].message
    assert 'u_value_W_m2K of "element-wall-east-gf"' in before
    basis(bundle)
    after = find(bundle, "detail-stale", DETAIL)[0].message
    assert 'of "element-wall-east-gf"' not in after and 'u_value_W_m2K of "element-wall-north-gf"' in after


def test_a_property_basis_that_is_not_a_profile_record_fails_the_schema(bundle):
    basis(bundle, record={"width_m": 0.29, "thickness": 1})
    assert [p.path for p in validate_bundle(bundle)] == [EAST_WALL]


def test_layer_end_on_a_removed_layer(bundle):
    edit(bundle / DETAIL, lambda d: d["members"][0]["layer_ends"].append({"layer": 7, "near_m": 0.1}))
    edit(bundle / DETAIL, lambda d: d["members"][1]["insertion"].update(layer=9))
    ps = find(bundle, "detail-layer-missing")
    assert [(p.pointer, severity(p.code)) for p in ps] == [
        ("/members/0/layer_ends/4/layer", "warning"), ("/members/1/insertion/layer", "warning")]
    assert 'member "through-wall" layer_ends names layer 7, but profile "profile-cavity-250" has layers 1, 2, 3, 4' in ps[0].message


# ── membranes ────────────────────────────────────────────────────────────────

def add_dpc_to_south_wall(bundle_dir):
    def dpc(d):
        d["assembly"].append({"layer": 5, "name": "Wall DPC", "material_id": "mat-dpc", "thickness": 0.001, "function": "membrane"})
    use_profile(bundle_dir, SOUTH_WALL, new_profile(bundle_dir, "profile-cavity-250-dpc", dpc))


def test_membrane_of_a_butting_element_stops_at_the_junction(bundle):
    add_dpc_to_south_wall(bundle)
    ps = find(bundle, "membrane-discontinuous", CORNER)
    assert [(p.pointer, severity(p.code)) for p in ps] == [("/elements/0", "warning")]
    assert "mat-dpc" in ps[0].message


def test_membrane_of_an_element_in_the_priority_runs_through(bundle):
    add_dpc_to_south_wall(bundle)
    edit(bundle / CORNER, lambda j: j.update(priority=["element-wall-south-gf"]))
    assert find(bundle, "membrane-discontinuous", CORNER) == []


def test_membrane_continues_in_another_element(bundle):
    add_dpc_to_south_wall(bundle)
    def dpc(d):
        d["assembly"].append({"layer": 5, "name": "Wall DPC", "material_id": "mat-dpc", "thickness": 0.001, "function": "membrane"})
    use_profile(bundle, EAST_WALL, new_profile(bundle, "profile-cavity-250-dpc-east", dpc))
    assert find(bundle, "membrane-discontinuous", CORNER) == []


def test_detail_region_in_the_membrane_material_suppresses_it(bundle):
    add_dpc_to_south_wall(bundle)
    edit(bundle / DETAIL, lambda d: d["geometry"]["regions"].append(
        {"material_id": "mat-dpc", "vertices": [{"x": 0, "y": 0}, {"x": 0.1, "y": 0}, {"x": 0.1, "y": 0.001}]}))
    assert find(bundle, "membrane-discontinuous", CORNER) == []


def test_membrane_trial_example_is_continuous():
    assert [p for p in check_rules(REPO / "example" / "membrane-trial.oebf") if p.code == "membrane-discontinuous"] == []


# ── region overlap ───────────────────────────────────────────────────────────

def square(x, y, s=0.04, material="mat-mortar-general"):
    return {"material_id": material, "vertices": [{"x": x, "y": y}, {"x": x + s, "y": y}, {"x": x + s, "y": y + s}, {"x": x, "y": y + s}]}


def set_regions(bundle_dir, regions):
    edit(bundle_dir / DETAIL, lambda d: d["geometry"].update(regions=regions))


def test_overlapping_regions(bundle):
    set_regions(bundle, [square(0, 0), square(0.02, 0.02)])
    (p,) = find(bundle, "region-overlap")
    assert p.path == DETAIL and p.pointer == "/geometry/regions/1" and severity(p.code) == "warning"
    assert "0 (" in p.message and "1 (" in p.message


def test_regions_sharing_an_edge_do_not_overlap(bundle):
    set_regions(bundle, [square(0, 0), square(0.04, 0), square(0, 0.04)])
    assert find(bundle, "region-overlap") == []


def test_region_wholly_inside_another_is_exempt(bundle):
    # #279: an item inside a layer (a bracket in insulation) is drawn on top and owns the shared area
    set_regions(bundle, [square(0, 0, s=0.1), square(0.02, 0.02, s=0.03)])
    assert find(bundle, "region-overlap") == []
    set_regions(bundle, [square(0.02, 0.02, s=0.03), square(0, 0, s=0.1)])
    assert find(bundle, "region-overlap") == []


def test_regions_with_different_priorities_are_exempt(bundle):
    # #293: a stated priority says which region owns the shared area, eg a bracket crossing the edge of a leaf
    bracket = dict(square(0.02, 0.02), priority=1)
    set_regions(bundle, [square(0, 0), bracket])
    assert find(bundle, "region-overlap") == []
    set_regions(bundle, [dict(square(0, 0), priority=2), dict(square(0.02, 0.02), priority=2)])
    assert len(find(bundle, "region-overlap")) == 1
    set_regions(bundle, [dict(square(0, 0), priority=0), square(0.02, 0.02)])
    assert len(find(bundle, "region-overlap")) == 1


def test_membrane_region_is_exempt(bundle):
    lib = bundle / "materials" / "library.json"
    edit(lib, lambda d: d["materials"][0].update(category="membrane"))
    mid = load(lib)["materials"][0]["id"]
    set_regions(bundle, [square(0, 0, material="mat-mortar-general"), square(0.02, 0.02, material=mid)])
    assert mid != "mat-mortar-general"
    assert find(bundle, "region-overlap") == []


def test_parametric_vertices_use_the_parameter_default(bundle):
    def edit_detail(d):
        d["parameters"] = {"w": {"default": 0.04, "min": 0.01, "max": 0.1}}
        d["geometry"]["regions"] = [
            square(0, 0),
            {"material_id": "mat-mortar-general",
             "vertices": [{"x": 0.02, "y": 0.02}, {"x": {"param": "w", "offset": 0.02}, "y": 0.02},
                          {"x": {"param": "w", "offset": 0.02}, "y": {"param": "w", "offset": 0.02}}, {"x": 0.02, "y": {"param": "w", "offset": 0.02}}]},
        ]
    edit(bundle / DETAIL, edit_detail)
    (hit,) = find(bundle, "region-overlap")
    # the second square runs 0.02 to 0.06: it overlaps the first by 0.02 x 0.02 = 400 mm²
    assert "400.0 mm²" in hit.message


def test_parametric_vertex_scale_and_offset_are_applied(bundle):
    def edit_detail(d):
        d["parameters"] = {"w": {"default": 0.5}}
        # x = 0.1 + 2 * 0.5 = 1.1: far from the unit square at the origin, so no overlap
        d["geometry"]["regions"] = [
            square(0, 0),
            {"material_id": "mat-mortar-general",
             "vertices": [{"x": 0, "y": 0}, {"x": {"param": "w", "offset": 0.1, "scale": 2}, "y": 0}, {"x": 0, "y": 0.04}]},
        ]
    edit(bundle / DETAIL, edit_detail)
    (hit,) = find(bundle, "region-overlap")
    assert "mm²" in hit.message and "1.1" not in hit.message


# ── geometry helpers ─────────────────────────────────────────────────────────

def line(x0, y0, x1, y1, z0=0.0, z1=0.0):
    return {"type": "line", "start": {"x": x0, "y": y0, "z": z0}, "end": {"x": x1, "y": y1, "z": z1}}


def test_path_length_of_lines():
    assert path_length({"segments": [line(0, 0, 3, 0), line(3, 0, 3, 4)]}) == pytest.approx(7.0)


def test_path_length_includes_a_rise():
    assert path_length({"segments": [line(0, 0, 3, 0, 0, 4)]}) == pytest.approx(5.0)


def test_path_length_of_a_semicircle_arc():
    arc = {"type": "arc", "start": {"x": 1, "y": 0}, "mid": {"x": 0, "y": 1}, "end": {"x": -1, "y": 0}}
    assert path_length({"segments": [arc]}) == pytest.approx(math.pi)


def test_path_length_of_a_clockwise_arc():
    arc = {"type": "arc", "start": {"x": -1, "y": 0}, "mid": {"x": 0, "y": 1}, "end": {"x": 1, "y": 0}}
    assert path_length({"segments": [arc]}) == pytest.approx(math.pi)


def test_path_length_of_an_unreadable_segment_is_none():
    assert path_length({"segments": [{"type": "line", "start": {"x": 0, "y": 0}}]}) is None


def sq(x, y, s=1.0):
    return [(x, y), (x + s, y), (x + s, y + s), (x, y + s)]


def test_overlap_area_of_offset_squares():
    assert overlap_area(sq(0, 0), sq(0.5, 0)) == pytest.approx(0.5)
    assert overlap_area(sq(0, 0), sq(0.5, 0.5)) == pytest.approx(0.25)


def test_overlap_area_of_disjoint_and_touching_squares():
    assert overlap_area(sq(0, 0), sq(2, 0)) == 0.0
    assert overlap_area(sq(0, 0), sq(1, 0)) < 1e-12


def test_overlap_area_of_an_l_shape_and_a_square():
    ell = [(0, 0), (2, 0), (2, 1), (1, 1), (1, 2), (0, 2)]
    assert overlap_area(ell, sq(0.5, 0.5, 1.0)) == pytest.approx(0.75)     # square minus the missing corner quarter
    assert overlap_area(ell, sq(1, 1, 1.0)) < 1e-12                        # the notch
    assert overlap_area(ell, sq(0, 0, 2.0)) == pytest.approx(3.0)


# ── robustness ───────────────────────────────────────────────────────────────

def test_malformed_opening_does_not_raise(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(width_m="wide", path_position=None))
    assert find(bundle, "opening-too-wide") == []


def test_malformed_entities_do_not_raise(bundle):
    edit(bundle / "paths" / "path-wall-south-gf.json", lambda p: p.update(segments=[{"type": "line"}]))
    edit(bundle / DETAIL, lambda d: d["geometry"].update(regions=[{"vertices": "nope"}, 7, {"material_id": "m", "vertices": [{"x": "a", "y": 1}] * 3}]))
    edit(bundle / CORNER, lambda j: j.update(elements="x", priority=5))
    (bundle / "elements" / "element-wall-east-gf.json").write_text("{not json")
    check_rules(bundle)


# ── the command line ─────────────────────────────────────────────────────────

KEYS = ["code", "path", "pointer", "message", "hint", "severity"]


def run(*args):
    return CliRunner().invoke(cli, list(args))


def test_check_json_on_an_oversized_opening(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(width_m=9.0))
    r = run("check", str(bundle), "--json")
    doc = json.loads(r.output)
    assert r.exit_code == 1 and doc["ok"] is False and doc["errors"] == 1
    assert all(list(p) == KEYS for p in doc["problems"])
    hit = next(p for p in doc["problems"] if p["code"] == "opening-too-wide")
    assert hit["pointer"] == "/width_m" and hit["severity"] == "error" and hit["hint"]


def test_check_on_a_clean_bundle_exits_zero(bundle):
    r = run("check", str(bundle), "--json")
    assert r.exit_code == 0 and json.loads(r.output)["problems"] == []


def test_validate_without_rules_reports_no_rule_codes(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(width_m=9.0))
    r = run("validate", str(bundle), "--json")
    assert r.exit_code == 0 and json.loads(r.output)["problems"] == []


def test_validate_rules_equals_check(bundle):
    edit(bundle / SOUTH_OPENING, lambda o: o.update(width_m=9.0))
    edit(bundle / CORNER, lambda j: j.update(rule="mitre"))
    a = run("validate", str(bundle), "--rules", "--json")
    b = run("check", str(bundle), "--json")
    assert a.exit_code == b.exit_code == 1
    assert json.loads(a.output) == json.loads(b.output)


def test_warnings_alone_exit_zero():
    nmb = REPO / "example" / "nmb-two-storey.oebf"
    r = run("check", str(nmb), "--json")
    doc = json.loads(r.output)
    assert r.exit_code == 0 and doc["ok"] is True and doc["errors"] == 0
    assert doc["warnings"] >= 1


# #293: every warning left on the NMB example was reviewed and accepted; the reason is in the junction's description.
NMB_ACCEPTED = {
    ("detail-profile-mismatch", "junctions/junction-balcony-connection-plan-2-ff.json", "/elements/1"),
    ("detail-profile-mismatch", "junctions/junction-balcony-connection-section-3-ff.json", "/elements/1"),
    ("detail-profile-mismatch", "junctions/junction-core-floor-plan-clt-3-ff.json", "/elements/0"),
    ("detail-profile-mismatch", "junctions/junction-core-floor-plan-clt-3-ff.json", "/elements/1"),
    ("detail-profile-mismatch", "junctions/junction-pen-internal-plan-3-ff.json", "/elements/0"),
    ("detail-profile-mismatch", "junctions/junction-pen-internal-plan-3-ff.json", "/elements/1"),
    ("detail-profile-mismatch", "junctions/junction-roof-rwp-south.json", "/elements/0"),
    ("detail-profile-mismatch", "junctions/junction-roof-rwp-south.json", "/elements/1"),
    ("detail-profile-mismatch", "junctions/junction-roof-svp-riser.json", "/elements/0"),
    ("detail-profile-mismatch", "junctions/junction-roof-svp-riser.json", "/elements/1"),
}


def test_nmb_example_has_only_the_accepted_warnings():
    nmb = REPO / "example" / "nmb-two-storey.oebf"
    got = {(p.code, p.path, p.pointer) for p in check_rules(nmb)}
    assert got == NMB_ACCEPTED
    for _, path, _ in NMB_ACCEPTED:
        assert "Accepted check warning (#293)" in load(nmb / path)["description"]
