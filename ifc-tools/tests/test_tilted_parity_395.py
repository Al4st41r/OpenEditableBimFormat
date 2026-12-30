"""The Python and browser importers read tilted bodies alike (#395): the same slabs, openings, meshes and warnings."""

import json
import re
import shutil
import subprocess
from pathlib import Path

import ifcopenshell
import pytest

from oebf.ifc_importer import import_ifc

TESTS = Path(__file__).parent
FIXTURES = TESTS.parents[1] / "fixtures" / "roof-slopes"
NAMES = ["level-part", "cut-mesh", "slanted-cut", "flat-slanted-cut", "square", "gable", "mono", "skew"]


def _docs(bundle, folder):
    return [json.loads(p.read_text(), parse_int=float) for p in sorted((bundle / folder).glob("*.json"))]


def _ring(bundle, path_id):
    segments = json.loads((bundle / "paths" / f"{path_id}.json").read_text(), parse_int=float)["segments"]
    return [(round(s["start"]["x"], 3), round(s["start"]["y"], 3)) for s in segments]


def _from_first(ring, slopes):
    """The outline from its least corner, with the slopes in step."""
    k = ring.index(min(ring))
    return ring[k:] + ring[:k], [None if s is None else round(s, 3) for s in slopes[k:] + slopes[:k]]


def _volume(symbol):
    v, total = symbol["mesh"]["vertices"], 0.0
    for t in symbol["mesh"]["triangles"]:
        a, b, c = (v[int(i)] for i in t)
        total += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2])
                  + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
    return round(total, 3)


def _read(bundle):
    """What a bundle holds, free of the ids, which the two importers write differently."""
    slabs, at = [], {}
    for s in _docs(bundle, "slabs"):
        ring = _ring(bundle, s["boundary_path_id"])
        key = (*map(str, _from_first(ring, s.get("edge_slopes_deg") or [None] * len(ring))),
               round(s["thickness_m"], 3), round(s["elevation_m"], 3), "edge_slopes_deg" in s)
        slabs.append(key)
        at[s["id"]] = key
    openings = [(at[o["host_element_id"]], str(sorted(_ring(bundle, o["boundary_path_id"])))) for o in _docs(bundle, "openings")]
    return {"slabs": sorted(slabs), "openings": sorted(openings), "elements": len(_docs(bundle, "elements")),
            "meshes": sorted(_volume(s) for s in _docs(bundle, "symbols") if "mesh" in s)}


def _reasons(text):
    return sorted(re.findall(r"(?:its body|its edges|\d+ cuts?) .*", text))


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
@pytest.mark.parametrize("name", NAMES)
def test_both_importers_read_a_tilted_body_alike(tmp_path, name, capsys):
    ifc = FIXTURES / f"foreign-{name}-mm.ifc"
    import_ifc(ifc, tmp_path / "py.oebf")
    printed = capsys.readouterr().out
    subprocess.run(["node", str(TESTS / "import_with_browser_importer.mjs"), str(ifc), str(tmp_path / "js.oebf")],
                   check=True, capture_output=True)
    result = json.loads((tmp_path / "js.oebf" / "result.json").read_text())
    assert _read(tmp_path / "py.oebf") == _read(tmp_path / "js.oebf")
    assert _reasons(printed) == _reasons("\n".join(result["warnings"]))


def test_one_cutter_through_the_bands_of_a_flat_slab_is_one_opening(tmp_path):
    ifc = ifcopenshell.open(str(FIXTURES / "foreign-flat-slanted-cut-mm.ifc"))
    (rep,) = ifc.by_type("IfcSlab")[0].Representation.Representations
    (cut,) = rep.Items
    upper, cutter = cut.FirstOperand, cut.SecondOperand
    cutter.ExtrudedDirection = ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0])
    x, y, z = upper.Position.Location.Coordinates
    lower = ifc.create_entity("IfcExtrudedAreaSolid", SweptArea=upper.SweptArea, Depth=upper.Depth,
                              ExtrudedDirection=upper.ExtrudedDirection, Position=ifc.create_entity(
                                  "IfcAxis2Placement3D",
                                  Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[x, y, z - upper.Depth])))
    rep.Items = [cut, ifc.create_entity("IfcBooleanResult", Operator="DIFFERENCE", FirstOperand=lower, SecondOperand=cutter)]
    path = tmp_path / "bands.ifc"
    ifc.write(str(path))
    import_ifc(path, tmp_path / "py.oebf")
    bundles = [tmp_path / "py.oebf"]
    if shutil.which("node"):
        subprocess.run(["node", str(TESTS / "import_with_browser_importer.mjs"), str(path), str(tmp_path / "js.oebf")],
                       check=True, capture_output=True)
        bundles.append(tmp_path / "js.oebf")
    for bundle in bundles:
        assert len(_docs(bundle, "openings")) == 1
        (slab,) = _docs(bundle, "slabs")
        assert slab["thickness_m"] == pytest.approx(0.4)
