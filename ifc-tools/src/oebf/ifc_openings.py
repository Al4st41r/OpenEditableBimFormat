"""Openings and the Objects that fill them (doors, windows), written to IFC.

An Opening cuts its host wall or slab (IfcOpeningElement + IfcRelVoidsElement): a box in a wall, or a slab's
boundary path extruded through its depth (#258). An Object whose
`opening_id` names an opening fills it (IfcRelFillsElement); one without sits where its
`path_position` says; a free-standing one (#316) stands at its `position`, turned by `rotation_deg`. The Object's
symbol gives the body: boxes and cylinders, or a triangle mesh (#328) written as an IfcTriangulatedFaceSet (an
IfcFacetedBrep in IFC2X3).
"""

import json
import math
import re
from pathlib import Path

import ifcopenshell.guid
import ifcopenshell.api.geometry
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import ifcopenshell.api.feature
import ifcopenshell.api.pset
import ifcopenshell.api.material

from . import ifc_attributes
from . import ifc_classifications
from . import ifc_mapping
from .roof_slopes import has_edge_slopes, roof_faces


def _read(path: Path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def point_along(path_data: dict, distance: float):
    """(x, y, z, tangent_x, tangent_y) at a path_position: a distance along the path, a line along its length and an
    arc along its true arc, both with their rise (#394), as rules.path_length measures them. Beziers, splines and an
    arc with no circle through its points are their chords, as the wall is exported.

    The arc's z runs evenly from start to end (mid.z is not used). The tangent is the unit plan tangent in the
    direction of travel; a vertical segment has none, so it takes the one before it, else (1, 0). Past the end it
    clamps to the last point, with the tangent there."""
    from .ifc_exporter import _arc_geom, _seg_kind   # late: ifc_exporter imports this module
    remaining = distance
    last = None
    tx, ty = 1.0, 0.0
    for seg in path_data.get("segments", []):
        arc = _seg_kind(seg) == "arc"
        if arc:
            (cx, cy), r, a0, sweep, z0, z1, length = _arc_geom(seg)
        else:
            # a spline has no start and end of its own
            s, e = seg.get("start") or seg["points"][0], seg.get("end") or seg["points"][-1]
            dx, dy, dz = e["x"] - s["x"], e["y"] - s["y"], e.get("z", 0.0) - s.get("z", 0.0)
            length = math.sqrt(dx * dx + dy * dy + dz * dz)
        if length < 1e-9:
            continue
        t = min(remaining / length, 1.0)
        if arc:
            angle = a0 + sweep * t
            turn = math.copysign(1.0, sweep)
            tx, ty = -math.sin(angle) * turn, math.cos(angle) * turn
            last = (cx + r * math.cos(angle), cy + r * math.sin(angle), float(z0 + (z1 - z0) * t), tx, ty)
        else:
            plan = math.hypot(dx, dy)
            if plan > 1e-9:
                tx, ty = dx / plan, dy / plan
            last = (s["x"] + dx * t, s["y"] + dy * t, s.get("z", 0.0) + dz * t, tx, ty)
        if remaining <= length:
            return last
        remaining -= length
    return last


def symbol_parts(symbol: dict, overrides: dict | None = None):
    """The shapes of a symbol in its own frame (x along the wall, y across it, z up, origin at the centre of the
    bottom face): a 'parts' symbol's list, else one box from width_m, depth_m and height_m."""
    if symbol.get("geometry_definition") == "parts" and symbol.get("parts"):
        return symbol["parts"]
    params = {**symbol.get("parameters", {}), **(overrides or {})}
    width, depth, height = params.get("width_m", 0.1), params.get("depth_m", 0.1), params.get("height_m", 1.0)
    return [{"shape": "box", "size_m": {"x": width, "y": depth, "z": height}, "offset_m": {"x": 0, "y": 0, "z": height / 2}}]


def _vec(v, default=0.0):
    v = v or {}
    return float(v.get("x", default)), float(v.get("y", default)), float(v.get("z", default))


def _solid(ifc, part):
    """One part as an extruded solid in the symbol's frame."""
    cx, cy, cz = _vec(part.get("offset_m"))
    if part["shape"] == "cylinder":
        axis = part.get("axis", "z")
        radius, length = float(part["radius_m"]), float(part["length_m"])
        direction = {"x": (1.0, 0.0, 0.0), "y": (0.0, 1.0, 0.0), "z": (0.0, 0.0, 1.0)}[axis]
        ref = (0.0, 0.0, 1.0) if axis != "z" else (1.0, 0.0, 0.0)
        start = (cx - direction[0] * length / 2, cy - direction[1] * length / 2, cz - direction[2] * length / 2)
        profile = ifc.create_entity("IfcCircleProfileDef", ProfileType="AREA", Radius=radius)
        place = ifc.create_entity("IfcAxis2Placement3D", Location=ifc.create_entity("IfcCartesianPoint", Coordinates=list(start)),
                                  Axis=ifc.create_entity("IfcDirection", DirectionRatios=list(direction)),
                                  RefDirection=ifc.create_entity("IfcDirection", DirectionRatios=list(ref)))
        return ifc.create_entity("IfcExtrudedAreaSolid", SweptArea=profile, Position=place,
                                 ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0]), Depth=length)
    sx, sy, sz = _vec(part.get("size_m"), 0.1)
    profile = ifc.create_entity(
        "IfcRectangleProfileDef", ProfileType="AREA",
        Position=ifc.create_entity("IfcAxis2Placement2D", Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[0.0, 0.0])),
        XDim=sx, YDim=sy)
    place = ifc.create_entity("IfcAxis2Placement3D", Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[cx, cy, cz - sz / 2]))
    return ifc.create_entity("IfcExtrudedAreaSolid", SweptArea=profile, Position=place,
                             ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, 1.0]), Depth=sz)


def symbol_mesh(symbol: dict):
    """A 'mesh' symbol's mesh (#328) when it has vertices and triangles, else None."""
    mesh = symbol.get("mesh") if symbol.get("geometry_definition") == "mesh" else None
    if isinstance(mesh, dict) and mesh.get("vertices") and mesh.get("triangles"):
        return mesh
    return None


def _mesh_item(ifc, mesh):
    """A mesh symbol's body (#328) in the symbol's frame: an IfcTriangulatedFaceSet (1-based CoordIndex), or in IFC2X3,
    which has no face sets, an IfcFacetedBrep with one IfcFace per triangle. Returns (item, RepresentationType)."""
    vertices = [[float(c) for c in v] for v in mesh["vertices"]]
    triangles = [[int(i) for i in t] for t in mesh["triangles"]]
    if ifc.schema == "IFC2X3":
        points = [ifc.create_entity("IfcCartesianPoint", Coordinates=v) for v in vertices]
        faces = [ifc.create_entity("IfcFace", Bounds=[ifc.create_entity(
                     "IfcFaceOuterBound", Bound=ifc.create_entity("IfcPolyLoop", Polygon=[points[i] for i in t]), Orientation=True)])
                 for t in triangles]
        return ifc.create_entity("IfcFacetedBrep", Outer=ifc.create_entity("IfcClosedShell", CfsFaces=faces)), "Brep"
    coords = ifc.create_entity("IfcCartesianPointList3D", CoordList=vertices)
    return ifc.create_entity("IfcTriangulatedFaceSet", Coordinates=coords,
                             CoordIndex=[[i + 1 for i in t] for t in triangles]), "Tessellation"


def _body(ifc, entity, context, base, tangent, parts, across_offset, mesh=None):
    """Place `entity` at `base` (the centre of the bottom face, on the path) facing along `tangent`, and give it
    `parts` as its body, or `mesh` (#328) when given. `across_offset` shifts it across the wall (the profile origin is
    not always the centreline)."""
    tx, ty = tangent
    nx, ny = -ty, tx
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=entity, matrix=[
        [tx, nx, 0.0, base[0] + nx * across_offset],
        [ty, ny, 0.0, base[1] + ny * across_offset],
        [0.0, 0.0, 1.0, base[2]],
    ])
    if mesh is not None:
        item, rep_type = _mesh_item(ifc, mesh)
        items = [item]
    else:
        items, rep_type = [_solid(ifc, p) for p in parts], "SweptSolid"
    rep = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context,
                            RepresentationIdentifier="Body", RepresentationType=rep_type, Items=items)
    entity.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[rep])


def _box(ifc, entity, context, base, tangent, width, depth, height, across_offset):
    """A width x depth x height box (an opening)."""
    _body(ifc, entity, context, base, tangent, symbol_parts({"parameters": {"width_m": width, "depth_m": depth, "height_m": height}}), across_offset)


def _part_material_set(ifc, name, parts, mat_by_id, cache, mapping=None):
    """One constituent per part that names a material, so each part keeps its own material in IFC. None if no part does.
    The set is made once per object and shared by all its instances. Materials take the mapping's names (#282)."""
    named = [(p, mat_by_id.get(p.get("material_id"))) for p in parts]
    named = [(p, m) for p, m in named if m]
    if not named:
        return None
    cset = ifcopenshell.api.material.add_material_set(ifc, name=name, set_type="IfcMaterialConstituentSet")
    for part, m in named:
        if m["id"] not in cache:
            cache[m["id"]] = ifc_classifications.note_material(m["id"], ifcopenshell.api.material.add_material(
                ifc, name=ifc_mapping.material_name(mapping or ifc_mapping.EMPTY, m["id"], m)))
        constituent = ifcopenshell.api.material.add_constituent(ifc, constituent_set=cset, material=cache[m["id"]])
        constituent.Name = part.get("name") or part["shape"]
    return cset


def _wall_across(oebf_dir: Path, element: dict):
    """(wall thickness, offset of its centre from the path) from the host's profile."""
    profile = _read(oebf_dir / "profiles" / f"{element.get('profile_id')}.json") or {}
    total = sum(layer.get("thickness", 0.0) for layer in profile.get("assembly", []) if layer.get("type") != "region")
    if total <= 0:
        return 0.3, 0.0
    origin_x = profile.get("origin", {}).get("x", total / 2)
    return total, -(origin_x - total / 2)


_GLOBAL_ID = re.compile(r"^[0-9A-Za-z_$]{22}$")


def product_guid(doc, used: set, take: bool = True) -> str:
    """The GlobalId for a product written from `doc` (#295): the `provenance.global_id` an IFC import recorded, so that
    IFC -> OEBF -> IFC keeps the GUIDs, else a new one. `used` holds the GlobalIds already given out in this export;
    a copied entity keeps its provenance, so only the first product to ask gets a repeated id. `take` is False for
    the further instances of an arrayed object, which always get a new GlobalId."""
    gid = ((doc or {}).get("provenance") or {}).get("global_id")
    if take and isinstance(gid, str) and _GLOBAL_ID.match(gid) and gid not in used:
        used.add(gid)
        return gid
    new = ifcopenshell.guid.new()
    used.add(new)
    return new


# A slab opening's solid reaches this far above the slab's top and below its bottom, so that it cuts cleanly through
# both faces rather than leaving coincident faces for a viewer's boolean to resolve (#258). It is not read back.
SLAB_CUT_MARGIN = 0.01   # m


def _export_slab_opening(ifc, oebf_dir: Path, opening_id: str, op: dict, host, body_context, used: set, mapping=None):
    """A slab opening (#258): an IfcOpeningElement (OPENING) voiding the host slab's product (IfcSlab, IfcRoof or an
    IfcCovering MEMBRANE), its body the boundary path extruded straight down through the slab's depth (from
    the highest ridge of a roof slab), plus SLAB_CUT_MARGIN above and below. Its properties are written as an
    element's are (#355). Returns the entity, or None (with a warning) when it cannot be written."""
    from .ifc_exporter import _assign_property_set, _curve, _plan_pieces   # ifc_exporter imports this module
    slab = _read(oebf_dir / "slabs" / f"{op.get('host_element_id')}.json")
    path = _read(oebf_dir / "paths" / f"{op['boundary_path_id']}.json")
    pieces = _plan_pieces(path) if path else []
    if not (host and slab and isinstance(slab.get("thickness_m"), (int, float))):
        print(f"  Warning: skipping opening {opening_id}: its slab was not exported")
        return None
    if len(pieces) < 2 or math.dist(pieces[0]["start"][:2], pieces[-1]["end"][:2]) > 1e-6:
        print(f"  Warning: skipping opening {opening_id}: its boundary path is missing or not closed")
        return None
    rise = 0.0   # a roof slab with edge slopes (#338) is cut from above its highest ridge
    if has_edge_slopes(slab):
        rise = roof_faces(slab, _read(oebf_dir / "paths" / f"{slab.get('boundary_path_id')}.json")).get("rise", 0.0)
    top = float(slab.get("elevation_m", 0.0)) + rise + SLAB_CUT_MARGIN
    depth = float(slab["thickness_m"]) + rise + 2 * SLAB_CUT_MARGIN
    entity = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement", predefined_type="OPENING",
                                                 name=op.get("description", opening_id))
    entity.GlobalId = product_guid(op, used)
    ifcopenshell.api.geometry.edit_object_placement(ifc, product=entity, matrix=[
        [1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, top]])
    plan = [{**pc, **{k: pc[k][:2] for k in ("start", "mid", "end") if k in pc}} for pc in pieces]
    profile = ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA", OuterCurve=_curve(ifc, plan, closed=True))
    solid = ifc.create_entity(
        "IfcExtrudedAreaSolid", SweptArea=profile,
        Position=ifc.create_entity("IfcAxis2Placement3D", Location=ifc.create_entity("IfcCartesianPoint", Coordinates=[0.0, 0.0, 0.0])),
        ExtrudedDirection=ifc.create_entity("IfcDirection", DirectionRatios=[0.0, 0.0, -1.0]), Depth=depth)
    rep = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=body_context, RepresentationIdentifier="Body",
                            RepresentationType="SweptSolid", Items=[solid])
    entity.Representation = ifc.create_entity("IfcProductDefinitionShape", Representations=[rep])
    _set_pset(ifc, entity, "OEBF_Element", {"OebfId": opening_id})
    _assign_property_set(ifc, entity, op.get("properties") or {}, mapping)
    ifcopenshell.api.feature.add_feature(ifc, feature=entity, element=host)
    return entity


def export_openings_and_objects(ifc, oebf_dir: Path, model_data: dict, storey, body_context, exported: dict, mapping, mat_by_id=None, used=None):
    """Add the model's openings (as voids in their walls and slabs) and objects. `exported` maps OEBF ids
    to IFC entities and gains the openings and objects that were written. `used` is the set of GlobalIds already given
    out (#295); it gains the ones written here."""
    from .ifc_exporter import _assign_property_set   # late: ifc_exporter imports this module
    used = set() if used is None else used
    mat_by_id = mat_by_id or {}
    material_cache = {}
    openings = {}
    for opening_id in model_data.get("openings", []):
        op = _read(oebf_dir / "openings" / f"{opening_id}.json")
        host = exported.get(op.get("host_element_id")) if op else None
        if op and "boundary_path_id" in op:
            entity = _export_slab_opening(ifc, oebf_dir, opening_id, op, host, body_context, used, mapping)
            if entity is not None:
                openings[opening_id] = entity
                exported[opening_id] = entity
            continue
        element = _read(oebf_dir / "elements" / f"{op['host_element_id']}.json") if host else None
        path = _read(oebf_dir / "paths" / f"{op.get('path_id')}.json") if host else None
        if not (host and element and path):
            if op:
                print(f"  Warning: skipping opening {opening_id}: its wall was not exported")
            continue
        thickness, across = _wall_across(oebf_dir, element)
        centre = point_along(path, op["path_position"] + op["width_m"] / 2)
        entity = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcOpeningElement",
                                                     name=op.get("description", opening_id))
        entity.GlobalId = product_guid(op, used)
        _box(ifc, entity, body_context, (centre[0], centre[1], centre[2] + op.get("sill_height_m", 0.0)),
             (centre[3], centre[4]), op["width_m"], thickness, op["height_m"], across)
        _set_pset(ifc, entity, "OEBF_Element", {"OebfId": opening_id})
        _assign_property_set(ifc, entity, op.get("properties") or {}, mapping)
        ifcopenshell.api.feature.add_feature(ifc, feature=entity, element=host)
        openings[opening_id] = entity
        exported[opening_id] = entity

    for object_id in model_data.get("objects", []):
        obj = _read(oebf_dir / "objects" / f"{object_id}.json")
        symbol = _read(oebf_dir / "symbols" / f"{obj.get('symbol_id')}.json") if obj else None
        free = bool(obj) and isinstance(obj.get("position"), dict)   # a free-standing object (#316): no host, no path
        path = _read(oebf_dir / "paths" / f"{obj.get('path_id')}.json") if obj and not free else None
        if not (obj and symbol and (path or free)):
            if obj:
                print(f"  Warning: skipping object {object_id}: its symbol or path is missing")
            continue
        mesh = symbol_mesh(symbol)
        # a mesh's material is that of its one body, named as a part's is, so it takes the same material set (#328)
        parts = ([{"shape": "mesh", "name": "mesh", "material_id": mesh.get("material_id")}] if mesh
                 else symbol_parts(symbol, obj.get("parameter_overrides")))
        if free:
            pos = obj["position"]
            turn = math.radians(float(obj.get("rotation_deg", 0.0) or 0.0))
            tx, ty = math.cos(turn), math.sin(turn)
            px, py, pz = float(pos.get("x", 0.0)), float(pos.get("y", 0.0)), float(pos.get("z", 0.0))
            # the same (x, y, z, tx, ty) shape point_along gives, so the loop below serves both kinds
            place = lambda along: (px + tx * along, py + ty * along, pz, tx, ty)
            opening, across, base_z, along0 = None, 0.0, 0.0, 0.0
        else:
            place = lambda along: point_along(path, along)
            opening = _read(oebf_dir / "openings" / f"{obj.get('opening_id')}.json") if obj.get("opening_id") else None
            host_element = _read(oebf_dir / "elements" / f"{obj.get('host_element_id')}.json")
            across = _wall_across(oebf_dir, host_element)[1] if host_element else 0.0
            base_z = opening.get("sill_height_m", 0.0) if opening else obj.get("base_height_m", 0.0)
            along0 = opening["path_position"] + opening["width_m"] / 2 if opening else obj["path_position"]
        grid = obj.get("array") or {}
        n_along, n_up = int(grid.get("count_along", 1)), int(grid.get("count_up", 1))
        step_along, step_up = float(grid.get("spacing_along_m", 0.0)), float(grid.get("spacing_up_m", 0.0))
        ifc_class = ifc_mapping.ifc_class(mapping, obj.get("ifc_type") or symbol.get("ifc_type", "IfcBuildingElementProxy"))
        many = n_along * n_up > 1
        # a class the schema cannot create, eg one of IFC4X3 only, is written as a proxy (#386)
        canonical = ifc_attributes.product_class(ifc.schema, ifc_class)
        if canonical is None:
            print(f"  Warning: object {object_id}: {ifc_class} is not an IFC4 product class; written as an IfcBuildingElementProxy")
        ifc_class = canonical or "IfcBuildingElementProxy"
        # free text in the symbol (#385): written only when the class's enumeration has it
        predefined = symbol.get("ifc_predefined_type")
        predefined = "" if predefined is None else str(predefined).strip().upper()
        if predefined and predefined not in (ifc_attributes.enum_values(ifc.schema, ifc_class, "PredefinedType") or ()):
            print(f"  Warning: object {object_id}: {ifc_class} has no PredefinedType {predefined}; left out")
            predefined = ""
        cset = _part_material_set(ifc, obj.get("description", object_id), parts, mat_by_id, material_cache, mapping)
        n = 0
        for j in range(n_up):
            for i in range(n_along):
                n += 1
                centre = place(along0 + i * step_along)
                name = obj.get("description", object_id) + (f" ({n} of {n_along * n_up})" if many else "")
                entity = ifcopenshell.api.root.create_entity(ifc, ifc_class=ifc_class, name=name)
                entity.GlobalId = product_guid(obj, used, take=n == 1)   # only the first instance of an array
                if predefined:
                    entity.PredefinedType = predefined
                _body(ifc, entity, body_context, (centre[0], centre[1], centre[2] + base_z + j * step_up), (centre[3], centre[4]), parts, across, mesh)
                _set_pset(ifc, entity, "OEBF_Element", {"OebfId": object_id, **({"Instance": n} if many else {})})
                _assign_property_set(ifc, entity, obj.get("properties", {}), mapping)
                if cset is not None:
                    ifcopenshell.api.material.assign_material(ifc, products=[entity], material=cset)
                ifcopenshell.api.spatial.assign_container(ifc, relating_structure=storey, products=[entity])
                if obj.get("opening_id") in openings and n == 1:
                    ifcopenshell.api.feature.add_filling(ifc, opening=openings[obj["opening_id"]], element=entity)
                if n == 1:
                    exported[object_id] = entity


def _set_pset(ifc, entity, name, props):
    pset = ifcopenshell.api.pset.add_pset(ifc, product=entity, name=name)
    ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties=props)
