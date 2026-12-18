"""outcomes.json is the per-class import outcome of each buildingSMART file, shared with the browser importer's tests (#317).
This keeps the Python importer in step with it."""

import json
import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
from build_import_outcomes import outcomes_for  # noqa: E402

DIR = pathlib.Path(__file__).parent / "fixtures" / "buildingsmart"
EXPECTED = json.loads((DIR / "outcomes.json").read_text())["files"]


def test_every_file_has_outcomes():
    assert sorted(EXPECTED) == sorted(p.name for p in DIR.glob("*.ifc"))


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_python_import_matches_outcomes(name):
    actual = outcomes_for(DIR / name)
    assert actual == EXPECTED[name], (
        f"{name}: the import report differs from outcomes.json. If the change is intended, run "
        "`cd ifc-tools && uv run python scripts/build_import_outcomes.py` and commit the result.")
