"""Write tests/fixtures/buildingsmart/outcomes.json and colours.json. outcomes.json: what the Python importer's import report gives per IFC class for each
buildingSMART file (#298, #317). The browser importer is checked against it (viewer/src/ifc/importOutcomes.test.js).
colours.json: the material colours the Python importer takes from each file's surface styles (the browser importer is
checked against it in viewer/src/ifc/importColours.test.js).
Usage, from ifc-tools/: uv run python scripts/build_import_outcomes.py [--check]"""

import json
import sys
import tempfile
from pathlib import Path

from oebf.ifc_importer import import_ifc

DIR = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "buildingsmart"
OUT = DIR / "outcomes.json"
COLOURS_OUT = DIR / "colours.json"
ABOUT = ("What the Python importer's import report gives per IFC class for each file (#298, #317). "
         "viewer/src/ifc/importOutcomes.test.js checks the browser importer against it; "
         "regenerate with ifc-tools/scripts/build_import_outcomes.py.")
COLOURS_ABOUT = ("The colour each material gets from the surface styles in each file: colour_hex, opacity (only when "
                 "transparent), source (material: its own style; products: the most common colour of the products that "
                 "use it), products (votes) and other_colours (the losing colours, hex: count). A material not listed "
                 "stays #888888. viewer/src/ifc/importColours.test.js checks the browser importer against it; "
                 "regenerate with ifc-tools/scripts/build_import_outcomes.py.")


def import_report(ifc_path: Path):
    with tempfile.TemporaryDirectory() as tmp:
        return import_ifc(ifc_path, Path(tmp) / "out.oebf")


def outcomes_for(ifc_path: Path) -> dict:
    report = import_report(ifc_path)
    return {row["ifc_class"]: {k: v for k, v in row.items() if k not in ("ifc_class", "folded_into")}
            for row in report.classes()}


def colours_for(ifc_path: Path) -> dict:
    return {e["material"]: {k: v for k, v in e.items() if k != "material"} for e in import_report(ifc_path).colours}


def render() -> dict:
    paths = sorted(DIR.glob("*.ifc"))
    dump = lambda doc: json.dumps(doc, indent=2, sort_keys=True) + "\n"
    return {OUT: dump({"about": ABOUT, "files": {p.name: outcomes_for(p) for p in paths}}),
            COLOURS_OUT: dump({"about": COLOURS_ABOUT, "files": {p.name: colours_for(p) for p in paths}})}


def main() -> int:
    rendered = render()
    if "--check" in sys.argv:
        stale = [out for out, text in rendered.items() if not out.exists() or out.read_text() != text]
        for out in stale:
            print(f"{out} is out of date: run uv run python scripts/build_import_outcomes.py", file=sys.stderr)
        return 1 if stale else 0
    for out, text in rendered.items():
        out.write_text(text)
        print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
