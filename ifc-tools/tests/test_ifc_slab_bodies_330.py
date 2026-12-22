"""Slabs and roofs whose shape cannot be read keep their material (#330), and the slabs of the buildingSMART
architecture files import as slabs.json says."""

import json
import math
from pathlib import Path

import ifcopenshell
import pytest

from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

SLAB_IFC = Path(__file__).resolve().parents[2] / "fixtures" / "ifc" / "slab-outline.ifc"
DIR = Path(__file__).parent / "fixtures" / "buildingsmart"
EXPECTED = json.loads((DIR / "slabs.json").read_text())["files"]
WARNING = "it has no body shape; it was given a 1 m placeholder path"


def _read(path):
    return json.loads(path.read_text())


def _import_bodiless(tmp_path, with_material):
    model = ifcopenshell.open(str(SLAB_IFC))
    for slab in model.by_type("IfcSlab"):
        slab.Representation = None
    if not with_material:
        for rel in model.by_type("IfcRelAssociatesMaterial"):
            model.remove(rel)
    model.write(str(tmp_path / "in.ifc"))
    out = tmp_path / "out.oebf"
    import_ifc(tmp_path / "in.ifc", out)
    assert not list(out.glob("slabs/*.json"))
    [element] = [_read(f) for f in out.glob("elements/*.json")]
    assert element["ifc_type"] == "IfcSlab"
    return out, element


def test_a_bodiless_slab_keeps_its_material(tmp_path, capsys):
    out, element = _import_bodiless(tmp_path, with_material=True)
    profile = _read(out / "profiles" / f"{element['profile_id']}.json")
    assert [(layer["material_id"], layer["thickness"]) for layer in profile["assembly"]] == [("mat-concrete", 0.2)]
    assert capsys.readouterr().out.count(WARNING) == 1
    assert validate_bundle(out) == []


def test_a_bodiless_slab_without_a_material_takes_the_placeholder(tmp_path):
    out, element = _import_bodiless(tmp_path, with_material=False)
    assert element["profile_id"] == "profile-imported-placeholder"
    assert validate_bundle(out) == []


def _same_ring(got, want):
    """The same closed outline: equal points from some start, one way round or the other."""
    if len(got) != len(want):
        return False
    return any(all(math.dist(a, b) <= 1e-4 for a, b in zip(got, ring[k:] + ring[:k]))
               for ring in (want, want[::-1]) for k in range(len(ring)))


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_the_slabs_import_as_the_fixture_says(tmp_path, name):
    out = tmp_path / "out.oebf"
    import_ifc(DIR / name, out)
    slabs = sorted((_read(f) for f in out.glob("slabs/*.json")), key=lambda s: s["description"])
    assert [s["description"] for s in slabs] == [w["name"] for w in EXPECTED[name]["slabs"]]
    for slab, want in zip(slabs, EXPECTED[name]["slabs"]):
        path = _read(out / "paths" / f"{slab['boundary_path_id']}.json")
        assert path["closed"]
        assert _same_ring([[s["start"]["x"], s["start"]["y"]] for s in path["segments"]], want["points"])
        assert slab["thickness_m"] == pytest.approx(want["thickness_m"], abs=1e-4)
        assert slab["elevation_m"] == pytest.approx(want["elevation_m"], abs=1e-4)
        assert slab["material_id"] == want["material_id"]
    objects = (_read(f) for f in out.glob("objects/*.json"))
    meshes = [{"name": o["description"],
               "material_id": _read(out / "symbols" / f"{o['symbol_id']}.json")["mesh"]["material_id"]}
              for o in objects if o["ifc_type"] in ("IfcSlab", "IfcRoof")]
    assert sorted(meshes, key=lambda m: m["name"]) == EXPECTED[name]["meshes"]
