"""Both IFC importers read a file Archicad itself wrote the same way (#346): the same products, kinds, types,
descriptions, properties and classifications; and, for the committed extract, the same geometry.

The committed file is a CC BY extract (fixtures/archicad/README.md). Project files can be put in the ignored folder
fixtures/unlicensed/archicad (or $OEBF_IFC_SAMPLES/archicad); those over 8 MB run only with OEBF_SLOW=1."""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

FIXTURES = Path(__file__).parent / "fixtures"
EXTRACT = FIXTURES / "archicad" / "schependomlaan-extract.ifc"
LOCAL = Path(os.environ.get("OEBF_IFC_SAMPLES") or FIXTURES / "unlicensed") / "archicad"
SCRIPT = Path(__file__).with_name("import_with_browser_importer.mjs")
SLOW_BYTES = 8_000_000
KINDS = ("elements", "slabs", "objects", "openings", "spaces")
# ids are made differently by the two importers (imp-, object-), so what they point at is compared instead
IDS = {"id", "path_id", "boundary_path_id", "profile_id", "symbol_id", "host_element_id", "provenance"}
# what a product is, as opposed to its geometry
WHAT = {"kind", "type", "ifc_type", "function", "description", "properties", "classifications", "parent_group_id",
        "source", "host"}
TOL = 1e-3   # 1 mm

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _files():
    yield pytest.param(EXTRACT, id=EXTRACT.stem)
    for path in sorted(LOCAL.glob("*.ifc")):
        slow = path.stat().st_size > SLOW_BYTES and not os.environ.get("OEBF_SLOW")
        yield pytest.param(path, id=path.stem, marks=[pytest.mark.skipif(slow, reason="large file: set OEBF_SLOW=1")])


@pytest.fixture(scope="module", params=_files())
def both(request, tmp_path_factory):
    """(IFC file, Python bundle, browser bundle), the two imports run at the same time."""
    out = tmp_path_factory.mktemp("archicad")
    py, js = out / "py.oebf", out / "js.oebf"
    with subprocess.Popen(["node", str(SCRIPT), str(request.param), str(js)], stderr=subprocess.PIPE, text=True) as node:
        import_ifc(request.param, py)
        _, err = node.communicate()
    assert node.returncode == 0, err
    return request.param, py, js


def _read(bundle, folder, name):
    return json.loads((bundle / folder / f"{name}.json").read_text())


def _path(bundle, doc, key):
    """A path without its direction: whether it is closed, and its segments, each from its lower end, in order."""
    path = _read(bundle, "paths", doc[key])
    segments = []
    for seg in path["segments"]:
        ends = sorted([round(v, 3) + 0.0 for v in seg[k].values()] for k in ("start", "end"))
        segments.append([seg["type"], *ends, seg.get("mid")])
    return {"closed": path.get("closed", False), "segments": sorted(segments, key=lambda s: s[:3])}


def _profile(bundle, doc):
    profile = _read(bundle, "profiles", doc["profile_id"])
    return {k: profile.get(k) for k in ("width", "origin", "height_limit_m")} | {
        "layers": [(a["material_id"], a.get("thickness"), a["function"]) for a in profile.get("assembly", [])]}


def _symbol(bundle, doc):
    """A symbol by its size; a mesh also by its extent (the engines may triangulate a face differently)."""
    symbol = _read(bundle, "symbols", doc["symbol_id"])
    out = {"definition": symbol["geometry_definition"], "parameters": symbol.get("parameters")}
    if "mesh" in symbol:
        axes = list(zip(*symbol["mesh"]["vertices"]))
        out |= {"min": [min(a) for a in axes], "max": [max(a) for a in axes], "material": symbol["mesh"]["material_id"]}
    return out


def _products(bundle):
    """GlobalId -> what the bundle holds of the product, without the ids each importer makes."""
    out = {}
    for kind in KINDS:
        for file in (bundle / kind).glob("*.json"):
            doc = json.loads(file.read_text())
            got = {k: v for k, v in doc.items() if k not in IDS}
            got["kind"] = kind
            got["source"] = {k: doc["provenance"].get(k) for k in ("application", "ifc_class")}
            for key in ("path_id", "boundary_path_id"):
                if key in doc and kind != "openings":
                    got["path"] = _path(bundle, doc, key)
            if "profile_id" in doc:
                got["profile"] = _profile(bundle, doc)
            if "symbol_id" in doc:
                got["symbol"] = _symbol(bundle, doc)
            if "host_element_id" in doc:
                host = next(bundle / k / f"{doc['host_element_id']}.json" for k in ("elements", "slabs", "objects")
                            if (bundle / k / f"{doc['host_element_id']}.json").exists())
                got["host"] = json.loads(host.read_text())["provenance"]["global_id"]
            out[doc["provenance"]["global_id"]] = got
    return out


def _differences(a, b, where=""):
    """The places two JSON values differ, numbers compared within TOL."""
    if isinstance(a, dict) and isinstance(b, dict):
        return [d for k in sorted(a.keys() | b.keys()) for d in _differences(a.get(k), b.get(k), f"{where}.{k}")]
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)) and len(a) == len(b):
        return [d for i, (x, y) in enumerate(zip(a, b)) for d in _differences(x, y, f"{where}[{i}]")]
    numbers = all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (a, b))
    if (abs(a - b) <= TOL) if numbers else a == b and type(a) is type(b):
        return []
    return [f"{where}: Python {a!r}, browser {b!r}"]


def _compare(py, js, wanted):
    """Fails with a list of the differences in the keys `wanted` accepts, product by product."""
    a, b = _products(py), _products(js)
    assert a, "nothing was imported"
    assert a.keys() == b.keys()
    found = [f"{guid} {a[guid]['source']['ifc_class']}.{key}{d}" for guid in a for key in sorted(a[guid].keys() | b[guid].keys())
             if wanted(key) for d in _differences(a[guid].get(key), b[guid].get(key))]
    assert not found, f"{len(found)} differences:\n" + "\n".join(found[:40])


def test_both_importers_give_the_same_products_and_properties(both):
    _, py, js = both
    _compare(py, js, WHAT.__contains__)


def test_both_importers_give_the_extract_the_same_geometry(both):
    file, py, js = both
    if file != EXTRACT:
        pytest.skip("irregular bodies of a whole project are approximated differently (#377)")
    _compare(py, js, lambda key: key not in WHAT)


def test_both_importers_map_the_properties_to_the_same_sets(both):
    _, py, js = both
    a, b = (_read(bundle, "ifc", "mapping")["property_sets"] for bundle in (py, js))
    assert a == b


def test_the_import_is_a_valid_bundle(both):
    assert [p for p in validate_bundle(both[1]) if p.severity == "error"] == []


def test_the_extract_keeps_what_archicad_wrote(tmp_path):
    import_ifc(EXTRACT, tmp_path / "out.oebf")
    got = _products(tmp_path / "out.oebf")
    assert {p["source"]["application"] for p in got.values()} == {"ArchiCAD-64 18.0.0"}
    assert len({p["properties"]["layer"] for p in got.values() if "layer" in p.get("properties", {})}) >= 8
    assert any(p.get("classifications") for p in got.values())
    # "Bounding Box: On" writes a box beside each body: the faceted column is still read from its body, not the box
    column = got["03akWG6jD5YvV25Iim327M"]
    assert (column["kind"], column["symbol"]["definition"]) == ("objects", "mesh")
    # one property has one key, also when a later product has another set with a property of that name
    assert {got[g]["properties"]["type"] for g in ("1xjGgwmzP23uthLfXurB67", "0WtDl5Fx1CGO$F0RJCi8b$")} == {"Door", "Window"}
