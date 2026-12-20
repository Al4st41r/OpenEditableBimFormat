"""IFC import keeps the building storeys (#299): one storey group per IfcBuildingStorey, with its name and elevation,
listed in order in model.json; each element in the group of the storey that contains it; elements in no storey in a
default group.

buildingSMART import certification, "Spatial breakdown": "Confirm the correct hierarchy for spatial containers (for
example, in the Simple-Scene example data: Project > Site > Building > Storey)." Checked on the committed Simple-Scene
files (CC BY 4.0) and, when present, on local files that have no licence and are never committed
(`tests/fixtures/unlicensed/`, or the folder in OEBF_IFC_SAMPLES)."""

import json
import os
import pathlib

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import ifcopenshell.api.unit
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import DEFAULT_GROUP, import_ifc
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _box_wall, _extrusion, _product, _rect
from test_ifc_import_shapes import _file

FIXTURES = pathlib.Path(__file__).parent / "fixtures"
BSMART = sorted((FIXTURES / "buildingsmart").glob("*.ifc"))
SAMPLES = pathlib.Path(os.environ.get("OEBF_IFC_SAMPLES") or FIXTURES / "unlicensed")
EXAMPLES = pathlib.Path(__file__).resolve().parents[2] / "example"


def needs(name):
    return pytest.mark.skipif(not (SAMPLES / name).exists(), reason=f"{name} not in {SAMPLES}")


def _json(path):
    return json.loads(path.read_text())


def nodes_of(model):
    """Every node of the model.json hierarchy below the project, in hierarchy order (#326)."""
    out = []

    def walk(node):
        for child in node.get("children", []):
            if isinstance(child, dict):
                out.append(child)
                walk(child)

    walk(model["hierarchy"])
    return out


def storeys_of(out):
    """[(id, name, elevation, [entity ids])] in model.json order, from the storey group files and the hierarchy."""
    model = _json(out / "model.json")
    nodes = {n["id"]: n for n in nodes_of(model) if n["type"] == "Storey"}
    children = {sid: [c for c in n["children"] if isinstance(c, str)] for sid, n in nodes.items()}
    rows = []
    for sid in model["storeys"]:
        g = _json(out / "groups" / f"{sid}.json")
        assert g["ifc_type"] == "IfcBuildingStorey" and g["type"] == "Group" and g["id"] == sid
        rows.append((sid, g["name"], g["z_m"], children[sid]))
    assert sorted(nodes) == sorted(model["storeys"])
    return rows


def parent_of(out, entity_id):
    for folder in ("elements", "slabs"):
        f = out / folder / f"{entity_id}.json"
        if f.exists():
            return _json(f)["parent_group_id"]
    raise AssertionError(entity_id)


def check_parents(out):
    """Every element and slab is listed under the node (storey, or site, building or facility, #326) its
    parent_group_id names."""
    model = _json(out / "model.json")
    storeys_of(out)
    held = {c: n["id"] for n in nodes_of(model) for c in n["children"] if isinstance(c, str)}
    for entity_id in model["elements"] + model["slabs"]:
        assert held.get(entity_id) == parent_of(out, entity_id), entity_id


# --- buildingSMART Simple-Scene (committed) ---------------------------------------------------------------------------

@pytest.mark.parametrize("ifc_path", BSMART, ids=lambda p: p.name)
def test_buildingsmart_storey_survives_with_name_and_elevation(ifc_path, tmp_path):
    out = tmp_path / "out.oebf"
    import_ifc(ifc_path, out)
    model = _json(out / "model.json")
    # Project > Site (> Site) > Building > Storey; the nesting itself is checked in test_ifc_spatial_326.py
    chain, node = [], model["hierarchy"]
    while isinstance(node, dict):
        chain.append(node["type"])
        node = next((c for c in node.get("children", []) if isinstance(c, dict)), None)
    assert chain[0] == "Project" and chain[1] == "Site" and chain[-2:] == ["Building", "Storey"]
    rows = {sid: (name, z, ids) for sid, name, z, ids in storeys_of(out)}
    assert rows["storey-00-groundfloor"][:2] == ("00 groundfloor", 0.0)
    # what the storey contains is in its group; what the file places in an IfcSite itself (the roof, the
    # geo-reference proxies) is in that site's container group (#326), not the default storey
    assert set(rows) == {"storey-00-groundfloor"}
    ifc = ifcopenshell.open(str(ifc_path))
    for entity_id in model["elements"] + model["slabs"]:
        doc = next(_json(out / f / f"{entity_id}.json") for f in ("elements", "slabs") if (out / f / f"{entity_id}.json").exists())
        product = ifc.by_guid(doc["provenance"]["global_id"])
        in_storey = any(r.RelatingStructure.is_a("IfcBuildingStorey") for r in product.ContainedInStructure or ())
        if in_storey:
            assert doc["parent_group_id"] == "storey-00-groundfloor", doc["description"]
    assert rows["storey-00-groundfloor"][2]
    check_parents(out)
    # the two IfcSpaces come in as Spaces (#302); the four walls of these files do not enclose them, a warning only
    problems = validate_bundle(out)
    assert [p for p in problems if p.code != "space-not-enclosed"] == []
    assert {p.severity for p in problems} <= {"warning"}


def test_ifc4x3_storey_without_elevation_takes_its_placement(tmp_path):
    # the IFC4.3 Simple-Scene storey has Elevation $; its placement puts it at 0
    src = FIXTURES / "buildingsmart" / "ifc4x3-Building-Architecture.ifc"
    assert ifcopenshell.open(str(src)).by_type("IfcBuildingStorey")[0].Elevation is None
    import_ifc(src, tmp_path / "out.oebf")
    assert storeys_of(tmp_path / "out.oebf")[0][2] == 0.0


def test_buildingsmart_report_folds_the_storey_into_its_group(tmp_path):
    report = import_ifc(FIXTURES / "buildingsmart" / "ifc4-Building-Architecture.ifc", tmp_path / "out.oebf").to_dict()
    (row,) = [c for c in report["classes"] if c["ifc_class"] == "IfcBuildingStorey"]
    assert row["folded"] == 1 and "storey group" in next(iter(row["folded_into"]))


# --- local files with no licence (never committed) -----------------------------------------------------------------

@needs("Ifc2x3_Duplex_Architecture.ifc")
def test_duplex_keeps_its_four_storeys(tmp_path):
    # the BimDown review (#260) found these four merged into one imported storey
    out = tmp_path / "duplex.oebf"
    import_ifc(SAMPLES / "Ifc2x3_Duplex_Architecture.ifc", out)
    rows = storeys_of(out)
    assert [(name, z) for _, name, z, _ in rows] == [("T/FDN", -1.25), ("Level 1", 0.0), ("Level 2", 3.1), ("Roof", 6.0)]
    assert all(ids for *_, ids in rows), "each storey holds what it contains"
    assert DEFAULT_GROUP not in _json(out / "model.json")["storeys"]
    check_parents(out)
    # an element sits at about its storey's height
    for sid, _, z, ids in rows:
        walls = [_json(out / "elements" / f"{i}.json") for i in ids if (out / "elements" / f"{i}.json").exists()]
        walls = [w for w in walls if w["ifc_type"] == "IfcWall"]
        for w in walls[:3]:
            path = _json(out / "paths" / f"{w['path_id']}.json")
            assert abs(path["segments"][0]["start"]["z"] - z) < 1.5, (sid, w["id"])


@needs("Ifc4_SampleHouse.ifc")
def test_sample_house_keeps_ground_floor_and_roof(tmp_path):
    out = tmp_path / "house.oebf"
    import_ifc(SAMPLES / "Ifc4_SampleHouse.ifc", out)
    rows = storeys_of(out)
    assert [(name, z) for _, name, z, _ in rows] == [("Ground Floor", 0.0), ("Roof", 2.5)]   # 2500 mm
    assert all(ids for *_, ids in rows)
    check_parents(out)


@pytest.mark.parametrize("name, storey", [("Ifc4_SampleHouse_0_GroundFloor.ifc", ("Ground Floor", 0.0)),
                                          ("Ifc4_SampleHouse_1_Roof.ifc", ("Roof", 2.5))])
def test_sample_house_parts_keep_their_storey(name, storey, tmp_path):
    if not (SAMPLES / name).exists():
        pytest.skip(f"{name} not in {SAMPLES}")
    out = tmp_path / "part.oebf"
    import_ifc(SAMPLES / name, out)
    rows = storeys_of(out)
    assert [(n, z) for _, n, z, _ in rows] == [storey]
    assert rows[0][3]
    check_parents(out)


# --- made-up files ----------------------------------------------------------------------------------------------------

def _two_storey_file(mm=False):
    ifc, context, _, ground = _file()
    if mm:
        ifcopenshell.api.unit.assign_unit(ifc, length={"is_metric": True, "raw": "MILLIMETERS"})
    building = ifc.by_type("IfcBuilding")[0]
    upper = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingStorey", name="First Floor")
    upper.Elevation = 3000.0 if mm else 3.0
    ground.Elevation = 0.0
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=building, products=[upper])
    return ifc, context, ground, upper


def test_each_element_goes_to_the_storey_that_contains_it_in_elevation_order(tmp_path):
    ifc, context, ground, upper = _two_storey_file()
    _box_wall(ifc, upper, context, name="Upper wall")
    _box_wall(ifc, ground, context, name="Ground wall")
    src = tmp_path / "two.ifc"
    ifc.write(str(src))
    out = tmp_path / "two.oebf"
    import_ifc(src, out)
    rows = storeys_of(out)
    # the file lists "First Floor" second but "G" first; order is by elevation either way
    assert [(sid, name, z) for sid, name, z, _ in rows] == [("storey-g", "G", 0.0), ("storey-first-floor", "First Floor", 3.0)]
    names = {_json(out / "elements" / f"{i}.json")["description"]: sid for sid, _, _, ids in rows for i in ids}
    assert names == {"Ground wall": "storey-g", "Upper wall": "storey-first-floor"}
    check_parents(out)
    assert validate_bundle(out) == []


def test_elevation_in_millimetres_is_read_in_metres(tmp_path):
    ifc, context, ground, upper = _two_storey_file(mm=True)
    _box_wall(ifc, upper, context, length=5000, thickness=300, height=2700)
    src = tmp_path / "mm.ifc"
    ifc.write(str(src))
    import_ifc(src, tmp_path / "mm.oebf")
    assert [z for _, _, z, _ in storeys_of(tmp_path / "mm.oebf")] == [0.0, 3.0]


def test_storey_elevation_comes_from_its_placement(tmp_path):
    ifc, context, ground, upper = _two_storey_file()
    upper.Elevation = None
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=upper, matrix=__import__("numpy").array(
        [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 4.2], [0, 0, 0, 1]], dtype=float))
    src = tmp_path / "placed.ifc"
    ifc.write(str(src))
    import_ifc(src, tmp_path / "placed.oebf")
    assert [z for _, _, z, _ in storeys_of(tmp_path / "placed.oebf")] == [0.0, 4.2]


def test_element_in_a_space_or_part_of_a_whole_takes_the_storey_above_it(tmp_path):
    ifc, context, ground, upper = _two_storey_file()
    space = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSpace", name="Room")
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=upper, products=[space])
    _box_wall(ifc, space, context, name="Wall in room")
    roof = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcRoof", name="Roof")
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=upper, products=[roof])
    part = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSlab", name="Roof slab")
    rep = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                            RepresentationType="SweptSolid", Items=[_extrusion(ifc, _rect(ifc, 4, 4, (2, 2)), 0.2)])
    part.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[rep])
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=roof, products=[part])
    src = tmp_path / "nested.ifc"
    ifc.write(str(src))
    out = tmp_path / "nested.oebf"
    import_ifc(src, out)
    rows = dict((sid, ids) for sid, _, _, ids in storeys_of(out))
    model = _json(out / "model.json")
    assert set(model["elements"] + model["slabs"]) <= set(rows["storey-first-floor"])
    assert len(model["elements"] + model["slabs"]) == 2
    assert rows["storey-g"] == []   # an empty storey is kept
    check_parents(out)


def test_element_in_no_storey_stays_in_the_default_group(tmp_path):
    ifc, context, ground, upper = _two_storey_file()
    _box_wall(ifc, ground, context, name="Contained")
    loose = _box_wall(ifc, ground, context, name="Loose")
    ifcopenshell.api.spatial.unassign_container(ifc, products=[loose])
    src = tmp_path / "loose.ifc"
    ifc.write(str(src))
    out = tmp_path / "loose.oebf"
    import_ifc(src, out)
    rows = storeys_of(out)
    assert [sid for sid, *_ in rows] == ["storey-g", DEFAULT_GROUP, "storey-first-floor"]
    default = next(r for r in rows if r[0] == DEFAULT_GROUP)
    assert default[1:3] == ("Imported", 0.0)
    assert [_json(out / "elements" / f"{i}.json")["description"] for i in default[3]] == ["Loose"]
    check_parents(out)
    assert validate_bundle(out) == []


def test_two_storeys_with_one_name_get_two_groups(tmp_path):
    ifc, context, ground, upper = _two_storey_file()
    upper.Name = "G"
    src = tmp_path / "same.ifc"
    ifc.write(str(src))
    import_ifc(src, tmp_path / "same.oebf")
    assert [(sid, n) for sid, n, _, _ in storeys_of(tmp_path / "same.oebf")] == [("storey-g", "G"), ("storey-g-2", "G")]


def test_no_storeys_and_no_elements_writes_no_storey(tmp_path):
    ifc = ifcopenshell.api.project.create_file(version="IFC4")
    ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcProject", name="Empty")
    src = tmp_path / "empty.ifc"
    ifc.write(str(src))
    import_ifc(src, tmp_path / "empty.oebf")
    assert _json(tmp_path / "empty.oebf" / "model.json")["storeys"] == []


# --- round trip -------------------------------------------------------------------------------------------------------

def test_round_trip_keeps_the_bundle_storey_ids(tmp_path):
    src = EXAMPLES / "nmb-two-storey.oebf"
    ifc_path = tmp_path / "nmb.ifc"
    export_ifc(src, ifc_path)
    out = tmp_path / "nmb.oebf"
    import_ifc(ifc_path, out)
    exported = ifcopenshell.open(str(ifc_path)).by_type("IfcBuildingStorey")
    rows = storeys_of(out)
    assert len(rows) == len(exported)   # no storey is doubled by the IFC's copy of a recorded level
    assert [(n, z) for _, n, z, _ in rows] == sorted(((s.Name, s.Elevation) for s in exported), key=lambda t: t[1])
    original = _json(src / "model.json")
    for element_id in original["elements"]:
        want = _json(src / "elements" / f"{element_id}.json").get("parent_group_id")
        if want in {sid for sid, *_ in rows}:
            assert parent_of(out, element_id) == want, element_id
