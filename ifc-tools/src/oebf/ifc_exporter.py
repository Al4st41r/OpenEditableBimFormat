import json
import math
import weakref
from pathlib import Path

import ifcopenshell
import ifcopenshell.api
import ifcopenshell.guid
import ifcopenshell.api.root
import ifcopenshell.api.unit
import ifcopenshell.api.context
import ifcopenshell.api.project
import ifcopenshell.api.spatial
import ifcopenshell.util.element
import ifcopenshell.api.aggregate
import ifcopenshell.api.geometry
import ifcopenshell.api.material
import numpy as np
from . import ifc_mapping
from . import ifc_openings
from .ifc_shapes import _circle_through, arc_points, section_frame
import ifcopenshell.api.pset
import ifcopenshell.util.placement
from . import top_attach
from . import wall_top
from . import slab_profile
from . import roof_slopes
from . import ifc_classifications
from . import ifc_attributes
from .georeference import write_georeference
from . import spaces as oebf_spaces

# Default wall height when the profile has no explicit height field
WALL_HEIGHT = 2.7


@ifc_classifications.recording_materials()
def export_ifc(oebf_dir: Path, ifc_path: Path, parts_per_piece: bool = False, target: str = "generic") -> None:
    """Export a bundle to IFC4. `parts_per_piece` writes a wall of several pieces (legs, curves, the runs of a sloping
    wall) as an IfcWall holding its Axis and layer set, with one IfcBuildingElementPart per piece aggregated under it,
    rather than one IfcWall with a multi-item body (#202). `target` "archicad" adds presentation layers and an
    ARCHICAD classification on top of the generic export (see archicad.py, #132)."""
    if target not in ("generic", "archicad"):
        raise ValueError(f"unknown export target {target!r}: use 'generic' or 'archicad'")
    manifest = json.loads((oebf_dir / "manifest.json").read_text())
    model_data = json.loads((oebf_dir / "model.json").read_text())
    materials_lib = json.loads((oebf_dir / "materials" / "library.json").read_text())
    mat_by_id = {m["id"]: m for m in materials_lib.get("materials", [])}
    mapping = ifc_mapping.load_mapping(oebf_dir)

    ifc = ifcopenshell.api.project.create_file(version="IFC4")
    project = ifcopenshell.api.root.create_entity(
        ifc, ifc_class="IfcProject", name=manifest["project_name"]
    )
    # the geometry below is written in metres, so say so (the default unit is millimetres)
    ifcopenshell.api.unit.assign_unit(ifc, length={"is_metric": True, "raw": "METERS"})
    model_context = ifcopenshell.api.context.add_context(ifc, context_type="Model")
    body_context = ifcopenshell.api.context.add_context(
        ifc, context_type="Model", context_identifier="Body",
        target_view="MODEL_VIEW", parent=model_context,
    )
    # the reference line of a wall whose path is not one straight line (#180)
    axis_context = ifcopenshell.api.context.add_context(
        ifc, context_type="Model", context_identifier="Axis", target_view="GRAPH_VIEW",
        parent=model_context,
    )

    used_ids = set()   # GlobalIds given out so far: a repeated provenance.global_id is used once (#295)
    # the named sites, buildings and facilities of the hierarchy (#326), nested as there; a bundle with none (editor
    # bundles, older imports with site-main / building-main) gets one IfcSite "Site" and one IfcBuilding "Building"
    containers, storey_parent, node_items = _export_spatial_nodes(ifc, project, model_data, used_ids)
    levels = sorted(_levels(oebf_dir, model_data), key=lambda lv: lv["elevation"])
    site = next((e for e in containers.values() if e.is_a("IfcSite")), None)
    building = next((containers[nid] for nid, t in _container_nodes(model_data) if t == "Building"), None) \
        or next((e for e in containers.values() if e.is_a("IfcBuilding")), None)
    # with a named site and no named building or facility, a building is made up only if something needs it (#387)
    if building is None and (site is None or _needs_building(model_data, levels, containers, storey_parent)):
        building = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuilding", name="Building")
        if site is None:
            site = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSite", name="Site")
            ifcopenshell.api.aggregate.assign_object(ifc, relating_object=project, products=[site])
        ifcopenshell.api.aggregate.assign_object(ifc, relating_object=site, products=[building])
    # with no IfcSite (a hierarchy of buildings only) the map conversion is still written, without a reference point
    write_georeference(ifc, model_data.get("georeference"), body_context, site)
    # one IfcBuildingStorey per storey in the bundle, lowest first; everything is exported into the lowest (else the
    # first building or facility, else the first site) and then moved to its own (_assign_storeys). A bundle with no
    # storeys and no named nodes gets one "Ground Floor"; with named nodes it gets none, so a re-import gains no empty
    # storey (#359). A storey goes under its parent node in the hierarchy, else the first building.
    storeys = {}
    fallback = [] if containers else [{"id": None, "elevation": None, "name": "Ground Floor"}]
    for lv in levels or fallback:
        st = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcBuildingStorey", name=lv["name"])
        if lv.get("global_id"):
            st.GlobalId = ifc_openings.product_guid({"provenance": {"global_id": lv["global_id"]}}, used_ids)
        if lv["elevation"] is not None:
            st.Elevation = float(lv["elevation"])
        parent = containers.get(storey_parent.get(lv["id"])) or building
        _aggregate_in_order(ifc, parent, st)
        storeys[lv["id"]] = st
    storey = next(iter(storeys.values()), building or site)   # the default container of a product
    places = {**storeys, **containers}   # where a product may be contained: a storey or a container node (#326)

    exported = {}   # OEBF id -> IFC entity, for the property sets that refer back to elements
    for element_id in model_data.get("elements", []):
        entity = _export_element(ifc, oebf_dir, element_id, storey, body_context, mat_by_id, mapping, axis_context,
                                 parts_per_piece, used_ids)
        if entity is not None:
            exported[element_id] = entity

    for slab_id in model_data.get("slabs", []):
        entity = _export_slab(ifc, oebf_dir, slab_id, storey, body_context, mat_by_id, mapping, used_ids)
        if entity is not None:
            exported[slab_id] = entity

    ifc_openings.export_openings_and_objects(ifc, oebf_dir, model_data, storey, body_context, exported, mapping, mat_by_id,
                                           used_ids)
    _assign_storeys(ifc, oebf_dir, model_data, places, storey)
    # after _assign_storeys, which moves the parts to their storeys: the assemblies take them out again (#324)
    assemblies = _export_assemblies(ifc, oebf_dir, model_data, places, storey, exported, used_ids, mapping)
    # after _assign_storeys: a space is aggregated by its storey (else the default), not contained in it
    spaces = _export_spaces(ifc, oebf_dir, model_data, storeys, storey, body_context, mapping, used_ids)
    # after every product, so any of them can be a member of a group or system (#325)
    members = {**exported, **assemblies,
               **{ifcopenshell.util.element.get_pset(e, "OEBF_Element", "OebfId"): e for e in spaces}}
    _export_groups(ifc, oebf_dir, model_data, members, used_ids, mapping)
    _export_junctions(ifc, oebf_dir, model_data, exported)
    _export_bundle_extensions(ifc, project, oebf_dir, model_data, exported)
    _export_classifications(ifc, oebf_dir, model_data, project, node_items, storeys, site, building)
    # after property sets, quantity sets and classifications (#323)
    ifc_attributes.write_types(ifc, _PENDING_TYPES.pop(ifc, []))
    if target == "archicad":
        from . import archicad
        archicad.apply_export_profile(ifc, oebf_dir, model_data, exported)

    ifc.write(str(ifc_path))


_CONTAINER_NODES = ("Site", "Building", "Facility", "FacilityPart")


def _container_nodes(model_data) -> list:
    """[(node id, node type)] of the named Site, Building, Facility and FacilityPart nodes of the hierarchy (#326), in
    hierarchy order. A node with no name (site-main / building-main of an older import) is not one."""
    out = []

    def walk(node):
        if isinstance(node, dict):
            if node.get("type") in _CONTAINER_NODES and node.get("name") and isinstance(node.get("id"), str):
                out.append((node["id"], node["type"]))
            for child in node.get("children", []) or ():
                walk(child)

    walk(model_data.get("hierarchy"))
    return out


def _needs_building(model_data, levels, containers, storey_parent) -> bool:
    """Whether a bundle with a named site and no named building or facility still needs an IfcBuilding (#387): a
    storey of `levels` has no parent among the container nodes, the hierarchy holds an unnamed Building, Facility or
    FacilityPart node, or model.building has classifications, which need an entity to go on."""
    if any(containers.get(storey_parent.get(lv["id"])) is None for lv in levels):
        return True
    building = model_data.get("building")
    if isinstance(building, dict) and building.get("classifications"):
        return True

    def holds_building(node):
        return isinstance(node, dict) and (node.get("type") in ("Building", "Facility", "FacilityPart")
                                           or any(holds_building(c) for c in node.get("children", []) or ()))

    return holds_building(model_data.get("hierarchy"))


def _aggregate_in_order(ifc, parent, child) -> None:
    """Aggregate `child` under `parent`, after the children it already has: assign_object keeps no order, and the
    importer reads the order of the hierarchy from the order of RelatedObjects (#326)."""
    rel = next((r for r in parent.IsDecomposedBy or () if r.is_a("IfcRelAggregates")), None)
    before = [o for o in rel.RelatedObjects if o != child] if rel is not None else []
    rel = ifcopenshell.api.aggregate.assign_object(ifc, relating_object=parent, products=[child])
    if rel is not None:
        rel.RelatedObjects = before + [child]


def _export_spatial_nodes(ifc, project, model_data, used) -> tuple:
    """One spatial element per named Site, Building, Facility and FacilityPart node of the hierarchy (#326), with its
    name and GlobalId, aggregated under the nearest such node above it, else the project. IFC4 has no facility
    classes: a Facility is an IfcBuilding with ObjectType its ifc_type, a FacilityPart one with CompositionType
    PARTIAL as well. Returns ({node id: entity}, {storey id: id of the nearest node above it},
    [(entity, the node's classifications)] in hierarchy order)."""
    entities, storey_parent, node_items = {}, {}, []

    def walk(node, parent_id):
        if not isinstance(node, dict):
            return
        node_id = parent_id
        kind = node.get("type")
        if kind in _CONTAINER_NODES and node.get("name") and isinstance(node.get("id"), str) \
                and node["id"] not in entities:
            ifc_class = "IfcSite" if kind == "Site" else "IfcBuilding"
            entity = ifcopenshell.api.root.create_entity(ifc, ifc_class=ifc_class, name=str(node["name"]))
            entity.GlobalId = ifc_openings.product_guid({"provenance": {"global_id": node.get("global_id")}}, used)
            if kind in ("Facility", "FacilityPart"):
                entity.ObjectType = str(node.get("ifc_type") or ("IfcFacility" if kind == "Facility" else "IfcFacilityPart"))
            entity.CompositionType = "PARTIAL" if kind == "FacilityPart" else "ELEMENT"
            parent = entities.get(parent_id) or project
            _aggregate_in_order(ifc, parent, entity)
            entities[node["id"]] = entity
            node_items.append((entity, node.get("classifications")))
            node_id = node["id"]
        elif kind == "Storey" and isinstance(node.get("id"), str) and parent_id:
            storey_parent.setdefault(node["id"], parent_id)
        for child in node.get("children", []) or ():
            walk(child, node_id)

    walk(model_data.get("hierarchy"), None)
    return entities, storey_parent, node_items


def _export_classifications(ifc, oebf_dir, model_data, project, node_items, storeys, site, building) -> None:
    """The `classifications` of the project, spatial nodes, storeys, products and materials as
    IfcClassificationReferences (#322, #354). An older bundle's `site` and `building` lists go on the first of each;
    `site` or `building` is None when the export has none."""
    docs = {}   # OEBF id -> its classification items

    def items_of(oebf_id):
        if oebf_id not in docs:
            docs[oebf_id] = []
            for folder in ("elements", "slabs", "objects", "openings", "spaces", "groups"):
                doc = _read_json(oebf_dir / folder / f"{oebf_id}.json")
                if isinstance(doc, dict):
                    docs[oebf_id] = ifc_classifications.clean_items(doc.get("classifications"))
                    break
        return docs[oebf_id]

    carriers = [(project, (model_data.get("hierarchy") or {}).get("classifications")), *node_items,
                (site, (model_data.get("site") or {}).get("classifications")),
                (building, (model_data.get("building") or {}).get("classifications"))]
    for storey_id, st in storeys.items():
        group = _read_json(oebf_dir / "groups" / f"{storey_id}.json") if storey_id else None
        carriers.append((st, group.get("classifications") if isinstance(group, dict) else None))
    for entity in list(ifc.by_type("IfcElement")) + list(ifc.by_type("IfcSpace")) + list(ifc.by_type("IfcGroup")):
        oebf_id = ifcopenshell.util.element.get_pset(entity, "OEBF_Element", "OebfId")
        if oebf_id:
            carriers.append((entity, items_of(oebf_id)))
    written = ifc_classifications.written_materials()
    library = _read_json(oebf_dir / "materials" / "library.json") or {}
    materials = [(written[m["id"]], m.get("classifications")) for m in library.get("materials", [])
                 if m.get("id") in written]
    ifc_classifications.write_classifications(ifc, [c for c in carriers if c[0] is not None and c[1]], materials)


def _export_element(ifc, oebf_dir, element_id, storey, body_context, mat_by_id, mapping, axis_context=None,
                    parts_per_piece=False, used=None):
    try:
        elem = json.loads((oebf_dir / "elements" / f"{element_id}.json").read_text())
        path_data = json.loads((oebf_dir / "paths" / f"{elem['path_id']}.json").read_text())
        profile_data = json.loads(
            (oebf_dir / "profiles" / f"{elem['profile_id']}.json").read_text()
        )
    except (FileNotFoundError, KeyError) as exc:
        print(f"  Warning: skipping {element_id}: {exc}")
        return None
    elem = top_attach.resolve(elem, oebf_dir)   # a top attached to a slab or roof above becomes a top plane (#305)

    # start_offset / end_offset: metres removed from that end of the path, negative extends (#98, #220); the
    # sloping top (#187) stays on the whole path, as in the viewer
    whole_path = path_data
    path_data = _offset_path(path_data, elem.get("start_offset") or 0.0, elem.get("end_offset") or 0.0)
    path_length, tangent = _path_length_and_tangent(path_data)
    regions = [l for l in profile_data["assembly"] if l.get("type") == "region" and len(l.get("vertices") or []) >= 3]
    # A section (a beam or column: regions only) is swept as solids per region; a wall with bands keeps its layer
    # set, its region layers (e.g. a DPC in one leaf, #127) left out of it. A wall of coursed regions only (a brick
    # gable, #253) is a wall too, its courses written as layers across their width (#257).
    layers, origin_x = _wall_layers(profile_data)
    section = bool(regions) and not layers
    if not section and abs(tangent["x"]) + abs(tangent["y"]) < 1e-9:
        print(f"  Warning: skipping {element_id}: its path is vertical, which the wall exporter cannot sweep")
        return None

    entity = ifcopenshell.api.root.create_entity(
        ifc, ifc_class=ifc_mapping.ifc_class(mapping, elem["ifc_type"]), name=elem["description"]
    )
    entity.GlobalId = ifc_openings.product_guid(elem, set() if used is None else used)
    _set_pset(ifc, entity, "OEBF_Element", {"OebfId": element_id})

    first = path_data["segments"][0]
    start = first.get("start") or first["points"][0]
    if section:
        made = _assign_region_body(ifc, entity, body_context, path_data, profile_data)
        _assign_profile_set(ifc, entity, elem["description"], made, mat_by_id, mapping)
    else:
        total_width = sum(layer["thickness"] for layer in layers)
        pieces = _plan_pieces(path_data)
        height = _wall_height(profile_data)
        tops = _top_planes(elem, whole_path)
        if tops:   # a sloping top (#187) sets the height: the body reaches its highest point and is clipped to it
            pts = _path_points(path_data)
            reach = max(origin_x, total_width - origin_x)
            above = wall_top.max_above(tops, pts, reach)
            if any(wall_top.boundary_of(t) is None for t in tops):
                if above > -math.inf:
                    height = max(above + 0.01, 0.01)
            elif above > height:
                # bounded planes only, rising above the profile height (#253): the body reaches them, and the parts of
                # the wall outside every boundary are held at the profile height by level bounded clips (an IFC clip
                # cannot take the complement of a polygon)
                tops = tops + wall_top.profile_height_caps(tops, _cap_points(path_data), height, reach + 0.01)
                height = above + 0.01
            # only bounded planes under the profile height (#222): the body keeps its profile height
        if len(pieces) == 1 and pieces[0]["type"] == "line":
            _assign_body_geometry(ifc, entity, body_context,
                                  start, tangent, path_length, total_width, origin_x, height,
                                  _end_angles(elem))
        else:
            _assign_footprint_body(ifc, entity, body_context, axis_context or body_context, element_id, path_data,
                                   pieces, total_width, origin_x, height, _end_angles(elem), parts_per_piece)
        if tops:
            _clip_top(ifc, entity, tops)
        _assign_material_layers(ifc, entity, layers, mat_by_id, mapping, origin_x,
                                layer_set_name=profile_data.get("description") or profile_data.get("id"))
        if parts_per_piece:
            _split_into_parts(ifc, entity, body_context)
    _assign_property_set(ifc, entity, elem.get("properties", {}), mapping)

    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[entity])
    return entity


# ── start and end offsets (#220) ─────────────────────────────────────────────

def _seg_kind(seg):
    if seg.get("type") == "arc" and seg.get("mid") and _circle_through(
            (seg["start"]["x"], seg["start"]["y"]), (seg["mid"]["x"], seg["mid"]["y"]), (seg["end"]["x"], seg["end"]["y"])):
        return "arc"
    return "points" if seg.get("points") else "line"


def _v(p):
    return np.array([float(p["x"]), float(p["y"]), float(p.get("z", 0.0))])


def _p(v, like=None):
    return {**(like or {}), "x": float(v[0]), "y": float(v[1]), "z": float(v[2])}


def _arc_geom(seg):
    """(centre, radius, start angle, signed sweep, z0, z1, 3D length) of an arc segment."""
    a, m, b = (_v(seg[k]) for k in ("start", "mid", "end"))
    piece = {"start": tuple(a), "mid": tuple(m), "end": tuple(b)}
    (cx, cy), r = _circle_through(tuple(a[:2]), tuple(m[:2]), tuple(b[:2]))
    sweep = _arc_sweep(piece) * (1.0 if _arc_ccw(piece) else -1.0)
    a0 = math.atan2(a[1] - cy, a[0] - cx)
    return (cx, cy), r, a0, sweep, a[2], b[2], math.hypot(abs(sweep) * r, b[2] - a[2])


def _seg_length(seg):
    kind = _seg_kind(seg)
    if kind == "arc":
        return _arc_geom(seg)[-1]
    pts = [_v(p) for p in seg["points"]] if kind == "points" else [_v(seg["start"]), _v(seg["end"])]
    return float(sum(np.linalg.norm(q - p) for p, q in zip(pts, pts[1:])))


def _reverse_seg(seg):
    if seg.get("points"):
        return {**seg, "points": list(reversed(seg["points"]))}
    return {**seg, "start": seg["end"], "end": seg["start"]}


def _trim_start(segments, d):
    """The segments with d metres removed from the start along the path (negative: extended along the start
    tangent). The caller makes sure d is less than the path's length."""
    segs = list(segments)
    if d < 0:
        seg, kind = segs[0], _seg_kind(segs[0])
        if kind == "line":
            a, b = _v(seg["start"]), _v(seg["end"])
            t = (b - a) / max(np.linalg.norm(b - a), 1e-12)
            segs[0] = {**seg, "start": _p(a + t * d, seg["start"])}
        elif kind == "points":
            pts = seg["points"]
            a, b = _v(pts[0]), _v(pts[1])
            t = (b - a) / max(np.linalg.norm(b - a), 1e-12)
            segs[0] = {**seg, "points": [_p(a + t * d, pts[0])] + pts[1:]}
        else:   # an arc gets a straight piece along its start tangent, rising as the arc does
            (cx, cy), r, a0, sweep, z0, z1, length = _arc_geom(seg)
            sign = 1.0 if sweep > 0 else -1.0
            t = np.array([-math.sin(a0) * sign * abs(sweep) * r, math.cos(a0) * sign * abs(sweep) * r, z1 - z0]) / length
            a = _v(seg["start"])
            segs.insert(0, {"type": "line", "start": _p(a + t * d), "end": seg["start"]})
        return segs
    remaining = d
    while len(segs) > 1 and _seg_length(segs[0]) <= remaining:
        remaining -= _seg_length(segs.pop(0))
    if remaining <= 0:
        return segs
    seg, kind = segs[0], _seg_kind(segs[0])
    if kind == "line":
        a, b = _v(seg["start"]), _v(seg["end"])
        segs[0] = {**seg, "start": _p(a + (b - a) * remaining / np.linalg.norm(b - a), seg["start"])}
    elif kind == "points":
        pts = list(seg["points"])
        while len(pts) > 2 and np.linalg.norm(_v(pts[1]) - _v(pts[0])) <= remaining:
            remaining -= float(np.linalg.norm(_v(pts[1]) - _v(pts[0])))
            pts.pop(0)
        a, b = _v(pts[0]), _v(pts[1])
        pts[0] = _p(a + (b - a) * remaining / np.linalg.norm(b - a), pts[0])
        segs[0] = {**seg, "points": pts}
    else:
        (cx, cy), r, a0, sweep, z0, z1, length = _arc_geom(seg)
        at = lambda f: np.array([cx + r * math.cos(a0 + sweep * f), cy + r * math.sin(a0 + sweep * f), z0 + (z1 - z0) * f])
        f = remaining / length
        segs[0] = {**seg, "start": _p(at(f), seg["start"]), "mid": _p(at((1.0 + f) / 2), seg["mid"])}
    return segs


def _offset_path(path_data, start_offset=0.0, end_offset=0.0):
    """The path with start_offset metres removed from its start and end_offset from its end, measured along it
    (negative extends), as the viewer does (sweep.js offsetPolyline). Offsets that would use up the whole path are
    left out. A path with an offset is no longer closed."""
    start_offset, end_offset = float(start_offset or 0.0), float(end_offset or 0.0)
    segments = path_data.get("segments") or []
    if not segments or (abs(start_offset) < 1e-12 and abs(end_offset) < 1e-12):
        return path_data
    if start_offset + end_offset >= sum(_seg_length(s) for s in segments) - 1e-9:
        return path_data
    segs = _trim_start(segments, start_offset)
    segs = [_reverse_seg(s) for s in reversed(_trim_start([_reverse_seg(s) for s in reversed(segs)], end_offset))]
    out = {**path_data, "segments": segs}
    out.pop("closed", None)
    return out


def _path_length_and_tangent(path_data):
    """Return (length, normalised tangent dict) from the first segment of the path."""
    seg = path_data["segments"][0]
    # a spline has no start and end of its own: they are its first and last points
    s, e = seg.get("start") or seg["points"][0], seg.get("end") or seg["points"][-1]
    dx = e["x"] - s["x"]
    dy = e["y"] - s["y"]
    dz = e.get("z", 0.0) - s.get("z", 0.0)
    length = math.sqrt(dx * dx + dy * dy + dz * dz)
    if length < 1e-9:
        return 1.0, {"x": 1.0, "y": 0.0, "z": 0.0}
    return length, {"x": dx / length, "y": dy / length, "z": dz / length}


def _wall_height(profile_data):
    """A wall's height: its profile's height_limit_m (an IFC import puts the wall's height there), else WALL_HEIGHT."""
    h = profile_data.get("height_limit_m")
    return float(h) if isinstance(h, (int, float)) and h > 0 else WALL_HEIGHT


def _path_points(path_data):
    """The path's points as (x, y, z): each segment's start, the last one's end (a spline's own points)."""
    pts = []
    for seg in path_data["segments"]:
        if "points" in seg:
            pts.extend(seg["points"])
        else:
            pts.append(seg["start"])
            if "mid" in seg:
                pts.append(seg["mid"])
            last = seg["end"]
    if "points" not in path_data["segments"][-1]:
        pts.append(last)
    return [(p["x"], p["y"], p.get("z", 0.0)) for p in pts]


def _cap_points(path_data):
    """The path as (x, y, z) points with each arc drawn as chords, for the profile-height clips (#253)."""
    pts = []
    for seg in path_data["segments"]:
        if seg.get("points"):
            seg_pts = [(p["x"], p["y"], p.get("z", 0.0)) for p in seg["points"]]
        elif seg.get("type") == "arc" and seg.get("mid"):
            a, m, b = ((seg[k]["x"], seg[k]["y"]) for k in ("start", "mid", "end"))
            plan = arc_points(a, m, b)
            z0, z1 = seg["start"].get("z", 0.0), seg["end"].get("z", 0.0)
            seg_pts = [(x, y, z0 + (z1 - z0) * i / (len(plan) - 1)) for i, (x, y) in enumerate(plan)]
        else:
            seg_pts = [(seg[k]["x"], seg[k]["y"], seg[k].get("z", 0.0)) for k in ("start", "end")]
        pts.extend(seg_pts if not pts else seg_pts[1:])
    return pts


def _top_planes(elem, path_data):
    """The element's sloping top (#187) as world planes, or []."""
    if not elem.get("top"):
        return []
    pts = _path_points(path_data)
    return wall_top.planes(elem["top"], pts[0], pts[-1])


def _clip_top(ifc, entity, tops):
    """Clip each body item of the entity by the half-space above each top plane (IfcBooleanClippingResult), after
    any angled-end clips, so the wall's clipping chain keeps its order. The planes are turned into the entity's own
    placement, as its body is. A plane with a plan boundary (#222) is an IfcPolygonalBoundedHalfSpace whose Position
    is the entity's own frame (Z up), so its boundary prism runs straight up and down."""
    m = np.linalg.inv(np.array(ifcopenshell.util.placement.get_local_placement(entity.ObjectPlacement), dtype=float))
    for rep in entity.Representation.Representations:
        if rep.RepresentationIdentifier != "Body":
            continue
        items, csg = [], False
        for body in rep.Items:
            for point, normal, *rest in tops:
                bound = rest[0] if rest else None
                p = m @ np.array([*point, 1.0])
                n = m[:3, :3] @ np.array(normal)
                n = n / np.linalg.norm(n)
                ref = np.cross(n, [0.0, 0.0, 1.0] if abs(n[2]) < 0.9 else [1.0, 0.0, 0.0])
                ref = ref / np.linalg.norm(ref)
                plane = ifc.create_entity("IfcPlane", Position=ifc.create_entity(
                    "IfcAxis2Placement3D",
                    Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[float(v) for v in p[:3]]),
                    Axis=ifc.create_entity("IfcDirection", DirectionRatios=[float(v) for v in n]),
                    RefDirection=ifc.create_entity("IfcDirection", DirectionRatios=[float(v) for v in ref])))
                # AgreementFlag FALSE: the half-space is above the plane (the side its normal points to) and is removed
                if bound:
                    local = [tuple(float(v) for v in (m @ np.array([x, y, 0.0, 1.0]))[:2]) for x, y in bound]
                    half = ifc.create_entity(
                        "IfcPolygonalBoundedHalfSpace", BaseSurface=plane, AgreementFlag=False,
                        Position=ifc.create_entity("IfcAxis2Placement3D", Location=ifc.create_entity(
                            "IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])),
                        PolygonalBoundary=_curve(ifc, [{"type": "line", "start": a, "end": b}
                                                       for a, b in zip(local, local[1:] + local[:1])], closed=True))
                else:
                    half = ifc.create_entity("IfcHalfSpaceSolid", BaseSurface=plane, AgreementFlag=False)
                # a clipping result takes only a swept solid or another clipping result as its first operand
                clip = body.is_a("IfcSweptAreaSolid") or body.is_a("IfcSweptDiskSolid") or body.is_a("IfcBooleanClippingResult")
                body = ifc.create_entity("IfcBooleanClippingResult" if clip else "IfcBooleanResult", Operator="DIFFERENCE",
                                         FirstOperand=body, SecondOperand=half)
                csg = csg or not clip
            items.append(body)
        rep.Items = items
        rep.RepresentationType = "CSG" if csg else "Clipping"


def _end_angles(elem):
    """{"start"|"end": degrees} for the element's 'angled' ends that have an angle other than square."""
    out = {}
    for end in ("start", "end"):
        a = elem.get(f"cap_{end}_angle_deg")
        if elem.get(f"cap_{end}") == "angled" and isinstance(a, (int, float)) and 1e-6 < abs(a) < 89.9:
            out[end] = float(a)
    return out


def _assign_body_geometry(ifc, entity, context,
                          start, tangent, path_length, total_width, origin_x, height, angles=None):
    """
    Create an IfcExtrudedAreaSolid for the wall body and assign it to the entity.

    The wall footprint (XY plane of the solid's local position) is a rectangle:
      - X axis  = path tangent (wall length direction)
      - Y axis  = wall normal (across thickness)
      - Depth   = wall height (Z direction)
    The rectangle is path_length × total_width, offset in Y so the centreline
    aligns with origin_x.

    An angled end (`angles`: degrees from square, as the element's cap_<end>_angle_deg) runs the solid on past the
    path's end far enough to reach the cut, and cuts it with a vertical half-space through the path's end point
    (IfcBooleanClippingResult): the way other tools clip a wall's end, and what the importer reads back.
    """
    angles = angles or {}
    # The path may rise or fall: the section stays upright and is swept along the sloping line (a sheared extrusion,
    # which IFC allows), so the wall's base follows the path as it does in the viewer (#190). The element's frame is
    # in plan: X along the path's plan direction, Z up. `path_length` is the length in 3D, `length` the plan length.
    plan = math.hypot(tangent["x"], tangent["y"])
    tx, ty = tangent["x"] / plan, tangent["y"] / plan
    length = path_length * plan
    slope = tangent.get("z", 0.0) / plan   # rise per metre in plan
    stretch = path_length / length         # distance along the path per metre in plan

    # ObjectPlacement: origin at path start, X along the plan tangent, Y its left (turned 90 degrees CCW), Z up
    matrix = [
        [tx,   -ty,  0.0, start["x"]],
        [ty,   tx,   0.0, start["y"]],
        [0.0,  0.0,  1.0, start.get("z", 0.0)],
    ]
    ifcopenshell.api.geometry.edit_object_placement(
        ifc, product=entity, matrix=matrix
    )

    # Profile cross-section in the YZ plane (perpendicular to wall length). The solid's Position turns it there:
    #   Axis (its Z, the extrusion) along ObjectPlacement X (the wall's length), Depth = path_length;
    #   RefDirection (profile X) along ObjectPlacement Y (across, to the left of the path); profile Y up.
    # (Before #169 the Position was left unturned, so the section was extruded within its own plane: a flat wall.)
    # OEBF profile x runs to the right of the path (ifc_shapes.section_frame), so the band's centre, at
    # total_width / 2 - origin_x in profile x, is at origin_x - total_width / 2 along ObjectPlacement Y.
    y_offset = origin_x - total_width / 2
    reach = abs(y_offset) + total_width / 2   # the furthest face from the path
    extra = {end: reach * abs(math.tan(math.radians(a))) for end, a in angles.items()}
    x0 = -extra.get("start", 0.0)
    profile = ifc.create_entity(
        "IfcRectangleProfileDef",
        ProfileType="AREA",
        Position=ifc.create_entity(
            "IfcAxis2Placement2D",
            Location=ifc.create_entity(
                "IfcCartesianPoint", Coordinates=[y_offset, height / 2]
            ),
        ),
        XDim=total_width,
        YDim=height,
    )

    solid = ifc.create_entity(
        "IfcExtrudedAreaSolid",
        SweptArea=profile,
        Position=ifc.create_entity(
            "IfcAxis2Placement3D",
            Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[x0, 0.0, x0 * slope]),
            Axis=ifc.create_entity("IfcDirection", DirectionRatios=[1.0, 0.0, 0.0]),
            RefDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 1.0, 0.0]),
        ),
        # in the solid's frame (Z along the wall, Y up): along the plan direction, rising by the slope
        ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, slope / stretch, 1.0 / stretch]),
        Depth=(length + extra.get("start", 0.0) + extra.get("end", 0.0)) * stretch,
    )
    ends = {end: ((length, 0.0) if end == "end" else (0.0, 0.0), (1.0, 0.0) if end == "end" else (-1.0, 0.0), angle)
            for end, angle in angles.items()}
    body = _clip_ends(ifc, solid, ends)

    shape_rep = ifc.create_entity(
        "IfcShapeRepresentation",
        ContextOfItems=context,
        RepresentationIdentifier="Body",
        RepresentationType="Clipping" if angles else "SweptSolid",
        Items=[body],
    )
    entity.Representation = ifc.create_entity(
        "IfcProductDefinitionShape", Representations=[shape_rep]
    )


def _clip_ends(ifc, body, ends):
    """The body cut at each angled end by a vertical half-space (IfcBooleanClippingResult). `ends` maps "start"/"end"
    to (the path's end point and its outward direction, both in plan in the element's frame, and the angle in
    degrees, and optionally a closed plan outline): the cut face's outward normal is the outward direction turned
    anticlockwise by the angle. An end with an outline is cut only inside it, by an IfcPolygonalBoundedHalfSpace: on a
    wall of several pieces the cut stays on the end piece and cannot reach the next leg (#202)."""
    for end, (point, out, angle, *rest) in ends.items():
        bound = rest[0] if rest else None
        a = math.radians(angle)
        normal = [out[0] * math.cos(a) - out[1] * math.sin(a), out[0] * math.sin(a) + out[1] * math.cos(a), 0.0]
        plane = ifc.create_entity("IfcPlane", Position=ifc.create_entity(
            "IfcAxis2Placement3D",
            Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[float(point[0]), float(point[1]), 0.0]),
            Axis=ifc.create_entity("IfcDirection", DirectionRatios=normal),
            RefDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0])))
        # AgreementFlag FALSE: the half-space is on the side the normal points to, beyond the end, and is removed
        if bound:
            half = ifc.create_entity(
                "IfcPolygonalBoundedHalfSpace", BaseSurface=plane, AgreementFlag=False,
                Position=ifc.create_entity("IfcAxis2Placement3D", Location=ifc.create_entity(
                    "IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])),
                PolygonalBoundary=_curve(ifc, bound, closed=True))
        else:
            half = ifc.create_entity("IfcHalfSpaceSolid", BaseSurface=plane, AgreementFlag=False)
        body = ifc.create_entity("IfcBooleanClippingResult", Operator="DIFFERENCE", FirstOperand=body, SecondOperand=half)
    return body


def _band_outline(left, right):
    """The closed outline of a band between a left face and a right face (segment chains running the same way)."""
    back = [{**seg, "start": seg["end"], "end": seg["start"]} for seg in reversed(right)]
    return (left + [{"type": "line", "start": left[-1]["end"], "end": back[0]["start"]}] + back
            + [{"type": "line", "start": back[-1]["end"], "end": left[0]["start"]}])


# ── walls on a path that is not one straight line (#180) ─────────────────────

def _plan_pieces(path_data):
    """The path in plan as [{type: line|arc, start, end, mid?}] (3-tuples): lines and arcs as they are, a spline as
    lines through its points. Pieces of no length are left out."""
    pt = lambda p: (float(p["x"]), float(p["y"]), float(p.get("z", 0.0)))
    out = []
    for seg in path_data.get("segments", []):
        if seg.get("type") == "arc" and seg.get("mid") and _circle_through(pt(seg["start"])[:2], pt(seg["mid"])[:2], pt(seg["end"])[:2]):
            out.append({"type": "arc", "start": pt(seg["start"]), "mid": pt(seg["mid"]), "end": pt(seg["end"])})
            continue
        pts = [pt(p) for p in seg["points"]] if seg.get("points") else [pt(seg["start"]), pt(seg["end"])]
        out += [{"type": "line", "start": a, "end": b} for a, b in zip(pts, pts[1:]) if math.dist(a[:2], b[:2]) > 1e-9]
    return out


def _unit2(v):
    n = math.hypot(v[0], v[1])
    return (v[0] / n, v[1] / n) if n > 1e-12 else (1.0, 0.0)


def _left(t):
    return (-t[1], t[0])


def _arc_ccw(piece):
    a, m, b = piece["start"][:2], piece["mid"][:2], piece["end"][:2]
    return (m[0] - a[0]) * (b[1] - a[1]) - (m[1] - a[1]) * (b[0] - a[0]) > 0


def _tangent(piece, key):
    """The unit plan tangent of a piece at its start, mid or end, in the direction of travel."""
    if piece["type"] == "line":
        return _unit2((piece["end"][0] - piece["start"][0], piece["end"][1] - piece["start"][1]))
    (cx, cy), _ = _circle_through(piece["start"][:2], piece["mid"][:2], piece["end"][:2])
    p = piece[key]
    radial = (p[0] - cx, p[1] - cy)
    t = _left(_unit2(radial))
    return t if _arc_ccw(piece) else (-t[0], -t[1])


def _offset_chain(pieces, d, extend, closed=False):
    """The pieces moved d to the left of travel (negative: to the right), as [{type, start, end, mid?}] in plan.
    Corners are mitred; `extend` ("start"/"end" -> metres) runs a line's end on along its direction first. A closed
    chain (the last piece ends where the first starts) is mitred at that corner too."""
    def joint(p, t_in, t_out):
        n_in, n_out = _left(t_in), _left(t_out)
        m = (n_in[0] + n_out[0], n_in[1] + n_out[1])
        if math.hypot(*m) < 1e-6:
            m = n_in
        m = _unit2(m)
        k = d / max(m[0] * n_in[0] + m[1] * n_in[1], 0.1)   # a mitre no longer than ten times the offset
        return (p[0] + m[0] * k, p[1] + m[1] * k)

    out = []
    for i, piece in enumerate(pieces):
        t0, t1 = _tangent(piece, "start"), _tangent(piece, "end")
        a, b = piece["start"][:2], piece["end"][:2]
        if closed and i == 0:
            start = joint(a, _tangent(pieces[-1], "end"), t0)
        elif i == 0:
            e = extend.get("start", 0.0)
            a = (a[0] - t0[0] * e, a[1] - t0[1] * e)
            start = (a[0] + _left(t0)[0] * d, a[1] + _left(t0)[1] * d)
        else:
            start = joint(a, _tangent(pieces[i - 1], "end"), t0)
        if closed and i == len(pieces) - 1:
            end = joint(b, t1, _tangent(pieces[0], "start"))
        elif i == len(pieces) - 1:
            e = extend.get("end", 0.0)
            b = (b[0] + t1[0] * e, b[1] + t1[1] * e)
            end = (b[0] + _left(t1)[0] * d, b[1] + _left(t1)[1] * d)
        else:
            end = joint(b, t1, _tangent(pieces[i + 1], "start"))
        seg = {"type": piece["type"], "start": start, "end": end}
        if piece["type"] == "arc":
            tm = _left(_tangent(piece, "mid"))
            seg["mid"] = (piece["mid"][0] + tm[0] * d, piece["mid"][1] + tm[1] * d)
        out.append(seg)
    return out


def _curve(ifc, segments, closed=False, dims=2):
    """Segments (2D, or 3D with dims=3) as an IfcPolyline when they are all lines, else an IfcIndexedPolyCurve with
    arc segments."""
    pts = [segments[0]["start"]]
    index = []
    for seg in segments:
        if seg["type"] == "arc":
            pts += [seg["mid"], seg["end"]]
            index.append(("arc", [len(pts) - 2, len(pts) - 1, len(pts)]))
        else:
            pts.append(seg["end"])
            index.append(("line", [len(pts) - 1, len(pts)]))
    if closed:
        pts.pop()
        last = index[-1][1]
        last[-1] = 1
    if all(kind == "line" for kind, _ in index):
        ring = [ifc.create_entity("IfcCartesianPoint", Coordinates=[float(v) for v in p[:dims]]) for p in pts]
        return ifc.create_entity("IfcPolyline", Points=ring + ([ring[0]] if closed else []))
    plist = ifc.create_entity(f"IfcCartesianPointList{dims}D", CoordList=[[float(v) for v in p[:dims]] for p in pts])
    segs = [ifc.create_entity("IfcArcIndex" if kind == "arc" else "IfcLineIndex", idx) for kind, idx in index]
    return ifc.create_entity("IfcIndexedPolyCurve", Points=plist, Segments=segs, SelfIntersect=False)


def _ring_area(segments):
    """The signed plan area of a closed chain of segments (an arc's middle point stands in for its curve)."""
    pts = [p for seg in segments for p in ((seg["start"], seg["mid"]) if seg["type"] == "arc" else (seg["start"],))]
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1])) / 2


def _assign_footprint_body(ifc, entity, context, axis_context, element_id, path_data, pieces, total_width, origin_x,
                           height, angles=None, per_piece=False):
    """A wall on a path of several segments, or a curve: its plan outline (the path's two faces, mitred at each
    corner, an arc's faces as concentric arcs) extruded up by the wall's height, as other tools write walls, plus an
    Axis representation holding the path itself, the wall's reference line. The element is placed at the path's start
    with its X along the first segment. Angled ends are cut by half-spaces as on a straight wall; a curved end is
    cut on its end tangent, its faces run on along that tangent to reach the cut (#190). A closed path (a loop) is
    an outline with a hole: the outer face and the inner one, mitred at every corner, and has no ends to angle. A path
    that is not level is not an outline: see _assign_sloping_body (#198). With `per_piece` each piece is extruded on
    its own, the band between its two mitres (a curved end's run-on piece with its piece), for parts per piece (#202)."""
    angles = dict(angles or {})
    pieces = list(pieces)
    meets = math.dist(pieces[0]["start"][:2], pieces[-1]["end"][:2]) < 1e-9
    closed = (bool(path_data.get("closed")) and len(pieces) >= 2) or (meets and len(pieces) >= 3)
    if closed:
        if not meets:
            pieces.append({"type": "line", "start": pieces[-1]["end"], "end": pieces[0]["start"]})
        if angles:
            print(f"  Warning: {element_id}: the angled ends were left out: its path is a closed loop")
            angles = {}
    zs = [p[key][2] for p in pieces for key in ("start", "end")]
    if max(zs) - min(zs) > 1e-6:
        return _assign_sloping_body(ifc, entity, context, axis_context, pieces, closed, angles, total_width, origin_x, height)
    p0 = pieces[0]["start"]
    tx, ty = _tangent(pieces[0], "start")
    to_local = lambda p: ((p[0] - p0[0]) * tx + (p[1] - p0[1]) * ty, -(p[0] - p0[0]) * ty + (p[1] - p0[1]) * tx, 0.0)
    local = [{**pc, **{k: to_local(pc[k]) for k in ("start", "mid", "end") if k in pc}} for pc in pieces]
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=entity, matrix=[
        [tx, -ty, 0.0, p0[0]], [ty, tx, 0.0, p0[1]], [0.0, 0.0, 1.0, p0[2]]])

    reach = max(abs(origin_x), abs(total_width - origin_x))
    run = {end: reach * abs(math.tan(math.radians(a))) for end, a in angles.items()}
    # a line's end runs on along itself; a curved end gets a straight piece along its end tangent for the faces to follow
    chain, extend, run_on_pieces = list(local), {}, {}
    for end, e in run.items():
        piece = local[0] if end == "start" else local[-1]
        if piece["type"] == "line":
            extend[end] = e
            continue
        t = _tangent(piece, end)
        p = piece[end]
        run_on_pieces[end] = 1
        if end == "start":
            chain.insert(0, {"type": "line", "start": (p[0] - t[0] * e, p[1] - t[1] * e, 0.0), "end": p})
        else:
            chain.append({"type": "line", "start": p, "end": (p[0] + t[0] * e, p[1] + t[1] * e, 0.0)})
    # profile x runs to the right of the path, so the left face is origin_x to the left and the right face the rest
    left = _offset_chain(chain, origin_x, extend, closed)
    right = _offset_chain(chain, origin_x - total_width, extend, closed)
    extrude = lambda prof: ifc.create_entity(
        "IfcExtrudedAreaSolid", SweptArea=prof,
        Position=ifc.create_entity("IfcAxis2Placement3D", Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])),
        ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0]), Depth=height)
    band = lambda at=slice(None): ifc.create_entity(
        "IfcArbitraryClosedProfileDef", ProfileType="AREA", OuterCurve=_curve(ifc, _band_outline(left[at], right[at]), closed=True))

    def cut_at(end, bound=None):
        piece = local[0] if end == "start" else local[-1]
        t = _tangent(piece, end)
        return piece[end][:2], (-t[0], -t[1]) if end == "start" else t, angles[end], bound

    if per_piece and len(local) > 1:
        # [from, to) in the chain for each piece: a curved end's run-on piece goes with the piece it runs on from
        shift = run_on_pieces.get("start", 0)
        ranges = [[i + shift, i + 1 + shift] for i in range(len(local))]
        ranges[0][0], ranges[-1][1] = 0, len(chain)
        bodies = []
        for i, (a, b) in enumerate(ranges):
            ends = {end: cut_at(end) for end in angles if (i == 0 if end == "start" else i == len(local) - 1)}
            bodies.append(_clip_ends(ifc, extrude(band(slice(a, b))), ends))
    else:
        if closed:
            # the larger ring is the outline, the other the hole
            rings = sorted((left, right), key=lambda r: -abs(_ring_area(r)))
            profile = ifc.create_entity("IfcArbitraryProfileDefWithVoids", ProfileType="AREA",
                                        OuterCurve=_curve(ifc, rings[0], closed=True),
                                        InnerCurves=[_curve(ifc, rings[1], closed=True)])
        else:
            profile = band()
        # on a wall of several pieces an angled end's cut is bounded to the end piece (its run-on piece too, for a
        # curved end): the band a little wider than the wall between the free end and the mitre at the piece's other
        # end (#202)
        bounds = {}
        if len(local) > 1:
            margin = 0.05
            wide = {**extend, **{end: extend.get(end, 0.0) + margin for end in angles}}
            big_left = _offset_chain(chain, reach + margin, wide, closed)
            big_right = _offset_chain(chain, -(reach + margin), wide, closed)
            for end in angles:
                n = 1 + run_on_pieces.get(end, 0)
                at = slice(0, n) if end == "start" else slice(len(chain) - n, len(chain))
                bounds[end] = _band_outline(big_left[at], big_right[at])
        bodies = [_clip_ends(ifc, extrude(profile), {end: cut_at(end, bounds.get(end)) for end in angles})]
    axis_curve = _curve(ifc, [{**pc, **{k: pc[k][:2] for k in ("start", "mid", "end") if k in pc}} for pc in local], closed=closed)
    reps = [
        ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                          RepresentationType="Clipping" if angles else "SweptSolid", Items=bodies),
        ifc.create_entity("IfcShapeRepresentation", ContextOfItems=axis_context, RepresentationIdentifier="Axis",
                          RepresentationType="Curve2D", Items=[axis_curve]),
    ]
    entity.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=reps)


SLOPING_ARC_STEPS = 72   # chords in a full circle for a curve that also rises or falls (5 degrees each)


def _arc_sweep(piece):
    (cx, cy), _ = _circle_through(piece["start"][:2], piece["mid"][:2], piece["end"][:2])
    a0 = math.atan2(piece["start"][1] - cy, piece["start"][0] - cx)
    a1 = math.atan2(piece["end"][1] - cy, piece["end"][0] - cx)
    return (a1 - a0) % (2 * math.pi) if _arc_ccw(piece) else (a0 - a1) % (2 * math.pi)


def _chords(piece):
    """A plan piece (3-tuples) as straight pieces: a line as it is, an arc as chords, its height following the angle."""
    if piece["type"] == "line":
        return [piece]
    n = max(2, int(math.ceil(_arc_sweep(piece) / (2 * math.pi) * SLOPING_ARC_STEPS - 1e-6)))
    pts = arc_points(piece["start"][:2], piece["mid"][:2], piece["end"][:2], steps=n)
    z0, z1 = piece["start"][2], piece["end"][2]
    pts3 = [(x, y, z0 + (z1 - z0) * i / n) for i, (x, y) in enumerate(pts)]
    pts3[0], pts3[-1] = tuple(piece["start"]), tuple(piece["end"])
    return [{"type": "line", "start": a, "end": b} for a, b in zip(pts3, pts3[1:])]


def _run_on(t, n, reach):
    """How far a section reaching `reach` either side of a line running along t must run on past a vertical plane
    through the line's end (outward normal n) for its whole end to be past the plane: the furthest corner is reach
    across, so reach * |left(t) . n| / (t . n); no more than ten times reach."""
    lt = _left(t)
    return reach * abs(lt[0] * n[0] + lt[1] * n[1]) / max(t[0] * n[0] + t[1] * n[1], 0.1)


def _assign_sloping_body(ifc, entity, context, axis_context, pieces, closed, angles, total_width, origin_x, height):
    """A wall on several legs or a curve whose path rises or falls (#198). One IfcWall with a multi-item Body: one
    IfcExtrudedAreaSolid per straight piece (an arc as chords of 5 degrees), each swept along its own slope with its
    section kept upright, as a sloping straight wall is (_assign_body_geometry). Each piece runs on past each joint far
    enough to pass its mitre plane and is cut there by a vertical half-space (IfcBooleanClippingResult) whose normal
    bisects the two directions, so neighbours meet on one face with neither a gap nor an overlap. The ends take the
    angled cuts of a straight wall. The Axis representation is the path itself in three dimensions.

    One IfcWall rather than an IfcBuildingElementPart per piece: the element stays one object (one GUID, one layer
    set, one set of quantities and properties, one OEBF record), as a level L-shaped wall is; parts would need an
    IfcRelAggregates and a layer set and properties each, for no gain in the geometry."""
    p0 = pieces[0]["start"]
    tx, ty = _tangent(pieces[0], "start")
    to_local = lambda p: ((p[0] - p0[0]) * tx + (p[1] - p0[1]) * ty, -(p[0] - p0[0]) * ty + (p[1] - p0[1]) * tx, p[2] - p0[2])
    local = [{**pc, **{k: to_local(pc[k]) for k in ("start", "mid", "end") if k in pc}} for pc in pieces]
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=entity, matrix=[
        [tx, -ty, 0.0, p0[0]], [ty, tx, 0.0, p0[1]], [0.0, 0.0, 1.0, p0[2]]])

    reach = max(abs(origin_x), abs(total_width - origin_x))
    y_offset = origin_x - total_width / 2
    runs = [c for pc in local for c in _chords(pc)]
    n = len(runs)
    dirs = [_unit2((r["end"][0] - r["start"][0], r["end"][1] - r["start"][1])) for r in runs]
    # an end cap's outward direction is the true tangent of the path's first or last piece (an arc's, not its chord's)
    cap_dir = {"start": tuple(-v for v in _tangent(local[0], "start")), "end": _tangent(local[-1], "end")}

    def cut_normal(end):
        a, o = math.radians(angles[end]), cap_dir[end]
        return (o[0] * math.cos(a) - o[1] * math.sin(a), o[0] * math.sin(a) + o[1] * math.cos(a))

    def mitre_normal(j):
        """The outward normal, for piece j, of the mitre plane at the end of piece j."""
        a, b = dirs[j], dirs[(j + 1) % n]
        m = (a[0] + b[0], a[1] + b[1])
        return _unit2(m) if math.hypot(*m) > 1e-6 else a

    items = []
    for i, run in enumerate(runs):
        t = dirs[i]
        back = (-t[0], -t[1])
        cuts, run_on = {}, {"start": 0.0, "end": 0.0}
        for end, free in (("start", i == 0 and not closed), ("end", i == n - 1 and not closed)):
            if free:
                if end not in angles:
                    continue
                nrm = cut_normal(end)
            elif end == "end":
                nrm = mitre_normal(i)
            else:
                nrm = tuple(-v for v in mitre_normal((i - 1) % n))
            cuts[end] = (run[end][:2], nrm, 0.0)
            run_on[end] = _run_on(t if end == "end" else back, nrm, reach)
        dx, dy, dz = (run["end"][k] - run["start"][k] for k in range(3))
        length = math.hypot(dx, dy)
        slope = dz / length
        stretch = math.sqrt(1 + slope * slope)
        x0 = -run_on["start"]
        profile = ifc.create_entity(
            "IfcRectangleProfileDef", ProfileType="AREA",
            Position=ifc.create_entity("IfcAxis2Placement2D", Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[y_offset, height / 2])),
            XDim=total_width, YDim=height)
        # the piece's own frame: Z along its plan direction, X to its left, Y up; the base starts `run_on` before it
        solid = ifc.create_entity(
            "IfcExtrudedAreaSolid", SweptArea=profile,
            Position=ifc.create_entity(
                "IfcAxis2Placement3D",
                Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[
                    float(run["start"][0] + t[0] * x0), float(run["start"][1] + t[1] * x0), float(run["start"][2] + slope * x0)]),
                Axis=ifc.create_entity("IfcDirection", DirectionRatios=[t[0], t[1], 0.0]),
                RefDirection=ifc.create_entity("IfcDirection", DirectionRatios=[-t[1], t[0], 0.0])),
            ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, slope / stretch, 1.0 / stretch]),
            Depth=(length + run_on["start"] + run_on["end"]) * stretch)
        items.append(_clip_ends(ifc, solid, cuts))

    reps = [
        ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                          RepresentationType="Clipping", Items=items),
        ifc.create_entity("IfcShapeRepresentation", ContextOfItems=axis_context, RepresentationIdentifier="Axis",
                          RepresentationType="Curve3D", Items=[_curve(ifc, local, closed=closed, dims=3)]),
    ]
    entity.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=reps)


def _split_into_parts(ifc, entity, context):
    """A wall whose Body has several items as an IfcWall with one IfcBuildingElementPart per item (#202): each part
    placed in the wall's own frame and holding one item, aggregated by the wall, which keeps its Axis. A part runs its
    own way, so it takes the wall's layer set itself rather than the wall's layer set usage. A wall of one item is
    left as it is."""
    reps = entity.Representation.Representations if entity.Representation else []
    body = next((r for r in reps if r.RepresentationIdentifier == "Body"), None)
    if body is None or len(body.Items) < 2:
        return
    parts = []
    for i, item in enumerate(body.Items):
        part = ifc.create_entity("IfcBuildingElementPart", GlobalId=ifcopenshell.guid.new(),
                                 Name=f"{entity.Name or 'Wall'} piece {i + 1}", PredefinedType="NOTDEFINED")
        part.ObjectPlacement = ifc.create_entity(
            "IfcLocalPlacement", PlacementRelTo=entity.ObjectPlacement,
            RelativePlacement=ifc.create_entity("IfcAxis2Placement3D", Location=ifc.create_entity(
                "IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])))
        kind = "SweptSolid" if item.is_a("IfcSweptAreaSolid") else body.RepresentationType
        part.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
            "IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
            RepresentationType=kind, Items=[item])])
        parts.append(part)
    others = [r for r in reps if r is not body]
    entity.Representation.Representations = others
    ifc.remove(body)
    if not others:
        shape = entity.Representation
        entity.Representation = None
        ifc.remove(shape)
    ifcopenshell.api.aggregate.assign_object(ifc, relating_object=entity, products=parts)
    material = ifcopenshell.util.element.get_material(entity, should_skip_usage=True)
    if material is not None:
        ifc.create_entity("IfcRelAssociatesMaterial", GlobalId=ifcopenshell.guid.new(), RelatedObjects=parts,
                          RelatingMaterial=material)


# IfcMaterialLayer.Category for each OEBF layer function. IFC4 recommends LoadBearing, Insulation and Finish;
# Membrane and Service are OEBF's own labels, so a membrane layer (DPC, VCL, breather membrane) can be found (#127).
LAYER_CATEGORY = {"structure": "LoadBearing", "insulation": "Insulation", "finish": "Finish",
                  "membrane": "Membrane", "service": "Service"}


def _band_layers(assembly):
    """The layers that stack across the profile. Region layers (drawn shapes such as a DPC in one leaf) have no
    thickness and are not layers of the IFC layer set."""
    return [layer for layer in assembly if layer.get("type") != "region" and "thickness" in layer]


def _coursed(layer):
    """A region layer that repeats in courses (#182): a brick or block leaf drawn as units."""
    return (layer.get("type") == "region" and len(layer.get("vertices") or []) >= 3
            and bool(layer.get("repeat_x_m") or layer.get("repeat_y_m")))


def _wall_layers(profile_data):
    """(layers, origin_x): the layers a wall is written with, each with a thickness, from its left face, and the
    distance from that face to the path. The band layers, with the profile's origin x (else half their width). A
    profile with no band but coursed regions (#253) is a wall of its courses (#257): each coursed region becomes a
    layer as thick as its width (regions overlapping across the wall share one layer, with the material of the one
    furthest left, the widest of those level with it; a gap between
    them is a layer of no material, as an air cavity is), and the left face is that of the leftmost region. Its other
    regions are left out, as in a wall with bands. ([], None) for a section (regions only, none coursed)."""
    assembly = profile_data["assembly"]
    origin = profile_data.get("origin") or {}
    bands = _band_layers(assembly)
    if bands:
        return bands, origin.get("x", sum(l["thickness"] for l in bands) / 2)
    spans = sorted(((min(v["x"] for v in l["vertices"]), max(v["x"] for v in l["vertices"]), l)
                    for l in assembly if _coursed(l)), key=lambda t: (t[0], -t[1]))
    spans = [(lo, hi, l) for lo, hi, l in spans if hi - lo > 1e-9]
    if not spans:
        return [], None
    out, right = [], spans[0][0]
    for lo, hi, l in spans:
        if out and lo < right - 1e-9:   # overlaps the layer before: widen it
            if hi > right:
                out[-1]["thickness"] += hi - right
                right = hi
            continue
        if lo > right + 1e-9:
            out.append({"name": "Gap", "material_id": "mat-unset", "thickness": lo - right})
        out.append({"name": l.get("name"), "material_id": l.get("material_id"), "function": l.get("function"),
                    "thickness": hi - lo})
        right = hi
    left = spans[0][0]
    width = profile_data.get("width")
    x = origin.get("x", width / 2 if isinstance(width, (int, float)) and width > 0 else (left + right) / 2)
    return out, x - left


def _is_membrane(function, material):
    return function == "membrane" or (material or {}).get("category") == "membrane"


def _profile_polygons(profile_data):
    """[(layer, [(x, y)])] of a profile in OEBF profile space measured from the path: each region's vertices, and
    each band as a rectangle as high as the wall (see _wall_height), both shifted by the profile's origin."""
    assembly = profile_data["assembly"]
    height = _wall_height(profile_data)
    total = sum(l.get("thickness", 0.0) for l in assembly if l.get("type") != "region")
    origin_x = profile_data.get("origin", {}).get("x", total / 2)
    out, cursor = [], 0.0
    for layer in assembly:
        if layer.get("type") == "region":
            if len(layer.get("vertices") or []) >= 3:
                out.append((layer, [(v["x"] - origin_x, v["y"]) for v in layer["vertices"]]))
        elif layer.get("thickness"):
            x0, x1 = cursor - origin_x, cursor + layer["thickness"] - origin_x
            cursor += layer["thickness"]
            out.append((layer, [(x0, 0.0), (x1, 0.0), (x1, height), (x0, height)]))
    return out


def _path_runs(path_data):
    """The straight runs [(start, end)] (numpy 3-vectors) a section is swept along: each line, an arc as chords, a
    spline through its points. Runs of no length are left out."""
    pt = lambda p: np.array([p["x"], p["y"], p.get("z", 0.0)], dtype=float)
    runs = []
    for seg in path_data.get("segments", []):
        if seg.get("type") == "arc" and seg.get("mid"):
            a, m, b = pt(seg["start"]), pt(seg["mid"]), pt(seg["end"])
            flat = arc_points(tuple(a[:2]), tuple(m[:2]), tuple(b[:2]))
            n = len(flat) - 1
            pts = [np.array([x, y, a[2] + (b[2] - a[2]) * i / max(n, 1)]) for i, (x, y) in enumerate(flat)]
        elif seg.get("points"):
            pts = [pt(p) for p in seg["points"]]
        else:
            pts = [pt(seg["start"]), pt(seg["end"])]
        runs += [(p, q) for p, q in zip(pts, pts[1:]) if np.linalg.norm(q - p) > 1e-9]
    return runs


def _assign_region_body(ifc, entity, context, path_data, profile_data):
    """A profile with regions (a beam or column section) as one extruded solid per region and band for each straight
    run of the path (an arc as chords): every segment is swept, not only the first. Each run's solids are placed so
    profile x and y fall where the viewer puts them (ifc_shapes.section_frame), so a vertical path (a column) works
    as well as a level one. The element is placed at the path's start, unturned. Returns [(layer, profile
    definition)], one per region, for the material profile set."""
    runs = _path_runs(path_data) or [(np.zeros(3), np.array([1.0, 0.0, 0.0]))]
    origin = runs[0][0]
    place = np.eye(4)
    place[:3, 3] = origin
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=entity, matrix=place)
    made = []
    for layer, pts in _profile_polygons(profile_data):
        ring = [ifc.create_entity("IfcCartesianPoint", Coordinates=[float(x), float(y)]) for x, y in pts]
        curve = ifc.create_entity("IfcPolyline", Points=ring + [ring[0]])
        made.append((layer, ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA", ProfileName=layer.get("name"), OuterCurve=curve)))
    point = lambda v: ifc.create_entity("IfcCartesianPoint", Coordinates=[float(c) for c in v])
    direction = lambda v: ifc.create_entity("IfcDirection", DirectionRatios=[float(c) for c in v])
    items = []
    for a, b in runs:
        length = float(np.linalg.norm(b - a))
        t = (b - a) / length
        across, up = section_frame(t)
        normal = np.cross(across, up)
        sense = 1.0 if float(normal @ t) > 0 else -1.0
        position = ifc.create_entity("IfcAxis2Placement3D", Location=point(a - origin), Axis=direction(normal), RefDirection=direction(across))
        for _, profile in made:
            items.append(ifc.create_entity("IfcExtrudedAreaSolid", SweptArea=profile, Position=position,
                                           ExtrudedDirection=direction([0.0, 0.0, sense]), Depth=length))
    rep = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                            RepresentationType="SweptSolid", Items=items)
    entity.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[rep])
    return made


def _assign_profile_set(ifc, entity, name, made, mat_by_id, mapping):
    """The materials of a profile with regions as an IfcMaterialProfileSet: one IfcMaterialProfile per region, naming
    the region's material and the profile definition its solids are swept from, so an importer can give each region
    its own material back. Used through an IfcMaterialProfileSetUsage."""
    materials, entries = {}, []
    for layer, profile in made:
        mid = layer.get("material_id")
        if not mid:
            continue
        if mid not in materials:
            materials[mid] = ifc_classifications.note_material(mid, ifc.create_entity(
                "IfcMaterial", Name=ifc_mapping.material_name(mapping, mid, mat_by_id.get(mid))))
        entries.append(ifc.create_entity("IfcMaterialProfile", Name=layer.get("name"), Material=materials[mid], Profile=profile))
    if not entries:
        return
    profile_set = ifc.create_entity("IfcMaterialProfileSet", Name=name, MaterialProfiles=entries)
    usage = ifc.create_entity("IfcMaterialProfileSetUsage", ForProfileSet=profile_set)
    ifc.create_entity("IfcRelAssociatesMaterial", GlobalId=ifcopenshell.guid.new(), RelatedObjects=[entity], RelatingMaterial=usage)


def _assign_material_layers(ifc, entity, assembly, mat_by_id, mapping, origin_x=None, layer_set_name=None):
    """Create an IfcMaterialLayerSet from the profile assembly (or the layers of _wall_layers) and assign it.

    OEBF's layers run from the left of the path to its right, the first layer's left face origin_x from the path.
    IFC's wall Y axis points to the left of its run, so the usage puts the layer set's base (MlsBase) origin_x along
    +Y and stacks the layers from there towards -Y (DirectionSense NEGATIVE): the layers keep their order and side
    (#180). Before, the usage said POSITIVE with no offset, which put the whole build-up on the left, turned round."""
    ifc_layers = []
    for layer in _band_layers(assembly):
        mat_info = mat_by_id.get(layer["material_id"], {})
        ifc_mat = ifc_classifications.note_material(layer["material_id"], ifc.create_entity(
            "IfcMaterial", Name=ifc_mapping.material_name(mapping, layer["material_id"], mat_info)))
        ifc_layer = ifc.create_entity(
            "IfcMaterialLayer",
            Material=ifc_mat,
            LayerThickness=layer["thickness"],
            Name=layer["name"],
        )
        category = "Membrane" if _is_membrane(layer.get("function"), mat_info) else LAYER_CATEGORY.get(layer.get("function"))
        if category:
            ifc_layer.Category = category
        ifc_layers.append(ifc_layer)

    # named after the profile: Archicad matches an imported layer set to its composites by this name
    layer_set = ifc.create_entity("IfcMaterialLayerSet", MaterialLayers=ifc_layers, LayerSetName=layer_set_name)
    layer_set_usage = ifc.create_entity(
        "IfcMaterialLayerSetUsage",
        ForLayerSet=layer_set,
        LayerSetDirection="AXIS2",
        DirectionSense="NEGATIVE",
        OffsetFromReferenceLine=float(origin_x if origin_x is not None else sum(l["thickness"] for l in _band_layers(assembly)) / 2),
    )
    ifc.create_entity(
        "IfcRelAssociatesMaterial",
        GlobalId=ifcopenshell.guid.new(),
        RelatedObjects=[entity],
        RelatingMaterial=layer_set_usage,
    )


def _export_slab(ifc, oebf_dir, slab_id, storey, body_context, mat_by_id, mapping, used=None):
    """Export one OEBF Slab as IfcSlab with IfcArbitraryClosedProfileDef geometry.

    A membrane slab (function "membrane", or a material of category "membrane": a DPM laid as its own sheet) is
    exported as an IfcCovering of type MEMBRANE instead (#127). A slab with edge slopes (#338) is a solid per roof face,
    each extruded straight down by the thickness."""
    try:
        slab = json.loads((oebf_dir / "slabs" / f"{slab_id}.json").read_text())
        path_data = json.loads(
            (oebf_dir / "paths" / f"{slab['boundary_path_id']}.json").read_text()
        )
    except (FileNotFoundError, KeyError) as exc:
        print(f"  Warning: skipping slab {slab_id}: {exc}")
        return None

    if _is_membrane(slab.get("function"), mat_by_id.get(slab.get("material_id", ""))):
        entity = ifcopenshell.api.root.create_entity(
            ifc, ifc_class="IfcCovering", predefined_type="MEMBRANE", name=slab["description"]
        )
    else:
        entity = ifcopenshell.api.root.create_entity(
            ifc, ifc_class=ifc_mapping.ifc_class(mapping, slab["ifc_type"]), name=slab["description"]
        )
    entity.GlobalId = ifc_openings.product_guid(slab, set() if used is None else used)
    _set_pset(ifc, entity, "OEBF_Element", {"OebfId": slab_id})

    pts_2d = [
        (seg["start"]["x"], seg["start"]["y"])
        for seg in path_data["segments"]
        if seg["type"] == "line"
    ]

    elevation = slab.get("elevation_m", 0.0)
    thickness = slab["thickness_m"]

    matrix = [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, elevation],
    ]
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=entity, matrix=matrix)

    faces = None
    if roof_slopes.has_edge_slopes(slab):
        roof = roof_slopes.roof_faces(slab, path_data)
        faces = roof.get("faces")
        if faces is None:
            print(f"  Warning: slab {slab_id}: edge slopes give no roof ({roof['error']}); exported flat")
    if faces and entity.is_a("IfcSlab"):
        entity.PredefinedType = "ROOF"   # (#371)

    # a slab laid up from a face-aligned slab profile (#221): a solid per band and per region piece
    slab_prof = _read_json(oebf_dir / "profiles" / f"{slab['profile_id']}.json") if slab.get("profile_id") else None
    if slab_profile.uses_stacked_profile(slab, slab_prof) and slab_profile.assign_stacked_slab_body(
            ifc, entity, body_context, slab, path_data, slab_prof, mat_by_id,
            lambda mid: ifc_mapping.material_name(mapping, mid, mat_by_id.get(mid)),
            lambda layer: "Membrane" if _is_membrane(layer.get("function"), mat_by_id.get(layer.get("material_id")))
            else LAYER_CATEGORY.get(layer.get("function")), faces):
        _assign_property_set(ifc, entity, slab.get("properties", {}), mapping)
        ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[entity])
        return entity

    if faces:
        solids = slab_profile.sloped_solids(ifc, faces, 0.0, thickness)
    else:
        ifc_pts = [ifc.create_entity("IfcCartesianPoint", Coordinates=(float(p[0]), float(p[1]))) for p in pts_2d]
        ifc_pts.append(ifc_pts[0])  # close the polyline
        polyline = ifc.create_entity("IfcPolyline", Points=ifc_pts)
        profile = ifc.create_entity(
            "IfcArbitraryClosedProfileDef",
            ProfileType="AREA",
            OuterCurve=polyline,
        )

        solids = [ifc.create_entity(
            "IfcExtrudedAreaSolid",
            SweptArea=profile,
            Position=ifc.create_entity(
                "IfcAxis2Placement3D",
                Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0]),
            ),
            ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, -1.0]),
            Depth=thickness,
        )]

    shape_rep = ifc.create_entity(
        "IfcShapeRepresentation",
        ContextOfItems=body_context,
        RepresentationIdentifier="Body",
        RepresentationType="SweptSolid",
        Items=solids,
    )
    entity.Representation = ifc.create_entity(
        "IfcProductDefinitionShape", Representations=[shape_rep]
    )

    mat_info = mat_by_id.get(slab.get("material_id", ""), {})
    if mat_info:
        ifc_mat = ifc_classifications.note_material(slab["material_id"], ifc.create_entity(
            "IfcMaterial", Name=ifc_mapping.material_name(mapping, slab["material_id"], mat_info)))
        ifc.create_entity(
            "IfcRelAssociatesMaterial",
            GlobalId=ifcopenshell.guid.new(),
            RelatedObjects=[entity],
            RelatingMaterial=ifc_mat,
        )

    _assign_property_set(ifc, entity, slab.get("properties", {}), mapping)
    ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[entity])
    return entity


# ── spaces (#302) ────────────────────────────────────────────────────────────

def _is_element_class(schema, ifc_class) -> bool:
    decl = ifc_attributes._declaration(schema, ifc_class)
    decl = decl.as_entity() if decl is not None else None
    return decl is not None and not decl.is_abstract() and ifc_attributes._is_subtype(decl, "IfcElement")


def _export_assemblies(ifc, oebf_dir, model_data, storeys, default, exported, used, mapping) -> dict:
    """One product per assembly group model.json lists (#324): an IfcElement of the group's ifc_type (else
    IfcElementAssembly) with no body, contained in its storey or container node, and one IfcRelAggregates to the
    products of its children. A part leaves the storey containment (an element is aggregated or contained, not both); an OEBF
    re-import finds its storey up the aggregation. Nested groups are aggregated by their parent. A group or system
    (#325) is left to _export_groups. Returns group id -> product."""
    groups = {}
    containers = {nid for nid, _ in _container_nodes(model_data)}
    for group_id in model_data.get("groups", []) or []:
        doc = _read_json(oebf_dir / "groups" / f"{group_id}.json")
        if (isinstance(doc, dict) and doc.get("ifc_type") != "IfcBuildingStorey" and not is_group_class(doc.get("ifc_type"))
                and not _is_container_group(group_id, doc, containers) and group_id not in groups):
            groups[group_id] = doc
    if not groups:
        return {}
    placement = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]]
    products = {}
    for group_id, doc in groups.items():
        ifc_class = doc.get("ifc_type") if _is_element_class(ifc.schema, str(doc.get("ifc_type"))) else "IfcElementAssembly"
        entity = ifcopenshell.api.root.create_entity(ifc, ifc_class=ifc_class,
                                                     name=doc.get("name") or doc.get("description") or group_id)
        entity.GlobalId = ifc_openings.product_guid(doc, used)
        predefined = doc.get("ifc_predefined_type")
        for attribute in ("PredefinedType", "ShapeType"):
            allowed = ifc_attributes.enum_values(ifc.schema, ifc_class, attribute)
            if allowed is None:
                continue
            if isinstance(predefined, str) and predefined in allowed:
                setattr(entity, attribute, predefined)
            elif attribute == "PredefinedType" and "NOTDEFINED" in allowed and ifc.schema == "IFC2X3":
                setattr(entity, attribute, "NOTDEFINED")
        _set_pset(ifc, entity, "OEBF_Element", {"OebfId": group_id})
        _assign_property_set(ifc, entity, doc.get("properties") or {}, mapping)
        ifcopenshell.api.geometry.edit_object_placement(ifc, product=entity, matrix=placement)
        products[group_id] = entity

    def child_entity(child_id):
        entity = products.get(child_id) or exported.get(child_id)
        return None if entity is None or entity.is_a("IfcFeatureElementSubtraction") else entity

    plan = {}   # group id -> (parts, storey) worked out before any aggregation moves a part
    for group_id, doc in groups.items():
        entity = products[group_id]
        parts = []
        for child_id in doc.get("children") or []:
            part = child_entity(child_id)
            if part is not None and part is not entity and part not in parts and not _is_ancestor(part, entity):
                parts.append(part)
        storey = storeys.get(doc.get("parent_group_id"))
        if storey is None:
            storey = next((c for c in (ifcopenshell.util.element.get_container(p) for p in parts) if c is not None), None) or default
        plan[group_id] = (parts, storey)
    nested = {p.id() for parts, _ in plan.values() for p in parts}
    for group_id, (parts, storey) in plan.items():
        entity = products[group_id]
        if parts:
            rel = ifcopenshell.api.aggregate.assign_object(ifc, relating_object=entity, products=parts)
            if rel is not None:
                rel.RelatedObjects = parts   # assign_object keeps no order: write the order of `children`
        if entity.id() not in nested:
            ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[entity])
    return products


def _is_container_group(group_id, doc, containers) -> bool:
    """A container group (#326): the group of a site, building or facility node, which is that spatial element in the
    IFC, not a product or a group."""
    ifc_class = doc.get("ifc_type")
    return group_id in containers or ifc_class in ("IfcSite", "IfcBuilding") \
        or ifc_attributes.facility_kind(ifc_class) is not None


# ── groups and systems (#325) ────────────────────────────────────────────────

# The IFC classes of the group family (IfcGroup and its subclasses that collect objects by IfcRelAssignsToGroup)
GROUP_CLASSES = ("IfcGroup", "IfcSystem", "IfcDistributionSystem", "IfcDistributionCircuit", "IfcBuildingSystem",
                 "IfcBuiltSystem", "IfcZone", "IfcElectricalCircuit")
# The group classes the exporters write (IFC4), and the IFC4 class of a group of another schema; any other class
# is written as IfcGroup
_IFC4_GROUPS = ("IfcGroup", "IfcSystem", "IfcDistributionSystem", "IfcDistributionCircuit", "IfcBuildingSystem", "IfcZone")
_IFC4_GROUP_CLASS = {"IfcBuiltSystem": "IfcBuildingSystem", "IfcElectricalCircuit": "IfcDistributionCircuit"}


def is_group_class(ifc_class) -> bool:
    """True for an IfcGroup class of any schema the importers read (IFC2X3, IFC4, IFC4X3)."""
    if not isinstance(ifc_class, str):
        return False
    if ifc_class in GROUP_CLASSES:
        return True
    for schema in ("IFC4", "IFC4X3", "IFC2X3"):
        decl = ifc_attributes._declaration(schema, ifc_class)
        decl = decl.as_entity() if decl is not None else None
        if decl is not None and ifc_attributes._is_subtype(decl, "IfcGroup"):
            return True
    return False


def _group_export_class(ifc_class: str) -> str:
    ifc_class = _IFC4_GROUP_CLASS.get(ifc_class, ifc_class)
    return ifc_class if ifc_class in _IFC4_GROUPS else "IfcGroup"


def _export_groups(ifc, oebf_dir, model_data, members, used, mapping) -> None:
    """One IFC group entity per group or system model.json lists (#325): its class (IFC4), GlobalId, Name, the
    attributes its reserved properties hold, PredefinedType when the class's enumeration has it, property sets,
    OEBF_Element.OebfId, and no placement, representation or containment. Then one IfcRelAssignsToGroup per group to
    the IFC objects of its children, in order; `members` maps OEBF ids to exported products. Every group entity is
    made before any relation, so a group can hold a group listed after it."""
    docs = {}
    for group_id in model_data.get("groups", []) or []:
        doc = _read_json(oebf_dir / "groups" / f"{group_id}.json")
        if isinstance(doc, dict) and is_group_class(doc.get("ifc_type")) and group_id not in docs:
            docs[group_id] = doc
    if not docs:
        return
    entities = {}
    for group_id, doc in docs.items():
        ifc_class = _group_export_class(doc["ifc_type"])
        entity = ifc.create_entity(ifc_class, GlobalId=ifc_openings.product_guid(doc, used))
        if doc.get("name"):
            entity.Name = str(doc["name"])
        predefined = doc.get("ifc_predefined_type")
        allowed = ifc_attributes.enum_values(ifc.schema, ifc_class, "PredefinedType")
        if allowed is not None and isinstance(predefined, str) and predefined in allowed:
            entity.PredefinedType = predefined
        _set_pset(ifc, entity, "OEBF_Element", {"OebfId": group_id})
        _assign_property_set(ifc, entity, doc.get("properties") or {}, mapping)
        entities[group_id] = entity
    for group_id, doc in docs.items():
        group = entities[group_id]
        related = []
        for child_id in doc.get("children") or []:
            child = entities.get(child_id) or members.get(child_id)
            if child is not None and child is not group and child not in related:
                related.append(child)
        if related:
            ifc.create_entity("IfcRelAssignsToGroup", GlobalId=ifcopenshell.guid.new(), RelatedObjects=related,
                              RelatingGroup=group)


def _is_ancestor(candidate, entity) -> bool:
    """True when `candidate` already aggregates `entity` (up the aggregation), so aggregating it below would loop."""
    node, seen = entity, set()
    while node is not None and node.id() not in seen:
        if node is candidate:
            return True
        seen.add(node.id())
        node = ifcopenshell.util.element.get_aggregate(node)
    return False


def _export_spaces(ifc, oebf_dir, model_data, storeys, default, body_context, mapping, used):
    """One IfcSpace per space model.json lists, aggregated by its storey, else `default` (IfcRelAggregates). The
    boundary is derived from the walls of the storey (spaces.py), never read from the bundle: the body is the net
    boundary extruded from the storey's elevation to the next storey (else 2.7 m), with Qto_SpaceBaseQuantities. Name
    is the space name and LongName its properties.number; the other properties go into property sets as an element's
    do. A space the walls do not enclose, or whose seed is in a wall (or whose boundary is otherwise not derived), is
    written with no body or quantities, and a warning; its placement is then at the seed and
    OEBF_Element.SeedAtPlacement is true, so that an import keeps it (#358). A seed that is not two numbers is placed
    at the origin with no marker."""
    if not model_data.get("spaces"):
        return []
    bw = oebf_spaces.BundleWalls(oebf_dir, model_data)
    out = []
    for space_id in model_data.get("spaces", []):
        space = _read_json(oebf_dir / "spaces" / f"{space_id}.json")
        if not isinstance(space, dict) or not isinstance(space.get("seed"), dict):
            print(f"  Warning: skipping space {space_id}: its file is missing or has no seed")
            continue
        storey_id = space.get("storey_id")
        try:
            result = bw.plan(storey_id).derive(space["seed"])
        except (KeyError, TypeError, ValueError, AttributeError, ZeroDivisionError) as exc:
            result = {"status": f"not derived ({exc})"}
        props = dict(space.get("properties") or {})
        number = props.pop("number", None)
        entity = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcSpace", name=space.get("name") or space_id)
        entity.GlobalId = ifc_openings.product_guid(space, used)
        if number is not None:
            entity.LongName = str(number)
        if space.get("description"):
            entity.Description = space["description"]
        entity.CompositionType = "ELEMENT"
        x = y = 0.0
        marks = {"OebfId": space_id}
        seed = [space["seed"].get(k) for k in ("x", "y")]
        if result.get("status") != "ok" and all(
                isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in seed):
            x, y = float(seed[0]), float(seed[1])
            marks["SeedAtPlacement"] = True
        _set_pset(ifc, entity, "OEBF_Element", marks)
        target = storeys.get(storey_id)
        if target is None:
            where = "lowest storey" if default.is_a("IfcBuildingStorey") \
                else "first site" if default.is_a("IfcSite") else "first building"
            print(f"  Warning: space {space_id}: storey {storey_id!r} is not exported; the space is placed in the {where}")
            target = default
        ifcopenshell.api.aggregate.assign_object(ifc, relating_object=target, products=[entity])
        elevation = bw.levels.get(storey_id) or 0.0
        ifcopenshell.api.geometry.edit_object_placement(
            ifc, product=entity, matrix=[[1.0, 0.0, 0.0, x], [0.0, 1.0, 0.0, y], [0.0, 0.0, 1.0, float(elevation)]])
        if result.get("status") == "ok":
            height = oebf_spaces.storey_height(bw.levels, storey_id)
            pts = [ifc.create_entity("IfcCartesianPoint", Coordinates=(float(p["x"]), float(p["y"]))) for p in result["boundary"]]
            area = ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA",
                                     OuterCurve=ifc.create_entity("IfcPolyline", Points=pts + pts[:1]))
            solid = ifc.create_entity(
                "IfcExtrudedAreaSolid", SweptArea=area,
                Position=ifc.create_entity("IfcAxis2Placement3D",
                                           Location=ifc.create_entity("IfcCartesianPoint", Coordinates=(0.0, 0.0, 0.0))),
                ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=(0.0, 0.0, 1.0)), Depth=float(height))
            entity.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[ifc.create_entity(
                "IfcShapeRepresentation", ContextOfItems=body_context, RepresentationIdentifier="Body",
                RepresentationType="SweptSolid", Items=[solid])])
            quantities = {"NetFloorArea": round(result["net_area_m2"], 6), "NetPerimeter": round(result["net_perimeter_m"], 6)}
            if result.get("gross_area_m2") is not None:
                quantities["GrossFloorArea"] = round(result["gross_area_m2"], 6)
            qto = ifcopenshell.api.pset.add_qto(ifc, product=entity, name="Qto_SpaceBaseQuantities")
            ifcopenshell.api.pset.edit_qto(ifc, qto=qto, properties=quantities)
        else:
            why = {"not-enclosed": "the walls of its storey do not enclose its seed",
                   "seed-in-wall": "its seed lies inside a wall"}.get(result.get("status"), result.get("status"))
            print(f"  Warning: space {space_id} is exported with no body or quantities: {why}")
        _assign_property_set(ifc, entity, props, mapping)
        out.append(entity)
    return out


def _ifc_value(val):
    """A property value as IFC takes it: booleans and numbers as they are, anything else as text."""
    return val if isinstance(val, (bool, int, float)) else str(val)


_QUANTITY_CLASS = {"length": ("IfcQuantityLength", "LengthValue"), "area": ("IfcQuantityArea", "AreaValue"),
                   "volume": ("IfcQuantityVolume", "VolumeValue"), "count": ("IfcQuantityCount", "CountValue"),
                   "weight": ("IfcQuantityWeight", "WeightValue"), "time": ("IfcQuantityTime", "TimeValue")}


def _write_quantity_set(ifc, entity, qto_name, items: dict):
    """One IfcElementQuantity named qto_name with an IfcQuantity<Kind> per {name: (kind, SI value)}."""
    quantities = [ifc.create_entity(_QUANTITY_CLASS[kind][0], Name=name, **{_QUANTITY_CLASS[kind][1]: float(value)})
                  for name, (kind, value) in items.items() if kind in _QUANTITY_CLASS]
    if quantities:
        qto = ifcopenshell.api.pset.add_qto(ifc, product=entity, name=qto_name)
        qto.Quantities = quantities


_PENDING_TYPES = weakref.WeakKeyDictionary()   # IFC file -> [(product, type class, type name)] for write_types (#323)


def _assign_property_set(ifc, entity, properties: dict, mapping=None):
    """Properties the mapping names go into their own property set; the rest go into OEBF_Properties. The reserved
    keys ifc_description, ifc_object_type, ifc_tag and ifc_type_name are written as attributes and type objects
    instead (#323)."""
    if not properties:
        return
    properties = ifc_attributes.apply(ifc, entity, properties, _PENDING_TYPES.setdefault(ifc, []))
    if not properties:
        return
    quants, properties = ifc_mapping.split_quantities(mapping or ifc_mapping.EMPTY, properties)
    mapped, rest = ifc_mapping.split_properties(mapping or ifc_mapping.EMPTY, properties)
    mapped, moved = _fit_common_psets(entity, mapped, _mapped_keys(mapping, properties))
    rest = {**rest, **moved}
    for pset_name, props in mapped.items():
        pset = ifcopenshell.api.pset.add_pset(ifc, product=entity, name=pset_name)
        ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={k: _ifc_value(v) for k, v in props.items()})
    for qto_name, items in quants.items():
        _write_quantity_set(ifc, entity, qto_name, items)
    if rest:
        pset = ifcopenshell.api.pset.add_pset(ifc, product=entity, name="OEBF_Properties")
        ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={k: _ifc_value(v) for k, v in rest.items()})


# ── OEBF extension property sets ──────────────────────────────────────────────
# IFC has no junction or detail concept. OEBF carries them as property sets that
# other IFC tools ignore and an OEBF import restores (see ifc_importer.py).

_PSET_TEMPLATE = None


def _pset_template():
    global _PSET_TEMPLATE
    if _PSET_TEMPLATE is None:
        import ifcopenshell.util.pset
        _PSET_TEMPLATE = ifcopenshell.util.pset.get_template("IFC4")
    return _PSET_TEMPLATE


def _common_pset_for(entity):
    """The IFC4 Pset_<Class>Common for the entity's class, or its nearest supertype's
    (IfcWallStandardCase -> Pset_WallCommon; IfcBuildingElementPart -> Pset_ElementComponentCommon). None when
    there is none."""
    template = _pset_template()
    decl = entity.wrapped_data.declaration().as_entity()   # an entity declaration: a plain declaration has no supertype
    while decl is not None:
        pset = template.get_by_name(f"Pset_{decl.name()[3:]}Common")
        if pset is not None:
            return pset
        decl = decl.supertype()
    return None


def _mapped_keys(mapping, properties: dict) -> dict:
    """(pset, name) -> OEBF property key, for the properties the mapping sends to a property set."""
    sets = (mapping or ifc_mapping.EMPTY)["property_sets"]
    return {(sets[k]["pset"], sets[k]["name"]): k for k in (properties or {}) if k in sets}


def _fit_common_psets(entity, mapped: dict, keys: dict):
    """Move properties the mapping puts in another class's common set into the entity's own (#219).

    The mapping is per property, not per class, so a fire_rating mapped to Pset_WallCommon lands on a slab too.
    A standard Pset_<X>Common that does not apply to this entity's class is renamed to the class's own common set
    (Pset_SlabCommon on an IfcSlab, Pset_CoveringCommon on an IfcCovering). A property that set does not define
    (LoadBearing on a covering), or every one when the class has no common set, goes back to OEBF_Properties under
    its OEBF key. Returns ({pset: {name: value}}, {key: value} for OEBF_Properties)."""
    template = _pset_template()
    out: dict[str, dict] = {}
    moved = {}
    for pset_name, props in mapped.items():
        source = template.get_by_name(pset_name) if pset_name.startswith("Pset_") and pset_name.endswith("Common") else None
        applies = source is not None and any(
            entity.is_a(name.split("/")[0].strip()) for name in (source.ApplicableEntity or "").split(",") if name.strip()
        )
        if source is None or applies:
            out.setdefault(pset_name, {}).update(props)
            continue
        target = _common_pset_for(entity)
        allowed = {p.Name for p in target.HasPropertyTemplates} if target is not None else set()
        for name, value in props.items():
            if name in allowed:
                out.setdefault(target.Name, {})[name] = value
            else:
                moved[keys.get((pset_name, name), name)] = value
    return out, moved


def _set_pset(ifc, entity, name, props: dict):
    pset = ifcopenshell.api.pset.add_pset(ifc, product=entity, name=name)
    ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties=props)


def _read_json(path: Path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def _junction_properties(junction: dict) -> dict:
    props = {
        "JunctionId": junction["id"],
        "Rule": junction.get("rule", "butt"),
        "Priority": ",".join(junction.get("priority", [])),
        "Elements": ",".join(junction.get("elements", [])),
    }
    if junction.get("detail_id"):
        props["DetailId"] = junction["detail_id"]
    loc = junction.get("location")
    if loc:
        props.update({
            "GridId": loc["grid_id"], "AxisA": loc["axes"][0], "AxisB": loc["axes"][1],
            "LevelId": loc["level_id"], "LevelOffsetM": float(loc.get("level_offset_m", 0.0)),
        })
    if junction.get("detail_mirrored") is True:
        props["Mirrored"] = True
    for name, value in (junction.get("detail_overrides") or {}).items():
        props[f"Override_{name}"] = float(value)
    return props


def _export_junctions(ifc, oebf_dir, model_data, exported):
    """One OEBF_Junction_<id> property set on each exported member element of a junction."""
    for junction_id in model_data.get("junctions", []):
        junction = _read_json(oebf_dir / "junctions" / f"{junction_id}.json")
        if not junction or junction.get("type") != "Junction":
            continue
        members = [exported[e] for e in junction.get("elements", []) if e in exported]
        if not members:
            continue
        props = _junction_properties(junction)
        for entity in members:
            _set_pset(ifc, entity, f"OEBF_Junction_{junction_id}", props)


def _storey_members(model_data, containers=()) -> dict:
    """{entity id: storey id} from the children of each Storey in the hierarchy; with `containers` (node ids of
    sites, buildings and facilities, #326), the children of those nodes map to the node id."""
    out = {}

    def walk(node, storey_id=None):
        if isinstance(node, dict):
            sid = node["id"] if node.get("type") == "Storey" or node.get("id") in containers else storey_id
            for child in node.get("children", []):
                walk(child, sid)
        elif isinstance(node, str) and storey_id:
            out.setdefault(node, storey_id)

    walk(model_data.get("hierarchy"))
    return out


def _assign_storeys(ifc, oebf_dir, model_data, storeys, default):
    """Move each exported product to its own storey: its parent_group_id when that is a storey (or a site, building or
    facility, #326: `storeys` holds those too), else the node whose children list it in the hierarchy, else the
    default (where it was exported: the lowest storey, else the first building or facility, else the first site)."""
    if all(place == default for place in storeys.values()):
        return
    members = _storey_members(model_data, set(storeys))
    folders = ("elements", "slabs", "objects")
    for product in ifc.by_type("IfcProduct"):
        oebf_id = ifcopenshell.util.element.get_pset(product, "OEBF_Element", "OebfId")
        if not oebf_id:
            continue
        data = next((d for d in (_read_json(oebf_dir / f / f"{oebf_id}.json") for f in folders) if d), None) or {}
        target = storeys.get(data.get("parent_group_id")) or storeys.get(members.get(oebf_id)) or default
        if target is not default:
            ifcopenshell.api.spatial.assign_container(ifc, relating_structure=target, products=[product])


def _levels(oebf_dir, model_data) -> list:
    """Storeys as [{id, elevation, name}]: from the hierarchy, then storey groups (editor bundles)."""
    out, seen = [], set()

    def walk(node):
        if isinstance(node, dict):
            if node.get("type") == "Storey" and isinstance(node.get("elevation"), (int, float)) and node["id"] not in seen:
                seen.add(node["id"])
                lv = {"id": node["id"], "elevation": node["elevation"], "name": node.get("description") or node["id"]}
                if isinstance(node.get("global_id"), str):
                    lv["global_id"] = node["global_id"]   # #326
                out.append(lv)
            for child in node.get("children", []):
                walk(child)

    walk(model_data.get("hierarchy"))
    for storey_id in model_data.get("storeys", []):
        g = _read_json(oebf_dir / "groups" / f"{storey_id}.json")
        height = g and (g.get("z_m") if isinstance(g.get("z_m"), (int, float)) else g.get("elevation_m"))
        if g and g.get("ifc_type") == "IfcBuildingStorey" and isinstance(height, (int, float)) and g["id"] not in seen:
            seen.add(g["id"])
            out.append({"id": g["id"], "elevation": height, "name": g.get("name") or g["id"]})
    return out


def _export_bundle_extensions(ifc, project, oebf_dir, model_data, exported=None):
    """Details, grids, levels and the entities IFC cannot express, as JSON text on the project.

    An OEBF import restores a complete bundle from these (issue #106): the element, slab, slab opening (#258) and
    path files, the free-standing objects and their symbols (#349; a hosted object is read back from its product), the
    profiles (with their SVG) that elements and details use
    (members and regions' stands_for), the materials and ifc/mapping.json (#353)."""
    details = {}
    for detail_id in model_data.get("details", []):
        d = _read_json(oebf_dir / "details" / f"{detail_id}.json")
        if d:
            details[detail_id] = d
    grids = [g for g in (_read_json(oebf_dir / "grids" / f"{i}.json") for i in model_data.get("grids", [])) if g]
    levels = _levels(oebf_dir, model_data)

    elements, slabs, openings, paths, profile_ids = {}, {}, {}, {}, set()
    objects, symbols = {}, {}
    for entity_id in (exported or {}):
        element = _read_json(oebf_dir / "elements" / f"{entity_id}.json")
        slab = None if element else _read_json(oebf_dir / "slabs" / f"{entity_id}.json")
        opening = None if element or slab else _read_json(oebf_dir / "openings" / f"{entity_id}.json")
        if opening and "boundary_path_id" in opening:
            # a slab opening (#258), so that an arc in its outline survives the round trip; a wall opening is read back
            # from its box
            openings[entity_id] = opening
            path_id = opening["boundary_path_id"]
        elif element:
            elements[entity_id] = element
            profile_ids.add(element.get("profile_id"))
            path_id = element.get("path_id")
        elif slab:
            slabs[entity_id] = slab
            profile_ids.add(slab.get("profile_id"))   # a slab laid up from a profile (#221)
            path_id = slab.get("boundary_path_id")
        else:
            # a free-standing object (#349): its symbol's parts and its array are not read back from its products
            obj = None if opening else _read_json(oebf_dir / "objects" / f"{entity_id}.json")
            if obj and isinstance(obj.get("position"), dict):
                objects[entity_id] = obj
                symbol = _read_json(oebf_dir / "symbols" / f"{obj.get('symbol_id')}.json")
                if symbol:
                    symbols[obj["symbol_id"]] = symbol
            continue
        path = _read_json(oebf_dir / "paths" / f"{path_id}.json")
        if path:
            paths[path_id] = path
    for detail in details.values():
        profile_ids.update(m.get("profile_id") for m in detail.get("members", []))
        # a region may stand for a layer of a profile no member or element uses (#343)
        profile_ids.update((r.get("stands_for") or {}).get("profile_id") for r in (detail.get("geometry") or {}).get("regions", []))
    profiles = {}
    for profile_id in sorted(p for p in profile_ids if p):
        profile = _read_json(oebf_dir / "profiles" / f"{profile_id}.json")
        if profile:
            svg_path = oebf_dir / "profiles" / f"{profile_id}.svg"
            profiles[profile_id] = {"json": profile, "svg": svg_path.read_text() if svg_path.is_file() else None}
    materials = (_read_json(oebf_dir / "materials" / "library.json") or {}).get("materials", [])
    mapping = ifc_mapping.read_document(oebf_dir / "ifc" / "mapping.json")[0]

    props = {}
    for key, value in (("Details", details), ("Grids", grids), ("Levels", levels), ("Elements", elements), ("Slabs", slabs),
                       ("Openings", openings), ("Objects", objects),
                       ("Symbols", symbols), ("Paths", paths), ("Profiles", profiles), ("Materials", materials),
                       ("Mapping", mapping if ifc_mapping.has_entries(mapping) else None)):
        if value:
            props[key] = ifc.create_entity("IfcText", wrappedValue=json.dumps(value, ensure_ascii=False))
    if props:
        _set_pset(ifc, project, "OEBF_Bundle", props)
