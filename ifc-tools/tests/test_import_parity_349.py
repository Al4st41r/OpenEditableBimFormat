"""A free-standing object comes back from IFC the same whichever exporter wrote the file and whichever importer reads it
(#349): the object, its symbol and its array."""
import shutil
import subprocess
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.geometry
import ifcopenshell.util.placement as placement
import numpy as np
import pytest

from test_free_objects_316 import _by_oebf_id
from test_ifc_free_objects_349 import ARRAY, _bundle, _doc, _export
from test_import_parity_339 import _both

EXPORT = Path(__file__).with_name("export_with_browser_exporter.mjs")
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _file(bundle, tmp_path, exporter):
    if exporter == "python":
        return _export(bundle, tmp_path)
    path = tmp_path / "js.ifc"
    run = subprocess.run(["node", str(EXPORT), str(bundle), str(path)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    return ifcopenshell.open(str(path))


@pytest.mark.parametrize("exporter", ["python", "browser"])
def test_both_importers_restore_the_object_as_it_was(tmp_path, exporter):
    bundle = _bundle(tmp_path, array=ARRAY)
    want = _doc(bundle / "objects" / "object-table.json")
    for out in _both(tmp_path, _file(bundle, tmp_path, exporter)):
        got = _doc(out / "objects" / "object-table.json")
        assert got.pop("provenance")["ifc_class"] == "IfcFurniture"
        assert got == want
        assert _doc(out / "symbols" / "symbol-table.json") == _doc(bundle / "symbols" / "symbol-table.json")


@pytest.mark.parametrize("exporter", ["python", "browser"])
def test_both_importers_read_the_same_move_and_turn(tmp_path, exporter):
    """Every instance turned 90 degrees about the origin and moved, as another tool would."""
    ifc = _file(_bundle(tmp_path, array=ARRAY), tmp_path, exporter)
    by = np.array([[0, -1, 0, 1.5], [1, 0, 0, -2.0], [0, 0, 1, 0.25], [0, 0, 0, 1]], dtype=float)
    for product in _by_oebf_id(ifc, "object-table"):
        ifcopenshell.api.geometry.edit_object_placement(
            ifc, product=product, matrix=by @ placement.get_local_placement(product.ObjectPlacement))
    for out in _both(tmp_path, ifc):
        got = _doc(out / "objects" / "object-table.json")
        assert got["position"] == pytest.approx({"x": -1.5, "y": 0.0, "z": 0.35})
        assert got["rotation_deg"] == pytest.approx(120)
        assert got["array"] == ARRAY
