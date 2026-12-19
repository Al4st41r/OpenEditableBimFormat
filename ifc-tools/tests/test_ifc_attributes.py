"""IFC Description, ObjectType, Tag and type name kept as reserved properties, and type property sets (#323): rules in
docs/plans/2026-12-19-ifc-attributes.md, expected results in fixtures/ifc/attributes.json (shared with the browser
importer)."""
import json
import shutil
from collections import Counter
from pathlib import Path

import ifcopenshell
import ifcopenshell.util.element
import pytest

from oebf import ifc_attributes
from oebf.ifc_exporter import _assign_property_set, export_ifc
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

REPO = Path(__file__).resolve().parents[2]
CASES = json.loads((REPO / "fixtures" / "ifc" / "attributes.json").read_text())["cases"]
IFC4 = REPO / "fixtures" / "ifc" / "attributes-ifc4.ifc"
EXAMPLE = REPO / "example" / "terraced-house.oebf"
WALL_ID, SLAB_ID = "18a5wkkgD1HvggCfKqoAmV", "1lB_B5N1Z0_8ijDudgE47B"
FOLDERS = ("elements", "slabs", "objects", "openings", "spaces")
KEYS = set(ifc_attributes.KEYS)


def _by_global_id(out):
    found = {}
    for folder in FOLDERS:
        for f in sorted((out / folder).glob("*.json")) if (out / folder).is_dir() else []:
            doc = json.loads(f.read_text())
            gid = (doc.get("provenance") or {}).get("global_id")
            if gid:
                found[gid] = doc
    return found


def _mapping(out):
    path = out / "ifc" / "mapping.json"
    return json.loads(path.read_text())["property_sets"] if path.is_file() else {}


def _oebf_properties(entity):
    props = ifcopenshell.util.element.get_pset(entity, "OEBF_Properties") or {}
    return {k: v for k, v in props.items() if k != "id"}


def _by_oebf_id(ifc, oebf_id):
    return next(e for e in ifc.by_type("IfcProduct")
                if ifcopenshell.util.element.get_pset(e, "OEBF_Element", "OebfId") == oebf_id)


# ----- import -----

@pytest.mark.parametrize("case", CASES, ids=lambda c: Path(c["file"]).name)
def test_import_gives_the_expected_properties_and_mapping(case, tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(REPO / case["file"], out)
    entities = _by_global_id(out)
    for gid, expected in case["entities"].items():
        props = {k: v for k, v in entities[gid]["properties"].items() if k != "imported_from_ifc"}
        assert props == expected["properties"]
    mapping = _mapping(out)
    keys = {k for e in case["entities"].values() for k in e["properties"]}
    assert {k: v for k, v in mapping.items() if k in keys} == case["mapping"]
    assert not KEYS & set(mapping)
    assert [p for p in validate_bundle(out) if p.severity == "error"] == []


def test_attributes_win_over_a_property_set_key_and_stay_out_of_the_mapping(tmp_path):
    ifc = ifcopenshell.open(str(IFC4))
    wall = ifc.by_guid(WALL_ID)
    pset = next(r.RelatingPropertyDefinition for r in wall.IsDefinedBy if r.is_a("IfcRelDefinesByProperties"))
    pset.HasProperties = list(pset.HasProperties) + [ifc.create_entity(
        "IfcPropertySingleValue", Name="IfcTag", NominalValue=ifc.create_entity("IfcLabel", "from-pset"))]
    src = tmp_path / "pset.ifc"
    ifc.write(str(src))
    out = tmp_path / "out.oebf"
    import_ifc(src, out)
    assert _by_global_id(out)[WALL_ID]["properties"]["ifc_tag"] == "W-01"
    assert "ifc_tag" not in _mapping(out)


def test_empty_attributes_are_left_out(tmp_path):
    ifc = ifcopenshell.open(str(IFC4))
    wall = ifc.by_guid(WALL_ID)
    wall.Description, wall.ObjectType, wall.Tag = None, "", None
    src = tmp_path / "empty.ifc"
    ifc.write(str(src))
    out = tmp_path / "out.oebf"
    import_ifc(src, out)
    props = _by_global_id(out)[WALL_ID]["properties"]
    assert KEYS & set(props) == {"ifc_type_name"}


def test_space_gets_object_type_and_type_name_only(tmp_path):
    first = tmp_path / "first.oebf"
    shutil.copytree(EXAMPLE, first)
    ifc_path = tmp_path / "space.ifc"
    export_ifc(first, ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    space = ifc.by_type("IfcSpace")[0]
    space.Description, space.ObjectType = "Living room", "room"
    space_type = ifc.create_entity("IfcSpaceType", GlobalId=ifcopenshell.guid.new(), Name="Habitable room",
                                   PredefinedType="SPACE")
    ifc.create_entity("IfcRelDefinesByType", GlobalId=ifcopenshell.guid.new(), RelatedObjects=[space],
                      RelatingType=space_type)
    ifc.write(str(ifc_path))
    out = tmp_path / "out.oebf"
    import_ifc(ifc_path, out)
    doc = _by_global_id(out)[space.GlobalId]
    assert doc["description"] == "Living room"
    assert KEYS & set(doc["properties"]) == {"ifc_object_type", "ifc_type_name"}
    assert doc["properties"]["ifc_object_type"] == "room"
    assert doc["properties"]["ifc_type_name"] == "Habitable room"


# ----- export -----

def _export_fixture(tmp_path):
    first = tmp_path / "first.oebf"
    import_ifc(IFC4, first)
    ifc_path = tmp_path / "round.ifc"
    export_ifc(first, ifc_path)
    return first, ifc_path, ifcopenshell.open(str(ifc_path))


def test_export_writes_attributes_and_types_not_properties(tmp_path):
    _, _, ifc = _export_fixture(tmp_path)
    wall, slab = ifc.by_guid(WALL_ID), ifc.by_guid(SLAB_ID)
    assert wall.Description == "A solid outer wall, forming the right front side of the house."
    assert (wall.ObjectType, wall.Tag) == ("solidwall", "W-01")
    assert (slab.Description, slab.ObjectType, slab.Tag) == (None, None, "S-01")
    for entity in (wall, slab):
        assert not KEYS & set(_oebf_properties(entity))
        for props in ifcopenshell.util.element.get_psets(entity, psets_only=True).values():
            assert not KEYS & set(props)
    wall_type, slab_type = ifcopenshell.util.element.get_type(wall), ifcopenshell.util.element.get_type(slab)
    assert (wall_type.is_a(), wall_type.Name, wall_type.PredefinedType) == ("IfcWallType", "Cavity wall type", "NOTDEFINED")
    assert (slab_type.is_a(), slab_type.Name) == ("IfcSlabType", "house - groundfloor")
    assert wall_type.HasPropertySets is None
    assert len(ifc.by_type("IfcRelDefinesByType")) == 2


def test_types_are_written_after_property_sets_and_classifications(tmp_path):
    _, _, ifc = _export_fixture(tmp_path)
    first_type = min(t.id() for t in ifc.by_type("IfcTypeObject"))
    for cls in ("IfcRelDefinesByProperties", "IfcPropertySet", "IfcElementQuantity"):
        assert all(e.id() < first_type for e in ifc.by_type(cls))


def test_round_trip_keeps_the_keys(tmp_path):
    first, ifc_path, _ = _export_fixture(tmp_path)
    second = tmp_path / "second.oebf"
    import_ifc(ifc_path, second)
    before, after = _by_global_id(first), _by_global_id(second)
    for gid in (WALL_ID, SLAB_ID):
        assert {k: v for k, v in after[gid]["properties"].items() if k in KEYS} == \
               {k: v for k, v in before[gid]["properties"].items() if k in KEYS}
    assert [p for p in validate_bundle(second) if p.severity == "error"] == []


def test_round_trip_without_the_bundle_record_keeps_the_keys(tmp_path):
    """The keys come back from the IFC attributes, not only from the OEBF_Bundle record."""
    first, ifc_path, ifc = _export_fixture(tmp_path)
    project = ifc.by_type("IfcProject")[0]
    for rel in list(project.IsDefinedBy or []):
        if rel.RelatingPropertyDefinition.Name == "OEBF_Bundle":
            ifc.remove(rel)
    ifc.write(str(ifc_path))
    second = tmp_path / "second.oebf"
    import_ifc(ifc_path, second)
    case = next(c for c in CASES if c["file"].endswith("attributes-ifc4.ifc"))
    after = _by_global_id(second)
    for gid, expected in case["entities"].items():
        assert {k: v for k, v in after[gid]["properties"].items() if k in KEYS} == \
               {k: v for k, v in expected["properties"].items() if k in KEYS}


def test_one_type_object_per_class_and_name(tmp_path):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, bundle)
    model = json.loads((bundle / "model.json").read_text())
    walls = []
    for element_id in model["elements"]:
        path = bundle / "elements" / f"{element_id}.json"
        doc = json.loads(path.read_text())
        if doc.get("ifc_type") == "IfcWall":
            doc.setdefault("properties", {})["ifc_type_name"] = "Party wall" if len(walls) < 2 else "Other wall"
            path.write_text(json.dumps(doc))
            walls.append(element_id)
    assert len(walls) >= 3
    out = tmp_path / "b.ifc"
    export_ifc(bundle, out)
    ifc = ifcopenshell.open(str(out))
    types = ifc.by_type("IfcWallType")
    assert [t.Name for t in types] == ["Party wall", "Other wall"]
    rels = {r.RelatingType.Name: [ifcopenshell.util.element.get_pset(e, "OEBF_Element", "OebfId") for e in r.RelatedObjects]
            for r in ifc.by_type("IfcRelDefinesByType")}
    assert rels["Party wall"] == walls[:2]
    assert sorted(rels["Other wall"]) == sorted(set(walls[2:]))


def test_space_keeps_tag_in_oebf_properties_and_its_ifc_description_wins(tmp_path):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, bundle)
    path = bundle / "spaces" / "space-living-gf.json"
    doc = json.loads(path.read_text())
    doc["description"] = "From the bundle"
    doc.setdefault("properties", {}).update({"ifc_description": "From IFC", "ifc_tag": "R-01", "ifc_object_type": 7,
                                             "ifc_type_name": "Living"})
    path.write_text(json.dumps(doc))
    out = tmp_path / "b.ifc"
    export_ifc(bundle, out)
    ifc = ifcopenshell.open(str(out))
    space = _by_oebf_id(ifc, "space-living-gf")
    assert (space.Description, space.ObjectType) == ("From IFC", "7")
    assert _oebf_properties(space).get("ifc_tag") == "R-01"
    assert not {"ifc_description", "ifc_object_type", "ifc_type_name"} & set(_oebf_properties(space))
    space_type = ifcopenshell.util.element.get_type(space)
    assert (space_type.is_a(), space_type.Name) == ("IfcSpaceType", "Living")


def test_type_name_stays_in_oebf_properties_when_there_is_no_type_class():
    ifc = ifcopenshell.file(schema="IFC4")
    virtual = ifc.create_entity("IfcVirtualElement", GlobalId=ifcopenshell.guid.new())
    _assign_property_set(ifc, virtual, {"ifc_type_name": "Ghost", "ifc_tag": True})
    assert virtual.Tag == "True"
    assert _oebf_properties(virtual) == {"ifc_type_name": "Ghost"}


@pytest.mark.parametrize("ifc_class, expected", [
    ("IfcWall", "IfcWallType"), ("IfcWallStandardCase", "IfcWallType"),
    ("IfcBuildingElementProxy", "IfcBuildingElementProxyType"), ("IfcSpace", "IfcSpaceType"),
    ("IfcDoor", "IfcDoorType"), ("IfcBuildingElementPart", "IfcBuildingElementPartType"),
    ("IfcOpeningElement", None), ("IfcVirtualElement", None),
])
def test_type_class(ifc_class, expected):
    assert ifc_attributes.type_class("IFC4", ifc_class) == expected


def test_a_required_enumeration_on_a_type_is_notdefined():
    ifc = ifcopenshell.file(schema="IFC4")
    door = ifc.create_entity("IfcDoor", GlobalId=ifcopenshell.guid.new())
    _assign_property_set(ifc, door, {"ifc_type_name": "D1"})
    from oebf.ifc_exporter import _PENDING_TYPES
    ifc_attributes.write_types(ifc, _PENDING_TYPES.pop(ifc))
    door_type = ifcopenshell.util.element.get_type(door)
    assert (door_type.PredefinedType, door_type.OperationType) == ("NOTDEFINED", "NOTDEFINED")


def _summary(ifc):
    """What an export holds, without GlobalIds: the count of each class and every product's attributes."""
    products = sorted((e.is_a(), e.Name or "", e.Description, e.ObjectType, getattr(e, "Tag", None))
                      for e in ifc.by_type("IfcProduct"))
    psets = sorted((p.Name, tuple(sorted((v.Name, str(v.NominalValue)) for v in p.HasProperties)))
                   for p in ifc.by_type("IfcPropertySet") if p.Name != "OEBF_Bundle")
    return Counter(e.is_a() for e in ifc), products, psets


def test_a_bundle_with_none_of_the_keys_gives_unchanged_output(tmp_path, monkeypatch):
    for f in [EXAMPLE / folder for folder in FOLDERS]:
        for p in f.glob("*.json") if f.is_dir() else []:
            assert not KEYS & set(json.loads(p.read_text()).get("properties") or {}), p
    with_feature = tmp_path / "a.ifc"
    export_ifc(EXAMPLE, with_feature)
    monkeypatch.setattr(ifc_attributes, "apply", lambda ifc, entity, properties, pending, space=False: properties)
    monkeypatch.setattr(ifc_attributes, "write_types", lambda ifc, pending: None)
    without = tmp_path / "b.ifc"
    export_ifc(EXAMPLE, without)
    a, b = ifcopenshell.open(str(with_feature)), ifcopenshell.open(str(without))
    assert _summary(a) == _summary(b)
    assert a.by_type("IfcRelDefinesByType") == []
