"""The exporter reuses provenance.global_id as the product GlobalId (#295)."""

import json
import shutil
from collections import Counter
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.element

from oebf.ifc_exporter import export_ifc

EXAMPLE = Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf"

WALL_A, WALL_B = "element-wall-south-gf", "element-wall-north-gf"
SLAB, OPENING, DOOR, TIES = "slab-gf", "opening-door-south-gf", "object-door-south-gf", "object-wall-ties-south-gf"
SLAB_OPENING = "opening-slab-gf-soil-stack"


def _gid(n: int) -> str:
    return f"OEBFtestGlobalId{n:06d}"   # 22 characters


def _stamp(src, folder, entity_id, gid):
    path = src / folder / f"{entity_id}.json"
    doc = json.loads(path.read_text())
    doc["provenance"] = {"format": "ifc", "file": "in.ifc", "global_id": gid}
    path.write_text(json.dumps(doc))


def _unstamp(src, folder, entity_id):
    path = src / folder / f"{entity_id}.json"
    doc = json.loads(path.read_text())
    doc.pop("provenance", None)
    path.write_text(json.dumps(doc))


def _export(tmp_path, stamps=(), clear=()):
    src = tmp_path / "src.oebf"
    shutil.copytree(EXAMPLE, src)
    for folder, entity_id in clear:
        _unstamp(src, folder, entity_id)
    for folder, entity_id, gid in stamps:
        _stamp(src, folder, entity_id, gid)
    out = tmp_path / "out.ifc"
    export_ifc(src, out)
    return src, ifcopenshell.open(str(out))


def _products(ifc, oebf_id):
    found = []
    for p in ifc.by_type("IfcProduct"):
        pset = ifcopenshell.util.element.get_psets(p).get("OEBF_Element") or {}
        if pset.get("OebfId") == oebf_id:
            found.append(p)
    return found


def _one(ifc, oebf_id):
    (product,) = _products(ifc, oebf_id)
    return product


def test_provenance_global_id_is_reused_for_every_product_kind(tmp_path):
    stamps = [("elements", WALL_A, _gid(1)), ("slabs", SLAB, _gid(2)), ("openings", OPENING, _gid(3)),
              ("openings", SLAB_OPENING, _gid(4)), ("objects", DOOR, _gid(5))]
    _, ifc = _export(tmp_path, stamps)
    assert _one(ifc, WALL_A).GlobalId == _gid(1)
    assert _one(ifc, SLAB).GlobalId == _gid(2)
    assert _one(ifc, OPENING).GlobalId == _gid(3)
    assert _one(ifc, SLAB_OPENING).GlobalId == _gid(4)
    assert _one(ifc, DOOR).GlobalId == _gid(5)


def test_a_duplicate_global_id_goes_to_the_first_entity_only(tmp_path):
    _, ifc = _export(tmp_path, [("elements", WALL_A, _gid(1)), ("elements", WALL_B, _gid(1))])
    first, second = _one(ifc, WALL_A), _one(ifc, WALL_B)
    assert first.GlobalId == _gid(1)
    assert second.GlobalId != _gid(1)
    assert len(second.GlobalId) == 22


def test_a_duplicate_across_kinds_goes_to_the_first_processed(tmp_path):
    # elements are written before slabs
    _, ifc = _export(tmp_path, [("elements", WALL_A, _gid(1)), ("slabs", SLAB, _gid(1))])
    assert _one(ifc, WALL_A).GlobalId == _gid(1)
    assert _one(ifc, SLAB).GlobalId != _gid(1)


def test_only_the_first_instance_of_an_arrayed_object_takes_the_global_id(tmp_path):
    _, ifc = _export(tmp_path, [("objects", TIES, _gid(7))])
    instances = _products(ifc, TIES)
    assert len(instances) == 24
    by_instance = {ifcopenshell.util.element.get_psets(p)["OEBF_Element"]["Instance"]: p for p in instances}
    assert by_instance[1].GlobalId == _gid(7)
    assert [p.GlobalId for p in instances].count(_gid(7)) == 1


def test_entities_without_provenance_get_fresh_guids(tmp_path):
    clear = [("elements", WALL_A), ("slabs", SLAB), ("objects", DOOR), ("openings", OPENING)]
    _, ifc = _export(tmp_path, clear=clear)
    for oebf_id in (WALL_A, SLAB, DOOR, OPENING):
        gid = _one(ifc, oebf_id).GlobalId
        assert len(gid) == 22 and not gid.startswith("OEBFtest")


def test_an_invalid_global_id_is_ignored(tmp_path):
    _, ifc = _export(tmp_path, [("elements", WALL_A, "short"), ("slabs", SLAB, "has spaces in it 12345")])
    assert _one(ifc, WALL_A).GlobalId != "short"
    assert " " not in _one(ifc, SLAB).GlobalId


def test_all_global_ids_in_the_file_are_unique(tmp_path):
    stamps = [("elements", WALL_A, _gid(1)), ("elements", WALL_B, _gid(1)), ("slabs", SLAB, _gid(1)),
              ("objects", TIES, _gid(1)), ("objects", DOOR, _gid(1)), ("openings", OPENING, _gid(1))]
    _, ifc = _export(tmp_path, stamps)
    ids = [e.GlobalId for e in ifc if hasattr(e, "GlobalId") and e.GlobalId]
    assert [g for g, n in Counter(ids).items() if n > 1] == []
    assert ids.count(_gid(1)) == 1
