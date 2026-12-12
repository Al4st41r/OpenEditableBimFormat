"""IFC export reuses provenance.global_id as the product GlobalId (#295)."""

import json
import shutil
from pathlib import Path

import ifcopenshell
import ifcopenshell.guid
import ifcopenshell.util.element

from oebf.ifc_exporter import export_ifc

EXAMPLE = Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf"


def _bundle(tmp_path):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, bundle)
    return bundle


def _set_provenance(bundle, folder, entity_id, global_id):
    path = bundle / folder / f"{entity_id}.json"
    doc = json.loads(path.read_text())
    doc["provenance"] = {"format": "ifc", "file": "in.ifc", "global_id": global_id,
                         "ifc_class": doc.get("ifc_type", "IfcWall")}
    path.write_text(json.dumps(doc))


def _export(bundle, tmp_path):
    out = tmp_path / "out.ifc"
    export_ifc(bundle, out)
    return ifcopenshell.open(str(out))


def _products(ifc, oebf_id):
    """Every IFC product carrying this OEBF id, in file order."""
    found = []
    for p in ifc.by_type("IfcProduct"):
        pset = ifcopenshell.util.element.get_psets(p).get("OEBF_Element") or {}
        if pset.get("OebfId") == oebf_id:
            found.append((pset.get("Instance"), p))
    return found


def _one(ifc, oebf_id):
    found = _products(ifc, oebf_id)
    assert len(found) == 1
    return found[0][1]


def test_element_slab_opening_and_object_take_their_provenance_global_id(tmp_path):
    bundle = _bundle(tmp_path)
    gids = {}
    for folder, entity_id in (("elements", "element-wall-south-gf"), ("slabs", "slab-gf"),
                              ("openings", "opening-door-south-gf"), ("objects", "object-door-south-gf")):
        gids[entity_id] = ifcopenshell.guid.new()
        _set_provenance(bundle, folder, entity_id, gids[entity_id])
    ifc = _export(bundle, tmp_path)
    for entity_id, gid in gids.items():
        assert _one(ifc, entity_id).GlobalId == gid


def test_only_the_first_of_two_entities_sharing_a_global_id_takes_it(tmp_path):
    bundle = _bundle(tmp_path)
    model = json.loads((bundle / "model.json").read_text())
    first, second = model["elements"][:2]
    gid = ifcopenshell.guid.new()
    _set_provenance(bundle, "elements", first, gid)
    _set_provenance(bundle, "elements", second, gid)   # a copy keeps its provenance
    ifc = _export(bundle, tmp_path)
    assert _one(ifc, first).GlobalId == gid
    second_gid = _one(ifc, second).GlobalId
    assert second_gid != gid and len(second_gid) == 22
    product_gids = [p.GlobalId for p in ifc.by_type("IfcProduct")]
    assert len(product_gids) == len(set(product_gids))


def test_only_the_first_instance_of_an_arrayed_object_takes_the_global_id(tmp_path):
    bundle = _bundle(tmp_path)
    gid = ifcopenshell.guid.new()
    _set_provenance(bundle, "objects", "object-wall-ties-south-gf", gid)
    ifc = _export(bundle, tmp_path)
    found = _products(ifc, "object-wall-ties-south-gf")
    assert len(found) == 24
    assert [p.GlobalId for _, p in found].count(gid) == 1
    assert dict(found)[1].GlobalId == gid
    assert len({p.GlobalId for _, p in found}) == 24


def test_a_global_id_that_is_not_22_characters_is_not_written(tmp_path):
    bundle = _bundle(tmp_path)
    _set_provenance(bundle, "elements", "element-wall-south-gf", "short")
    ifc = _export(bundle, tmp_path)
    gid = _one(ifc, "element-wall-south-gf").GlobalId
    assert gid != "short" and len(gid) == 22
