"""Write tests/fixtures/buildingsmart/outcomes.json: what the Python importer's import report gives per IFC class for each
buildingSMART file (#298, #317). The browser importer is checked against it (viewer/src/ifc/importOutcomes.test.js).
Usage, from ifc-tools/: uv run python scripts/build_import_outcomes.py [--check]"""

import json
import sys
import tempfile
from pathlib import Path

from oebf.ifc_importer import import_ifc

DIR = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "buildingsmart"
OUT = DIR / "outcomes.json"
ABOUT = ("What the Python importer's import report gives per IFC class for each file (#298, #317). "
         "viewer/src/ifc/importOutcomes.test.js checks the browser importer against it; "
         "regenerate with ifc-tools/scripts/build_import_outcomes.py.")


def outcomes_for(ifc_path: Path) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        report = import_ifc(ifc_path, Path(tmp) / "out.oebf")
    return {row["ifc_class"]: {k: v for k, v in row.items() if k not in ("ifc_class", "folded_into")}
            for row in report.classes()}


def render() -> str:
    files = {p.name: outcomes_for(p) for p in sorted(DIR.glob("*.ifc"))}
    return json.dumps({"about": ABOUT, "files": files}, indent=2, sort_keys=True) + "\n"


def main() -> int:
    text = render()
    if "--check" in sys.argv:
        if not OUT.exists() or OUT.read_text() != text:
            print(f"{OUT} is out of date: run uv run python scripts/build_import_outcomes.py", file=sys.stderr)
            return 1
        return 0
    OUT.write_text(text)
    print(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
