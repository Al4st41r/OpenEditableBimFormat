"""
The schema ids moved from oebf://schema/0.1/<name> to https urls. Bundles written before the move, and bundles
part-way through it, must still validate.
"""

import json
import pathlib
import re
import shutil

import pytest

from oebf.validate import SCHEMA_BASE, schema_id, validate_bundle

EXAMPLE = pathlib.Path(__file__).parent.parent.parent / "example" / "terraced-house.oebf"
HTTPS_ID = re.compile(re.escape(SCHEMA_BASE) + r"([^/\"]+)/([a-z0-9-]+)\.schema\.json")


def make_legacy(files):
    """Rewrite every https schema id in the files to the oebf:// form."""
    changed = 0
    for f in files:
        text, n = HTTPS_ID.subn(r"oebf://schema/\1/\2", f.read_text())
        f.write_text(text)
        changed += n
    return changed


def schema_files(bundle):
    return sorted((bundle / "schema").glob("*.schema.json"))


def entity_files(bundle):
    return sorted(f for f in bundle.rglob("*.json") if f.parent.name != "schema")


@pytest.fixture
def bundle(tmp_path):
    dst = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, dst)
    return dst


@pytest.mark.parametrize("old_schemas,old_entities", [(True, True), (True, False), (False, True)],
                         ids=["legacy", "old-schemas", "old-entities"])
def test_legacy_and_mixed_bundles_validate(bundle, old_schemas, old_entities):
    if old_schemas:
        assert make_legacy(schema_files(bundle))
    if old_entities:
        assert make_legacy(entity_files(bundle))
    assert validate_bundle(bundle) == []


def test_legacy_ids_are_still_checked_against_the_schema(bundle):
    make_legacy(schema_files(bundle) + entity_files(bundle))
    for rel in ("manifest.json", "materials/library.json", "elements/element-wall-south-gf.json"):
        doc = json.loads((bundle / rel).read_text())
        doc["not_a_field"] = 1
        if rel == "materials/library.json":
            doc["materials"] = [{"id": 1}]
        (bundle / rel).write_text(json.dumps(doc))
    found = {p.path for p in validate_bundle(bundle) if p.code == "schema"}
    assert found == {"manifest.json", "materials/library.json", "elements/element-wall-south-gf.json"}


def test_schema_id_maps_only_the_legacy_form():
    https = SCHEMA_BASE + "0.1/ifc-mapping.schema.json"
    assert schema_id("oebf://schema/0.1/ifc-mapping") == https
    for other in (https, "oebf://schema/0.1", "http://example.com/x", None, 3):
        assert schema_id(other) == other


def test_schemas_carry_the_licence_identifier():
    root = EXAMPLE.parent.parent
    files = sorted((root / "spec" / "schema").glob("*.schema.json"))
    files += sorted((root / "example").glob("*.oebf/schema/oebf-schema.json"))
    missing = [str(f.relative_to(root)) for f in files
               if "SPDX-License-Identifier: Apache-2.0" not in json.loads(f.read_text()).get("$comment", "")]
    assert files and missing == []
