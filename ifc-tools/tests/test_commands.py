"""test_commands.py — `oebf apply` and the command language in spec/commands.json (design section 2.10, item 10)."""

import json
import pathlib
import shutil

import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.commands import CommandError, apply_commands, catalogue
from oebf.validate import validate_bundle

REPO = pathlib.Path(__file__).parent.parent.parent
EXAMPLE = REPO / "example" / "terraced-house.oebf"


@pytest.fixture
def bundle(tmp_path):
    dst = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, dst)
    return dst


def snapshot(b):
    return {str(p.relative_to(b)): p.read_bytes() for p in b.rglob("*") if p.is_file()}


GARDEN = [
    {"command": "add_path", "id": "path-wall-garden", "description": "Garden wall centreline", "points": [[0, 8.5], [5.4, 8.5]]},
    {"command": "add_element", "id": "element-wall-garden", "path_id": "path-wall-garden", "profile_id": "profile-cavity-250", "description": "Garden wall"},
]


def test_every_documented_example_is_a_valid_command():
    for name, spec in catalogue().items():
        assert spec["example"]["command"] == name
        assert set(spec["example"]) - {"command"} <= set(spec["parameters"])
        assert {k for k, p in spec["parameters"].items() if p.get("required")} <= set(spec["example"])


def test_adding_a_path_and_an_element_gives_a_valid_bundle(bundle):
    result = apply_commands(bundle, {"commands": GARDEN})
    assert result.written and result.problems == []
    assert validate_bundle(bundle) == []
    model = json.loads((bundle / "model.json").read_text())
    assert "element-wall-garden" in model["elements"]
    storey = model["hierarchy"]["children"][0]["children"][0]["children"][0]
    assert "element-wall-garden" in storey["children"]
    path = json.loads((bundle / "paths" / "path-wall-garden.json").read_text())
    assert path["segments"][0]["end"] == {"x": 5.4, "y": 8.5, "z": 0.0}


def test_a_closed_path_gets_a_closing_segment(bundle):
    apply_commands(bundle, [{"command": "add_path", "id": "path-box", "closed": True, "points": [[0, 0], [1, 0], [1, 1]]}])
    path = json.loads((bundle / "paths" / "path-box.json").read_text())
    assert len(path["segments"]) == 3 and path["closed"] is True


def test_set_profile_and_remove_element(bundle):
    apply_commands(bundle, GARDEN)
    apply_commands(bundle, [{"command": "remove_element", "element_id": "element-wall-garden"}])
    assert not (bundle / "elements" / "element-wall-garden.json").exists()
    assert "element-wall-garden" not in json.loads((bundle / "model.json").read_text())["elements"]
    # the path was left behind, so the bundle is still valid
    assert validate_bundle(bundle) == []
    el = json.loads((bundle / "elements" / "element-wall-south-gf.json").read_text())
    other = "profile-copy"
    prof = json.loads((bundle / "profiles" / f"{el['profile_id']}.json").read_text())
    (bundle / "profiles" / f"{other}.json").write_text(json.dumps({**prof, "id": other, "svg_file": f"profiles/{other}.svg"}))
    shutil.copy(bundle / "profiles" / f"{el['profile_id']}.svg", bundle / "profiles" / f"{other}.svg")
    apply_commands(bundle, [{"command": "set_element_profile", "element_id": el["id"], "profile_id": other}])
    assert json.loads((bundle / "elements" / "element-wall-south-gf.json").read_text())["profile_id"] == other


@pytest.mark.parametrize("cmds, message", [
    ([{"command": "make_tea"}], "unknown command"),
    ([{"command": "add_path", "id": "Bad Id", "points": [[0, 0], [1, 0]]}], "not a valid slug"),
    ([{"command": "add_path", "id": "path-x", "points": [[0, 0]]}], "not a valid points"),
    ([{"command": "add_path", "id": "path-x"}], "missing points"),
    ([{"command": "add_path", "id": "path-x", "points": [[0, 0], [1, 0]], "colour": "red"}], "unknown parameter"),
    ([{"command": "add_element", "id": "element-x", "path_id": "path-nope", "profile_id": "profile-cavity-250", "description": "x"}], "does not exist"),
    ([{"command": "set_element_profile", "element_id": "element-nope", "profile_id": "profile-cavity-250"}], "does not exist"),
])
def test_a_bad_command_writes_nothing(bundle, cmds, message):
    before = snapshot(bundle)
    with pytest.raises(CommandError, match=message):
        apply_commands(bundle, cmds)
    assert snapshot(bundle) == before


def test_a_later_failure_undoes_the_earlier_commands(bundle):
    before = snapshot(bundle)
    with pytest.raises(CommandError):
        apply_commands(bundle, GARDEN + [{"command": "remove_element", "element_id": "element-nope"}])
    assert snapshot(bundle) == before


def test_commands_that_leave_a_new_problem_write_nothing(bundle):
    before = snapshot(bundle)
    # the junctions at the corners refer to this wall, so removing it would break them
    result = apply_commands(bundle, [{"command": "remove_element", "element_id": "element-wall-south-gf"}])
    assert not result.written
    assert any("element-wall-south-gf" in p.message for p in result.problems)
    assert snapshot(bundle) == before


def test_dry_run_checks_without_writing(bundle):
    before = snapshot(bundle)
    result = apply_commands(bundle, GARDEN, dry_run=True)
    assert not result.written and result.problems == [] and len(result.applied) == 2
    assert snapshot(bundle) == before


def test_the_cli_applies_and_reports(bundle, tmp_path):
    f = tmp_path / "c.json"
    f.write_text(json.dumps({"commands": GARDEN}))
    out = CliRunner().invoke(cli, ["apply", str(bundle), str(f)])
    assert out.exit_code == 0 and "Applied 2 command(s)" in out.output
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"commands": [{"command": "nope"}]}))
    out = CliRunner().invoke(cli, ["apply", str(bundle), str(bad)])
    assert out.exit_code == 1 and "Not applied" in out.output


def test_dry_run_lists_the_files_it_would_write(bundle):
    before = snapshot(bundle)
    result = apply_commands(bundle, GARDEN, dry_run=True)
    files = dict((rel, status) for status, rel in result.files)
    assert files["paths/path-wall-garden.json"] == "added"
    assert files["model.json"] == "changed"
    assert result.files == sorted(result.files, key=lambda t: (t[1], t[0]))
    assert snapshot(bundle) == before


def test_real_run_fills_files_too(bundle):
    result = apply_commands(bundle, GARDEN)
    assert result.written and ("added", "paths/path-wall-garden.json") in result.files


def test_cli_dry_run_prints_would_write(bundle, tmp_path):
    f = tmp_path / "c.json"
    f.write_text(json.dumps({"commands": GARDEN}))
    out = CliRunner().invoke(cli, ["apply", str(bundle), str(f), "--dry-run"])
    assert out.exit_code == 0 and "Would write:" in out.output
    assert "  added    paths/path-wall-garden.json" in out.output
    out = CliRunner().invoke(cli, ["apply", str(bundle), str(f)])
    assert out.exit_code == 0 and "Wrote:" in out.output


# ── add_opening and add_object (#306): shared with viewer/src/editor/aiCommands.test.js ─────────────────────

CASES = json.loads((REPO / "spec" / "command-cases.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_command_conformance_case(bundle, case):
    for rel, data in case.get("setup", {}).items():
        (bundle / rel).write_text(json.dumps(data))
    expected = case["expected"]
    if "error" in expected:
        before = snapshot(bundle)
        with pytest.raises(CommandError) as exc:
            apply_commands(bundle, case["commands"])
        assert str(exc.value) == expected["error"]
        assert snapshot(bundle) == before
        return
    result = apply_commands(bundle, case["commands"])
    assert result.written and result.problems == []
    assert result.applied == expected["messages"]
    for rel, data in expected["files"].items():
        assert json.loads((bundle / rel).read_text()) == data
    model = json.loads((bundle / "model.json").read_text())
    for key, ids in expected["model"].items():
        assert set(ids) <= set(model[key])


def test_an_object_joins_its_storey_and_the_bundle_stays_valid(bundle):
    apply_commands(bundle, [
        {"command": "add_opening", "id": "opening-d02", "host_element_id": "element-wall-north-gf", "point": [4.2, 8.5], "width_m": 0.9, "height_m": 2.1},
        {"command": "add_object", "id": "object-door-d02", "symbol_id": "symbol-door-single", "host_element_id": "element-wall-north-gf", "opening_id": "opening-d02"},
    ])
    assert validate_bundle(bundle) == []
    model = json.loads((bundle / "model.json").read_text())
    storey = model["hierarchy"]["children"][0]["children"][0]["children"][0]
    assert "object-door-d02" in storey["children"]
    assert "opening-d02" not in storey["children"]


def test_a_point_on_an_off_centre_wall_may_reach_its_further_face(bundle):
    prof = json.loads((bundle / "profiles" / "profile-cavity-250.json").read_text())
    prof["origin"]["x"] = 0.0      # the whole wall lies to one side of its path
    (bundle / "profiles" / "profile-cavity-250.json").write_text(json.dumps(prof))
    cmd = {"command": "add_opening", "id": "opening-w01", "host_element_id": "element-wall-south-gf", "width_m": 1.0, "height_m": 1.0}
    result = apply_commands(bundle, [{**cmd, "point": [1.2, 0.25]}], dry_run=True)
    assert result.problems == []
    with pytest.raises(CommandError, match=r"within 0.29 m \(its further face"):
        apply_commands(bundle, [{**cmd, "point": [1.2, 0.35]}])


def test_the_point_moves_with_the_wall_it_names(bundle):
    """The #128 T8 failure: the position is resolved against the host path as it is when the command runs."""
    path = json.loads((bundle / "paths" / "path-wall-south-gf.json").read_text())
    path["segments"][0]["start"]["x"] = 6.0          # the east wall moved 600 mm east
    (bundle / "paths" / "path-wall-south-gf.json").write_text(json.dumps(path))
    apply_commands(bundle, [{"command": "add_opening", "id": "opening-w01", "host_element_id": "element-wall-south-gf",
                             "point": [1.2, 0], "width_m": 1.2, "height_m": 1.2}], dry_run=False)
    assert json.loads((bundle / "openings" / "opening-w01.json").read_text())["path_position"] == 4.2
