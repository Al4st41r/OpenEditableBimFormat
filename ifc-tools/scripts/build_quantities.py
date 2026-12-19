"""Write tests/fixtures/buildingsmart/quantities.json: the source quantities (#321) the Python importer keeps from
each buildingSMART file, by product GlobalId, and their ifc/mapping.json entries. test_ifc_quantities.py and
viewer/src/ifc/ifcQuantities.test.js check both importers against it.

    uv run python scripts/build_quantities.py
"""

import json
import tempfile
from pathlib import Path

from oebf.ifc_importer import import_ifc

BSI = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "buildingsmart"
DIRS = ("elements", "slabs", "objects", "openings")


def kept_quantities(path: Path) -> dict:
    """{"products": {global_id: {key: value}}, "mapping": {key: entry}} for one file's import."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "out.oebf"
        import_ifc(path, out)
        mp = out / "ifc" / "mapping.json"
        sets = json.loads(mp.read_text())["property_sets"] if mp.exists() else {}
        mapping = {k: v for k, v in sets.items() if "quantity" in v}
        products = {}
        for d in DIRS:
            for f in sorted((out / d).glob("*.json")) if (out / d).is_dir() else []:
                doc = json.loads(f.read_text())
                gid = (doc.get("provenance") or {}).get("global_id")
                q = {k: v for k, v in (doc.get("properties") or {}).items() if k in mapping}
                if gid and q:
                    products[gid] = dict(sorted(q.items()))
    return {"products": dict(sorted(products.items())), "mapping": dict(sorted(mapping.items()))}


def main():
    files = {p.name: kept_quantities(p) for p in sorted(BSI.glob("*.ifc"))}
    doc = {"about": "Source quantities (IfcElementQuantity, #321) each importer keeps, in SI units, by product GlobalId, "
                    "with their ifc/mapping.json entries. Regenerate with ifc-tools/scripts/build_quantities.py.",
           "files": files}
    (BSI / "quantities.json").write_text(json.dumps(doc, indent=2) + "\n")
    for name, f in files.items():
        print(f"{name}: {len(f['products'])} products, {sum(len(q) for q in f['products'].values())} values")


if __name__ == "__main__":
    main()
