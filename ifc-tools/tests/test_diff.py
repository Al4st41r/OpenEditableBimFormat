"""oebf diff (#304): the shared conformance cases, and the command on real bundles."""

import json
import shutil
from pathlib import Path

import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.diff import diff_files, format_diff_text, read_bundle_files

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "spec" / "diff-cases.json").read_text(encoding="utf-8"))["cases"]
EXAMPLE = ROOT / "example" / "terraced-house.oebf"
ARCHIVE = ROOT / "viewer" / "public" / "terraced-house.oebfz"


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_conformance_case(case):
    result = diff_files(case["a"], case["b"])
    assert result == case["expected"]
    assert format_diff_text(result) == case["text"]


def test_bool_is_not_a_number():
    a = {"x.json": json.dumps({"id": "x", "v": True})}
    b = {"x.json": json.dumps({"id": "x", "v": 1})}
    assert diff_files(a, b)["entities"][0]["changes"] == [{"op": "replace", "pointer": "/v", "old": True, "new": 1}]


def test_int_and_float_are_equal():
    a = {"x.json": '{"id": "x", "v": 0}'}
    b = {"x.json": '{"id": "x", "v": 0.0}'}
    assert diff_files(a, b)["identical"]


def test_binary_file_changes_have_no_lines():
    result = diff_files({"f.bin": b"\xff\x00"}, {"f.bin": b"\xff\x01"})
    assert result["entities"] == [{"status": "changed", "type": "File", "id": "f.bin", "path": "f.bin", "geometry": []}]


def run(*args):
    return CliRunner().invoke(cli, ["diff", *map(str, args)])


@pytest.fixture
def bundles(tmp_path):
    a, b = tmp_path / "a.oebf", tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, a)
    shutil.copytree(EXAMPLE, b)
    return a, b


def move_wall(bundle, dx=0.6):
    f = bundle / "paths" / "path-wall-south-gf.json"
    data = json.loads(f.read_text(encoding="utf-8"))

    def shift(node):
        if isinstance(node, dict):
            if "x" in node and "y" in node:
                node["x"] = round(node["x"] + dx, 6)
            for v in node.values():
                shift(v)
        elif isinstance(node, list):
            for v in node:
                shift(v)

    shift(data["segments"])
    f.write_text(json.dumps(data, indent=2), encoding="utf-8")


def test_cli_moved_wall_text(bundles):
    a, b = bundles
    move_wall(b)
    r = run(a, b)
    assert r.exit_code == 1
    assert "moved 0.6 m east" in r.output
    assert "~ Path path-wall-south-gf  paths/path-wall-south-gf.json" in r.output
    assert r.output.endswith("1 changed, 0 added, 0 removed\n")


def test_cli_moved_wall_json(bundles):
    a, b = bundles
    move_wall(b)
    r = run(a, b, "--json")
    assert r.exit_code == 1
    doc = json.loads(r.output)
    assert list(doc)[:2] == ["a", "b"] and doc["a"] == str(a) and doc["b"] == str(b)
    assert doc["identical"] is False
    (entity,) = doc["entities"]
    assert entity["geometry"][0] == "moved 0.6 m east"


def test_cli_identical(bundles):
    a, b = bundles
    r = run(a, b)
    assert r.exit_code == 0
    assert "No differences" in r.output
    r = run(a, b, "--json")
    assert r.exit_code == 0 and json.loads(r.output)["identical"] is True


def test_folder_and_packed_archive_are_identical():
    r = run(EXAMPLE, ARCHIVE)
    assert r.exit_code == 0, r.output


def test_unreadable_bundle_exits_2(tmp_path):
    missing = tmp_path / "nope.oebf"
    r = CliRunner().invoke(cli, ["diff", str(EXAMPLE), str(missing)])
    assert r.exit_code == 2
    r = run(EXAMPLE, missing, "--json")
    assert r.exit_code == 2 and "error" in json.loads(r.output)
    junk = tmp_path / "junk.oebfz"
    junk.write_bytes(b"not an archive")
    assert run(EXAMPLE, junk).exit_code == 2


def test_dotfiles_and_schema_folder_are_ignored(bundles):
    a, b = bundles
    (b / ".DS_Store").write_text("x")
    (b / "profiles" / ".hidden.json").write_text('{"id": "h"}')
    (b / "schema" / "extra.schema.json").write_text("{}")
    (b / "schema" / "path.schema.json").write_text("changed")
    assert "schema/path.schema.json" not in read_bundle_files(b)
    assert not any(p.startswith(".") or "/." in p for p in read_bundle_files(b))
    assert run(a, b).exit_code == 0
