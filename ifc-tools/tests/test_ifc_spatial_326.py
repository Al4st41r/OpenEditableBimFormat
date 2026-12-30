"""IFC import keeps the spatial structure (#326): every IfcSite, IfcBuilding, IfcFacility and IfcFacilityPart is a
node of the model.json hierarchy with its name, IFC class and GlobalId, nested as in the file; a product contained
directly in one of them is in that node's container group, not the default storey. Both exporters write the nodes
back (IFC4 has no facility classes: an IfcBuilding with ObjectType the facility class). Rules in
docs/plans/2026-12-20-spatial-hierarchy-326.md.

buildingSMART import certification, "Spatial breakdown": "Confirm the correct hierarchy for spatial containers (for
example, in the Simple-Scene example data: Project > Site > Building > Storey)." Checked on the committed Simple-Scene
files (CC BY 4.0); the storeys themselves are checked in test_ifc_storeys_299.py."""

import json
import pathlib
import shutil

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.context
import ifcopenshell.api.project
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import ifcopenshell.api.unit
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import DEFAULT_GROUP, import_ifc
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _box_wall
from test_ifc_storeys_299 import check_parents, nodes_of

FIXTURES = pathlib.Path(__file__).parent / "fixtures"
BSMART = sorted((FIXTURES / "buildingsmart").glob("*.ifc"))
EXAMPLES = pathlib.Path(__file__).resolve().parents[2] / "example"
NODE_CLASSES = ("IfcSite", "IfcBuilding", "IfcFacility", "IfcFacilityPart", "IfcBuildingStorey")
CONTAINERS = ("Site", "Building", "Facility", "FacilityPart")
FOLDERS = ("elements", "slabs", "objects")


def _json(path):
    return json.loads(path.read_text())


def _errors(out):
    return [p for p in validate_bundle(out) if p.severity == "error"]


def _is_node(entity):
    return any(entity.is_a(cls) for cls in NODE_CLASSES if _has_class(entity, cls))


def _has_class(entity, cls):
    try:
        entity.wrapped_data.declaration().schema().declaration_by_name(cls)
        return True
    except Exception:
        return False


def ifc_tree(ifc):
    """(ifc class, name, GlobalId, [children]) of the kept spatial elements, walking IfcRelAggregates down from the
    project; a spatial element that is not kept passes its children up."""
    def kids(entity):
        out = []
        for rel in sorted((r for r in entity.IsDecomposedBy or () if r.is_a("IfcRelAggregates")), key=lambda r: r.id()):
            for child in rel.RelatedObjects:
                if _is_node(child):
                    out.append((child.is_a(), child.Name, child.GlobalId, kids(child)))
                elif child.is_a("IfcSpatialElement"):
                    out.extend(kids(child))
        return out

    return kids(ifc.by_type("IfcProject")[0])


def bundle_tree(node):
    """The same shape from the model.json hierarchy, with the product ids left out."""
    return [(c["ifc_type"], c["name"], c["global_id"], bundle_tree(c)) for c in node["children"] if isinstance(c, dict)]


def container_of(product):
    """The GlobalId of the nearest kept spatial element above an IFC product."""
    node, seen = product, set()
    while node is not None and node.id() not in seen:
        seen.add(node.id())
        if node is not product and _is_node(node):
            return node.GlobalId
        up = [r.RelatingStructure for r in getattr(node, "ContainedInStructure", None) or ()]
        up += [r.RelatingObject for r in getattr(node, "Decomposes", None) or ()]
        node = up[0] if up else None
    return None


def products_of(out):
    """id -> doc of every element, slab and object of a bundle."""
    found = {}
    for folder in FOLDERS:
        for f in sorted((out / folder).glob("*.json")) if (out / folder).is_dir() else []:
            doc = _json(f)
            found[doc["id"]] = doc
    return found


def check_containers(out, ifc):
    """Each product's parent_group_id is the node of the spatial element the IFC places it in, and every node that
    holds a product directly (other than a storey) has a container group of its own."""
    model = _json(out / "model.json")
    nodes = {n["id"]: n for n in nodes_of(model)}
    for oid, doc in products_of(out).items():
        if "parent_group_id" not in doc:
            continue
        product = ifc.by_guid(doc["provenance"]["global_id"])
        want = container_of(product)
        node = nodes.get(doc["parent_group_id"])
        assert node is not None, (oid, doc["parent_group_id"])
        assert node.get("global_id") == want, (doc["description"], node["id"])
    for nid, node in nodes.items():
        held = [c for c in node["children"] if isinstance(c, str)]
        group = out / "groups" / f"{nid}.json"
        if node["type"] == "Storey":
            continue
        if not held:
            assert not group.exists(), nid
            continue
        g = _json(group)
        assert g["id"] == nid and g["type"] == "Group"
        assert g["ifc_type"] == node["ifc_type"] and g["name"] == node["name"] == g["description"]
        assert isinstance(g["z_m"], (int, float))
        assert g["provenance"]["global_id"] == node["global_id"] and g["provenance"]["ifc_class"] == node["ifc_type"]
        assert nid in model.get("groups", []) and nid not in model["storeys"]


# --- buildingSMART Simple-Scene (committed) ---------------------------------------------------------------------------

@pytest.fixture(scope="module")
def simple_scene(tmp_path_factory):
    out = {}
    for path in BSMART:
        bundle = tmp_path_factory.mktemp("bsdd") / "out.oebf"
        report = import_ifc(path, bundle).to_dict()
        out[path.name] = (bundle, report)
    return out


@pytest.mark.parametrize("ifc_path", BSMART, ids=lambda p: p.name)
def test_buildingsmart_hierarchy_is_nested_as_in_the_file(ifc_path, simple_scene):
    out, _ = simple_scene[ifc_path.name]
    model = _json(out / "model.json")
    ifc = ifcopenshell.open(str(ifc_path))
    assert model["hierarchy"]["type"] == "Project" and model["hierarchy"]["id"] == "project-root"
    assert model["hierarchy"]["description"] == ifc.by_type("IfcProject")[0].Name
    assert bundle_tree(model["hierarchy"]) == ifc_tree(ifc)
    # Project > Site 'environment - site' (> Site 'house - site') > Building 'Single-family house' > Storey
    chain, node = [], model["hierarchy"]
    while True:
        node = next((c for c in node["children"] if isinstance(c, dict)), None)
        if node is None:
            break
        chain.append((node["type"], node["id"], node["name"]))
    house = [] if ifc_path.name.startswith("ifc2x3") else [("Site", "site-house-site", "house - site")]
    assert chain == [("Site", "site-environment-site", "environment - site"), *house,
                     ("Building", "building-single-family-house", "Single-family house"),
                     ("Storey", "storey-00-groundfloor", "00 groundfloor")]
    for n in nodes_of(model):
        assert n["description"] == n["name"]
        assert ifc.by_guid(n["global_id"]).is_a() == n["ifc_type"]
        assert ifc.by_guid(n["global_id"]).Name == n["name"]
    assert "site-main" not in {n["id"] for n in nodes_of(model)}


@pytest.mark.parametrize("ifc_path", BSMART, ids=lambda p: p.name)
def test_buildingsmart_products_in_a_site_go_to_its_container_group(ifc_path, simple_scene):
    out, _ = simple_scene[ifc_path.name]
    model = _json(out / "model.json")
    ifc = ifcopenshell.open(str(ifc_path))
    check_parents(out)
    check_containers(out, ifc)
    # these files place the geo-reference proxies (and the roof, where there is one) in a site, never in no node
    assert DEFAULT_GROUP not in model["storeys"]
    sites = [g for g in model.get("groups", []) if _json(out / "groups" / f"{g}.json")["ifc_type"] == "IfcSite"]
    assert sites
    roofs = [_json(out / "groups" / f"{g}.json") for g in model.get("groups", [])
             if _json(out / "groups" / f"{g}.json")["ifc_type"] == "IfcRoof"]
    if ifc.by_type("IfcRoof"):
        (roof,) = roofs
        want = "site-environment-site" if ifc_path.name.startswith("ifc2x3") else "site-house-site"
        assert roof["parent_group_id"] == want
    else:
        assert roofs == []


@pytest.mark.parametrize("ifc_path", BSMART, ids=lambda p: p.name)
def test_buildingsmart_report_lists_sites_and_buildings_as_spatial(ifc_path, simple_scene):
    out, report = simple_scene[ifc_path.name]
    ifc = ifcopenshell.open(str(ifc_path))
    nodes = {n["global_id"]: n["id"] for n in nodes_of(_json(out / "model.json"))}
    for cls in ("IfcSite", "IfcBuilding"):
        (row,) = [c for c in report["classes"] if c["ifc_class"] == cls]
        assert row["imported"] == {"spatial": len(ifc.by_type(cls))} and row["folded"] == 0 and row["skipped"] == 0
    rows = [p for p in report["products"] if p["ifc_class"] in ("IfcSite", "IfcBuilding")]
    assert rows and all(p["outcome"] == "imported" and p["as"] == "spatial" for p in rows)
    assert all(p["id"] == nodes[p["global_id"]] for p in rows)


@pytest.mark.parametrize("ifc_path", BSMART, ids=lambda p: p.name)
def test_buildingsmart_bundle_validates(ifc_path, simple_scene):
    out, _ = simple_scene[ifc_path.name]
    assert _errors(out) == []


def test_buildingsmart_round_trip_keeps_the_sites_and_building(simple_scene, tmp_path):
    name = "ifc4-Building-Architecture.ifc"
    out, _ = simple_scene[name]
    ifc_path = tmp_path / "rt.ifc"
    export_ifc(out, ifc_path)
    exported = ifcopenshell.open(str(ifc_path))
    again = tmp_path / "rt.oebf"
    import_ifc(ifc_path, again)
    first, second = _json(out / "model.json"), _json(again / "model.json")
    assert bundle_tree(second["hierarchy"]) == bundle_tree(first["hierarchy"])
    assert [n["id"] for n in nodes_of(second)] == [n["id"] for n in nodes_of(first)]
    # each product stays in its container, found by GlobalId
    by_gid = lambda out: {d["provenance"]["global_id"]: d.get("parent_group_id") for d in products_of(out).values()}
    before, after = by_gid(out), by_gid(again)
    for gid, parent in before.items():
        if gid in after:
            assert after[gid] == parent, gid
    check_containers(again, exported)
    assert _errors(again) == []


# --- made-up files ----------------------------------------------------------------------------------------------------

def _ordered(ifc, parent, children):
    """Aggregate `children` under `parent` in this order (assign_object keeps no order)."""
    rel = None
    for child in children:
        rel = ifcopenshell.api.aggregate.assign_object(ifc, relating_object=parent, products=[child])
    rel.RelatedObjects = list(children)


def _infra_file():
    """IFC4X3: Project > Site 'Valley' > (Bridge 'River bridge' > BridgePart 'Deck', Road 'Approach road' > two
    RoadParts 'Lane'); a wall in the deck, another in the second lane; no storey."""
    ifc = ifcopenshell.api.project.create_file(version="IFC4X3")
    project = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcProject", name="Infra")
    ifcopenshell.api.unit.assign_unit(ifc, length={"is_metric": True, "raw": "METERS"})
    context = ifcopenshell.api.context.add_context(ifc, context_type="Model", context_identifier="Body",
                                                   target_view="MODEL_VIEW")
    make = lambda cls, name: ifcopenshell.api.root.create_entity(ifc, ifc_class=cls, name=name)
    site, bridge, deck = make("IfcSite", "Valley"), make("IfcBridge", "River bridge"), make("IfcBridgePart", "Deck")
    road, lane1, lane2 = make("IfcRoad", "Approach road"), make("IfcRoadPart", "Lane"), make("IfcRoadPart", "Lane")
    _ordered(ifc, project, [site])
    _ordered(ifc, site, [bridge, road])
    _ordered(ifc, bridge, [deck])
    _ordered(ifc, road, [lane1, lane2])
    _box_wall(ifc, deck, context, name="Parapet")
    _box_wall(ifc, lane2, context, name="Kerb")
    return ifc, {"site": site, "bridge": bridge, "deck": deck, "road": road, "lane1": lane1, "lane2": lane2}


def _walls(out):
    return {d["description"]: d for d in products_of(out).values()}


def test_facilities_and_parts_become_nodes(tmp_path):
    ifc, e = _infra_file()
    src = tmp_path / "infra.ifc"
    ifc.write(str(src))
    out = tmp_path / "infra.oebf"
    report = import_ifc(src, out).to_dict()
    model = _json(out / "model.json")
    tree = [(n["type"], n["id"], n["ifc_type"], n["name"], n["global_id"]) for n in nodes_of(model)]
    assert tree == [
        ("Site", "site-valley", "IfcSite", "Valley", e["site"].GlobalId),
        ("Facility", "facility-river-bridge", "IfcBridge", "River bridge", e["bridge"].GlobalId),
        ("FacilityPart", "facility-part-deck", "IfcBridgePart", "Deck", e["deck"].GlobalId),
        ("Facility", "facility-approach-road", "IfcRoad", "Approach road", e["road"].GlobalId),
        ("FacilityPart", "facility-part-lane", "IfcRoadPart", "Lane", e["lane1"].GlobalId),
        ("FacilityPart", "facility-part-lane-2", "IfcRoadPart", "Lane", e["lane2"].GlobalId),   # unique id
    ]
    assert bundle_tree(model["hierarchy"]) == ifc_tree(ifc)
    assert model["hierarchy"]["description"] == "Infra"
    walls = _walls(out)
    assert walls["Parapet"]["parent_group_id"] == "facility-part-deck"
    assert walls["Kerb"]["parent_group_id"] == "facility-part-lane-2"
    # a storey-less file: no storey at all, not even the default one
    assert model["storeys"] == [] and not (out / "groups" / f"{DEFAULT_GROUP}.json").exists()
    assert model["groups"] == ["facility-part-deck", "facility-part-lane-2"]
    check_parents(out)
    check_containers(out, ifc)
    for cls in ("IfcSite", "IfcBridge", "IfcBridgePart", "IfcRoad", "IfcRoadPart"):
        (row,) = [c for c in report["classes"] if c["ifc_class"] == cls]
        assert set(row["imported"]) == {"spatial"} and row["folded"] == 0
    assert _errors(out) == []


def test_import_is_deterministic(tmp_path):
    ifc, _ = _infra_file()
    src = tmp_path / "infra.ifc"
    ifc.write(str(src))
    import_ifc(src, tmp_path / "a.oebf")
    import_ifc(src, tmp_path / "b.oebf")
    assert _json(tmp_path / "a.oebf" / "model.json")["hierarchy"] == _json(tmp_path / "b.oebf" / "model.json")["hierarchy"]


def test_element_under_no_spatial_element_goes_to_the_default_storey(tmp_path):
    ifc, e = _infra_file()
    loose = _box_wall(ifc, e["deck"], ifc.by_type("IfcGeometricRepresentationContext")[0], name="Loose")
    ifcopenshell.api.spatial.unassign_container(ifc, products=[loose])
    src = tmp_path / "loose.ifc"
    ifc.write(str(src))
    out = tmp_path / "loose.oebf"
    import_ifc(src, out)
    model = _json(out / "model.json")
    assert _walls(out)["Loose"]["parent_group_id"] == DEFAULT_GROUP
    assert model["storeys"] == [DEFAULT_GROUP]
    default = next(c for c in model["hierarchy"]["children"] if isinstance(c, dict) and c["id"] == DEFAULT_GROUP)
    assert default["type"] == "Storey" and _walls(out)["Loose"]["id"] in default["children"]
    assert _walls(out)["Parapet"]["parent_group_id"] == "facility-part-deck"
    check_parents(out)
    assert _errors(out) == []


def test_file_with_no_spatial_structure_keeps_the_default_storey(tmp_path):
    ifc = ifcopenshell.api.project.create_file(version="IFC4")
    ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcProject", name="Bare")
    ifcopenshell.api.unit.assign_unit(ifc, length={"is_metric": True, "raw": "METERS"})
    context = ifcopenshell.api.context.add_context(ifc, context_type="Model", context_identifier="Body",
                                                   target_view="MODEL_VIEW")
    storey = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingStorey", name="tmp")
    wall = _box_wall(ifc, storey, context, name="Alone")
    ifcopenshell.api.spatial.unassign_container(ifc, products=[wall])
    ifc.remove(storey)
    src = tmp_path / "bare.ifc"
    ifc.write(str(src))
    out = tmp_path / "bare.oebf"
    import_ifc(src, out)
    model = _json(out / "model.json")
    assert [(c["type"], c["id"]) for c in model["hierarchy"]["children"]] == [("Storey", DEFAULT_GROUP)]
    assert _walls(out)["Alone"]["parent_group_id"] == DEFAULT_GROUP
    assert model.get("groups", []) == []
    assert _errors(out) == []


def test_round_trip_keeps_facilities_parts_and_containers(tmp_path):
    ifc, e = _infra_file()
    src = tmp_path / "infra.ifc"
    ifc.write(str(src))
    out = tmp_path / "infra.oebf"
    import_ifc(src, out)
    ifc_path = tmp_path / "rt.ifc"
    export_ifc(out, ifc_path)
    exported = ifcopenshell.open(str(ifc_path))
    assert exported.schema == "IFC4"
    # IFC4 has no facility classes: an IfcBuilding with ObjectType the class; a part is PARTIAL
    buildings = {b.GlobalId: b for b in exported.by_type("IfcBuilding")}
    for key, cls, composition in (("bridge", "IfcBridge", "ELEMENT"), ("deck", "IfcBridgePart", "PARTIAL"),
                                  ("road", "IfcRoad", "ELEMENT"), ("lane1", "IfcRoadPart", "PARTIAL"),
                                  ("lane2", "IfcRoadPart", "PARTIAL")):
        b = buildings[e[key].GlobalId]
        assert (b.Name, b.ObjectType, b.CompositionType) == (e[key].Name, cls, composition)
    (site,) = exported.by_type("IfcSite")
    assert (site.Name, site.GlobalId) == ("Valley", e["site"].GlobalId)
    assert buildings[e["deck"].GlobalId].Decomposes[0].RelatingObject.GlobalId == e["bridge"].GlobalId
    walls = {w.Name: w for w in exported.by_type("IfcWall")}
    assert container_of(walls["Parapet"]) == e["deck"].GlobalId
    assert container_of(walls["Kerb"]) == e["lane2"].GlobalId

    assert exported.by_type("IfcBuildingStorey") == []   # no made-up storey (#359)

    again = tmp_path / "rt.oebf"
    import_ifc(ifc_path, again)
    first, second = _json(out / "model.json"), _json(again / "model.json")
    keep = lambda model: [(n["type"], n["id"], n["ifc_type"], n["name"], n["global_id"]) for n in nodes_of(model)
                          if n["type"] in CONTAINERS]
    assert keep(second) == keep(first)
    assert bundle_tree(second["hierarchy"]) == bundle_tree(first["hierarchy"])
    assert second["storeys"] == []
    assert _walls(again)["Parapet"]["parent_group_id"] == "facility-part-deck"
    assert _walls(again)["Kerb"]["parent_group_id"] == "facility-part-lane-2"
    check_parents(again)
    assert _errors(again) == []


# --- storey-less bundles (#359) ---------------------------------------------------------------------------------------

def _infra_bundle(tmp_path):
    ifc, e = _infra_file()
    src = tmp_path / "infra.ifc"
    ifc.write(str(src))
    out = tmp_path / "infra.oebf"
    import_ifc(src, out)
    return out, e


def _edit(path, change):
    doc = _json(path)
    change(doc)
    path.write_text(json.dumps(doc))


def _export(bundle, tmp_path):
    ifc_path = tmp_path / "out.ifc"
    export_ifc(bundle, ifc_path)
    return ifc_path, ifcopenshell.open(str(ifc_path))


def test_loose_wall_goes_in_the_first_facility(tmp_path):
    out, e = _infra_bundle(tmp_path)
    loose = dict(_walls(out)["Parapet"], id="element-loose", description="Loose")
    del loose["parent_group_id"], loose["provenance"]
    (out / "elements" / "element-loose.json").write_text(json.dumps(loose))
    _edit(out / "model.json", lambda m: m["elements"].append("element-loose"))
    # the element schema requires parent_group_id, and a re-import restores the file as it was: no new error
    problems = lambda bundle: [(p.code, p.path, p.message) for p in _errors(bundle)]
    before = problems(out)
    assert [(c, p) for c, p, _ in before] == [("schema", "elements/element-loose.json")]
    ifc_path, exported = _export(out, tmp_path)
    assert exported.by_type("IfcBuildingStorey") == []
    walls = {w.Name: w for w in exported.by_type("IfcWall")}
    assert walls["Loose"].ContainedInStructure[0].RelatingStructure.GlobalId == e["bridge"].GlobalId
    again = tmp_path / "rt.oebf"
    import_ifc(ifc_path, again)
    assert problems(again) == before


def _only_the_site(bundle):
    """Cut the infra bundle down to its named site, with every element's parent set to the site."""
    def change(model):
        (site,) = [c for c in model["hierarchy"]["children"] if isinstance(c, dict)]
        site["children"] = []
        model["groups"] = []

    _edit(bundle / "model.json", change)
    for element_id in _json(bundle / "model.json")["elements"]:
        _edit(bundle / "elements" / f"{element_id}.json", lambda d: d.update(parent_group_id="site-valley"))


def _add_loose_wall(bundle):
    """A wall with no parent_group_id that no hierarchy node lists."""
    loose = dict(_walls(bundle)["Parapet"], id="element-loose", description="Loose")
    del loose["provenance"]
    loose.pop("parent_group_id", None)
    (bundle / "elements" / "element-loose.json").write_text(json.dumps(loose))
    _edit(bundle / "model.json", lambda m: m["elements"].append("element-loose"))


def _node_types(bundle):
    return [n["type"] for n in nodes_of(_json(bundle / "model.json"))]


def test_wall_of_a_lone_site_is_contained_in_it(tmp_path):
    out, e = _infra_bundle(tmp_path)
    _only_the_site(out)
    _add_loose_wall(out)
    _, exported = _export(out, tmp_path)
    assert exported.by_type("IfcBuilding") == []   # no made-up building (#387)
    assert exported.by_type("IfcBuildingStorey") == []
    walls = exported.by_type("IfcWall")
    assert "Loose" in {w.Name for w in walls} and len(walls) > 1
    assert all(w.ContainedInStructure[0].RelatingStructure.GlobalId == e["site"].GlobalId for w in walls)
    again = tmp_path / "rt.oebf"
    import_ifc(tmp_path / "out.ifc", again)
    assert "Building" not in _node_types(again)


def test_loose_assembly_and_space_of_a_lone_site_go_in_it(tmp_path, capsys):
    out, e = _infra_bundle(tmp_path)
    wall_id = _walls(out)["Kerb"]["id"]
    _only_the_site(out)
    (out / "groups" / "group-loose.json").write_text(json.dumps(
        {"id": "group-loose", "type": "Group", "ifc_type": "IfcElementAssembly", "name": "group-loose",
         "children": [wall_id]}))
    (out / "spaces").mkdir(exist_ok=True)
    (out / "spaces" / "space-a.json").write_text(json.dumps(
        {"id": "space-a", "type": "Space", "name": "Void", "storey_id": "storey-nowhere",
         "seed": {"x": 50.0, "y": 50.0}}))
    _edit(out / "model.json", lambda m: m.update(groups=["group-loose"], spaces=["space-a"]))
    _, exported = _export(out, tmp_path)
    assert exported.by_type("IfcBuilding") == []
    (space,) = exported.by_type("IfcSpace")
    assert space.Decomposes[0].RelatingObject.GlobalId == e["site"].GlobalId
    assert "placed in the first site" in capsys.readouterr().out
    (assembly,) = exported.by_type("IfcElementAssembly")
    assert assembly.ContainedInStructure[0].RelatingStructure.GlobalId == e["site"].GlobalId


def _ground_storey_node():
    return {"type": "Storey", "id": "storey-ground", "ifc_type": "IfcBuildingStorey", "description": "Ground",
            "elevation": 0.0, "children": []}


def test_storey_under_a_named_site_needs_no_building(tmp_path):
    out, e = _infra_bundle(tmp_path)
    _only_the_site(out)
    _add_loose_wall(out)
    _edit(out / "model.json", lambda m: m["hierarchy"]["children"][0]["children"].append(_ground_storey_node()))
    _, exported = _export(out, tmp_path)
    assert exported.by_type("IfcBuilding") == []
    (storey,) = exported.by_type("IfcBuildingStorey")
    assert storey.Decomposes[0].RelatingObject.GlobalId == e["site"].GlobalId
    walls = {w.Name: w for w in exported.by_type("IfcWall")}
    assert walls["Loose"].ContainedInStructure[0].RelatingStructure == storey


@pytest.mark.parametrize("case", ["storey with no parent node", "unnamed building node", "building classifications"])
def test_building_is_still_written_when_something_needs_it(case, tmp_path):
    out, e = _infra_bundle(tmp_path)
    _only_the_site(out)
    items = [{"system": "Uniclass 2015", "identification": "En_10", "name": "Buildings"}]
    if case == "storey with no parent node":   # an editor storey: a group listed in model `storeys`
        (out / "groups" / "storey-ground.json").write_text(json.dumps(
            {"id": "storey-ground", "type": "Group", "ifc_type": "IfcBuildingStorey", "name": "Ground", "z_m": 0.0}))
        _edit(out / "model.json", lambda m: m.update(storeys=["storey-ground"]))
    elif case == "unnamed building node":
        _edit(out / "model.json", lambda m: m["hierarchy"]["children"][0]["children"].append(
            {"type": "Building", "id": "building-main", "children": []}))
    else:
        _edit(out / "model.json", lambda m: m.update(building={"classifications": items}))
    _, exported = _export(out, tmp_path)
    (building,) = exported.by_type("IfcBuilding")
    assert building.Name == "Building"
    assert building.Decomposes[0].RelatingObject.GlobalId == e["site"].GlobalId
    if case == "storey with no parent node":
        (storey,) = exported.by_type("IfcBuildingStorey")
        assert storey.Decomposes[0].RelatingObject == building
    if case == "building classifications":
        (rel,) = [r for r in building.HasAssociations if r.is_a("IfcRelAssociatesClassification")]
        assert rel.RelatingClassification.Identification == "En_10"


def test_assemblies_and_space_in_a_bundle_with_no_storey(tmp_path, capsys):
    out, e = _infra_bundle(tmp_path)
    walls = _walls(out)

    def assembly(group_id, wall, **extra):
        (out / "groups" / f"{group_id}.json").write_text(json.dumps(
            {"id": group_id, "type": "Group", "ifc_type": "IfcElementAssembly", "name": group_id,
             "children": [walls[wall]["id"]], **extra}))

    assembly("group-placed", "Kerb", parent_group_id="facility-approach-road")
    assembly("group-loose", "Parapet")
    (out / "spaces").mkdir(exist_ok=True)
    (out / "spaces" / "space-a.json").write_text(json.dumps(
        {"id": "space-a", "type": "Space", "name": "Void", "storey_id": "facility-river-bridge",
         "seed": {"x": 50.0, "y": 50.0}}))

    def listed(model):
        model["groups"] += ["group-placed", "group-loose"]
        model["spaces"] = ["space-a"]

    _edit(out / "model.json", listed)
    _, exported = _export(out, tmp_path)
    assert exported.by_type("IfcBuildingStorey") == []
    (space,) = exported.by_type("IfcSpace")
    assert space.Decomposes[0].RelatingObject.GlobalId == e["bridge"].GlobalId
    assert "placed in the first building" in capsys.readouterr().out
    held = {a.Name: a.ContainedInStructure[0].RelatingStructure.GlobalId
            for a in exported.by_type("IfcElementAssembly")}
    assert held == {"group-placed": e["road"].GlobalId, "group-loose": e["deck"].GlobalId}


def test_bundle_with_no_named_node_and_no_storey_gets_a_ground_floor(tmp_path):
    out, _ = _infra_bundle(tmp_path)

    def bare(model):
        model["hierarchy"]["children"] = []
        model["groups"] = []

    _edit(out / "model.json", bare)
    _, exported = _export(out, tmp_path)
    (storey,) = exported.by_type("IfcBuildingStorey")
    assert storey.Name == "Ground Floor"
    assert all(w.ContainedInStructure[0].RelatingStructure == storey for w in exported.by_type("IfcWall"))


# --- validator --------------------------------------------------------------------------------------------------------

def test_group_in_an_unknown_parent_is_still_storey_missing(tmp_path):
    src = FIXTURES / "buildingsmart" / "ifc4-Building-Structural.ifc"
    out = tmp_path / "out.oebf"
    import_ifc(src, out)
    model = _json(out / "model.json")
    roof_id = next(g for g in model["groups"] if _json(out / "groups" / f"{g}.json")["ifc_type"] == "IfcRoof")
    roof_file = out / "groups" / f"{roof_id}.json"
    roof = _json(roof_file)
    assert roof["parent_group_id"] == "site-house-site" and _errors(out) == []
    roof["parent_group_id"] = "site-nowhere"
    roof_file.write_text(json.dumps(roof))
    (problem,) = [p for p in _errors(out) if p.code == "storey-missing"]
    assert "site-nowhere" in problem.message and "site, building or facility" in problem.message


# --- older bundles ----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("name", ["terraced-house.oebf", "nmb-two-storey.oebf"])
def test_bundle_with_unnamed_site_and_building_exports_one_of_each(name, tmp_path):
    bundle = tmp_path / name
    shutil.copytree(EXAMPLES / name, bundle)
    hierarchy = _json(bundle / "model.json")["hierarchy"]
    assert [(n["type"], n["id"], n.get("name")) for n in nodes_of({"hierarchy": hierarchy})][:2] == \
        [("Site", "site-main", None), ("Building", "building-main", None)]
    ifc_path = tmp_path / "out.ifc"
    export_ifc(bundle, ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    (site,) = ifc.by_type("IfcSite")
    (building,) = ifc.by_type("IfcBuilding")
    assert (site.Name, building.Name) == ("Site", "Building")
    assert building.Decomposes[0].RelatingObject == site
    assert site.Decomposes[0].RelatingObject.is_a("IfcProject")
    assert all(s.Decomposes[0].RelatingObject == building for s in ifc.by_type("IfcBuildingStorey"))
