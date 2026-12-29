"""slab_profile.py — a Slab laid up from a slab profile aligned to a face (#195, #221).

A port of the viewer's geometry/slabProfile.js (the reference): the names follow it in snake_case and the edge rules
are the same, so the IFC export lays the bands and regions where the viewer draws them.

  depth   Profile y runs from the origin face into the slab. On a top-face profile the origin face is the slab's top
          (elevation_m) and y runs down; on a bottom-face profile it is the slab's bottom (elevation_m - thickness_m)
          and y runs up. Band layers stack from that face by their thickness.
  x       Profile x runs along the slab's `profile_x_axis` (a plan direction; world +x when absent). x = 0 is the edge
          of the outline furthest back along that axis (the least projection of any outline vertex).
  width   The profile's `width` is one typical strip of the slab, repeating across the plan at that pitch from x = 0.
  span    Each region is extruded along the span direction (the axis turned 90 degrees anticlockwise) between the
          outline crossings of the line through the middle of the region's x range, cut square.

A region's repeat fields are not applied on a slab. Bands fill the whole outline; regions are laid in addition.
"""

import math

import ifcopenshell.guid
import numpy as np

from .ifc_classifications import note_material

# No more than this many region pieces are laid on one slab; the rest are left out with a warning.
MAX_SLAB_REGION_PIECES = 4000

EPS = 1e-9


def is_stacked_slab(profile) -> bool:
    """A slab profile aligned to a face (memberShapes.js isStackedSlab)."""
    return bool(profile) and profile.get("profile_type") == "slab" and profile.get("alignment") in ("top-face", "bottom-face")


def uses_stacked_profile(slab, profile) -> bool:
    """Whether a slab is laid up from its profile: it names one, and the profile is a stacked slab profile."""
    return bool((slab or {}).get("profile_id")) and is_stacked_slab(profile)


def slab_polygon(path_data):
    """The slab's polygon in plan: the start of each line segment, as {x, y}."""
    return [{"x": seg["start"]["x"], "y": seg["start"]["y"]}
            for seg in (path_data or {}).get("segments") or [] if seg.get("type") == "line"]


def slab_profile_axis(slab):
    """The unit plan direction of profile x on this slab: `profile_x_axis`, else world +x."""
    a = (slab or {}).get("profile_x_axis")
    length = math.hypot(a.get("x") or 0.0, a.get("y") or 0.0) if a else 0.0
    return {"x": a["x"] / length, "y": a["y"] / length} if length > EPS else {"x": 1.0, "y": 0.0}


def stacked_slab_layers(slab, profile):
    """The profile's layers by depth from the origin face:
    {down, origin_z, bands: [{layer, material_id, function, d0, d1}], regions: [{layer, material_id, function,
    vertices}], total}. down is -1 on a top-face profile (depth runs down), +1 on a bottom-face one; origin_z is the
    origin face's z; layer is the layer's index in the profile's assembly."""
    top = slab.get("elevation_m") or 0.0
    down = -1 if profile.get("alignment") == "top-face" else 1
    origin_z = top if down < 0 else top - slab["thickness_m"]
    bands, regions, cursor = [], [], 0.0
    for i, layer in enumerate(profile.get("assembly") or []):
        if layer.get("type") == "region":
            vertices = layer.get("vertices")
            if isinstance(vertices, list) and len(vertices) >= 3:
                regions.append({"layer": i, "material_id": layer.get("material_id"), "function": layer.get("function"),
                                "vertices": [{"x": v["x"], "y": v["y"]} for v in vertices]})
            continue
        t = layer.get("thickness") or 0.0
        if not t > 0:
            continue
        bands.append({"layer": i, "material_id": layer.get("material_id"), "function": layer.get("function"),
                      "d0": cursor, "d1": cursor + t})
        cursor += t
    return {"down": down, "origin_z": origin_z, "bands": bands, "regions": regions, "total": cursor}


def depth_to_z(layers, d):
    """The z of a depth into the slab from its origin face."""
    return layers["origin_z"] + layers["down"] * d


def line_intervals(polygon, point, direction):
    """The parameter intervals [(s0, s1)] where the line P(s) = point + s * direction lies inside the polygon (even-odd
    rule)."""
    nx, ny = -direction["y"], direction["x"]
    hits = []
    n = len(polygon)
    for i in range(n):
        a, b = polygon[i], polygon[(i + 1) % n]
        da = (a["x"] - point["x"]) * nx + (a["y"] - point["y"]) * ny
        db = (b["x"] - point["x"]) * nx + (b["y"] - point["y"]) * ny
        # half-open: a vertex on the line counts for one of its two edges only
        if (da > 0) == (db > 0):
            continue
        t = da / (da - db)
        px, py = a["x"] + t * (b["x"] - a["x"]), a["y"] + t * (b["y"] - a["y"])
        hits.append((px - point["x"]) * direction["x"] + (py - point["y"]) * direction["y"])
    hits.sort()
    return [(hits[k], hits[k + 1]) for k in range(0, len(hits) - 1, 2) if hits[k + 1] - hits[k] > 1e-6]


def slab_region_pieces(slab, polygon, profile):
    """Where each region of a stacked slab profile is laid on the slab.

    Returns {axis, span, x_min, pieces, warnings}. Each piece {layer, material_id, function, strip, start, end,
    section} is the region's section swept straight from `start` to `end` (points {x, y, z} on the region's strip edge
    at the origin face's z). section x is profile x (along `axis` from `start`), section y the height above the origin
    face (down * depth), so the solid is { start + s*span + x*axis + y*up }."""
    layers = stacked_slab_layers(slab, profile)
    axis = slab_profile_axis(slab)
    span = {"x": -axis["y"], "y": axis["x"]}
    warnings, pieces = [], []
    if not layers["regions"] or len(polygon) < 3:
        return {"axis": axis, "span": span, "x_min": 0.0, "pieces": pieces, "warnings": warnings}
    proj = [p["x"] * axis["x"] + p["y"] * axis["y"] for p in polygon]
    x_min, x_max = min(proj), max(proj)
    has_width = (profile.get("width") or 0) > 0
    width = profile["width"] if has_width else 1.0
    truncated = False
    for r in layers["regions"]:
        xs = [v["x"] for v in r["vertices"]]
        rx0, rx1 = min(xs), max(xs)
        mid = (rx0 + rx1) / 2
        section = [{"x": v["x"], "y": layers["down"] * v["y"]} for v in r["vertices"]]
        k = 0
        while x_min + k * width + rx0 < x_max - EPS:
            if k > 0 and not has_width:
                break
            strip_x = x_min + k * width
            along = strip_x + mid
            # a point on the region's middle line, then the outline's crossings along the span
            pt = {"x": along * axis["x"], "y": along * axis["y"]}
            for s0, s1 in line_intervals(polygon, pt, span):
                if len(pieces) >= MAX_SLAB_REGION_PIECES:
                    truncated = True
                    break
                base = lambda s, sx=strip_x: {"x": sx * axis["x"] + s * span["x"], "y": sx * axis["y"] + s * span["y"],
                                              "z": layers["origin_z"]}
                pieces.append({"layer": r["layer"], "material_id": r["material_id"], "function": r["function"], "strip": k,
                               "start": base(s0), "end": base(s1), "section": section})
            if truncated:
                break
            k += 1
        if truncated:
            break
    if truncated:
        warnings.append(f'Slab "{slab.get("id")}": more than {MAX_SLAB_REGION_PIECES} region pieces; the rest are left out')
    return {"axis": axis, "span": span, "x_min": x_min, "pieces": pieces, "warnings": warnings}


# ── IFC body (the Python exporter) ───────────────────────────────────────────

def _unique(name, used):
    out, n = name, 2
    while out in used:
        out, n = f"{name} ({n})", n + 1
    used.add(out)
    return out


def sloped_solids(ifc, faces, z, depth):
    """One IfcExtrudedAreaSolid per face of a roof slab with edge slopes (#338; roof_slopes.roof_faces): the face drawn
    in its own tilted plane, `z` above the entity's origin at the eaves, and extruded straight down by `depth`."""
    real = lambda kind, attribute, c: ifc.create_entity(kind, **{attribute: [float(v) + 0.0 for v in c]})
    point = lambda c: real("IfcCartesianPoint", "Coordinates", c)
    direction = lambda c: real("IfcDirection", "DirectionRatios", c)
    solids = []
    for face in faces:
        pts = [np.array([p["x"], p["y"], p["rise"] + z]) for p in face["poly"]]
        # Newell's normal: it points up, as the face runs counter-clockwise in plan
        normal = sum(np.cross(a - pts[0], b - pts[0]) for a, b in zip(pts, pts[1:]))
        normal = normal / np.linalg.norm(normal)
        x_axis = np.cross([0.0, 0.0, 1.0], normal)   # level, along the eaves
        x_axis = x_axis / np.linalg.norm(x_axis)
        y_axis = np.cross(normal, x_axis)
        ring = [point(((p - pts[0]) @ x_axis, (p - pts[0]) @ y_axis)) for p in pts]
        outline = ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA",
                                    OuterCurve=ifc.create_entity("IfcPolyline", Points=ring + [ring[0]]))
        position = ifc.create_entity("IfcAxis2Placement3D", Location=point(pts[0]), Axis=direction(normal),
                                     RefDirection=direction(x_axis))
        solids.append(ifc.create_entity("IfcExtrudedAreaSolid", SweptArea=outline, Position=position,
                                        ExtrudedDirection=direction((0.0, -y_axis[2], -normal[2])), Depth=float(depth)))
    return solids


def assign_stacked_slab_body(ifc, entity, context, slab, path_data, profile, mat_by_id, material_name, category_of,
                             faces=None):
    """The Body of a slab laid up from a stacked slab profile, on an entity already placed at (0, 0, elevation_m):
    one IfcExtrudedAreaSolid per band (the outline extruded down from the band's upper face by its thickness) and one
    per region piece (the region's section as an IfcArbitraryClosedProfileDef, its x along the profile axis and y up,
    extruded along the span from the piece's start to its end).

    Materials, as walls and sections: a profile of bands only takes an IfcMaterialLayerSetUsage across the slab
    (AXIS3, stacking from the origin face: down from the top on a top-face profile, up from the underside on a
    bottom-face one). A profile with regions takes an IfcMaterialConstituentSet, one constituent per layer, each tied
    to its solids by an IfcShapeAspect of the same name (the IFC4 way to say which part of the body is which material).

    On a roof slab with edge slopes (#338), `faces` are its roof faces: each band is a solid per face at its vertical
    depth, and the region layers, which cannot be laid on a slope, are left out with a warning.

    `material_name(material_id)` gives an IfcMaterial's name; `category_of(layer)` a layer's Category (or None).
    Returns False, writing nothing, when the profile gives no solid (the caller then exports the plain slab)."""
    elevation = slab.get("elevation_m") or 0.0
    polygon = slab_polygon(path_data)
    layers = stacked_slab_layers(slab, profile)
    if faces and layers["regions"]:
        print(f'  Warning: slab {slab.get("id")}: the region layers of its profile cannot be laid on a slope; left out')
    result = {"pieces": [], "warnings": []} if faces else slab_region_pieces(slab, polygon, profile)
    for warning in result["warnings"]:
        print(f"  Warning: {warning}")
    if len(polygon) < 3 or not (layers["bands"] or result["pieces"]):
        return False

    point = lambda c: ifc.create_entity("IfcCartesianPoint", Coordinates=[float(v) for v in c])
    direction = lambda c: ifc.create_entity("IfcDirection", DirectionRatios=[float(v) for v in c])
    down = direction([0.0, 0.0, -1.0])
    by_layer = {}   # assembly index -> [items]

    ring = [point((p["x"], p["y"])) for p in polygon]
    outline = ifc.create_entity("IfcArbitraryClosedProfileDef", ProfileType="AREA",
                                OuterCurve=ifc.create_entity("IfcPolyline", Points=ring + [ring[0]]))
    for band in layers["bands"]:
        za, zb = depth_to_z(layers, band["d0"]), depth_to_z(layers, band["d1"])
        if faces:
            by_layer[band["layer"]] = sloped_solids(ifc, faces, max(za, zb) - elevation, abs(zb - za))
            continue
        position = ifc.create_entity("IfcAxis2Placement3D", Location=point((0.0, 0.0, max(za, zb) - elevation)))
        by_layer.setdefault(band["layer"], []).append(ifc.create_entity(
            "IfcExtrudedAreaSolid", SweptArea=outline, Position=position, ExtrudedDirection=down, Depth=abs(zb - za)))

    # the piece's frame: local X along the axis, local Z against the span, so local Y (Z x X) is up and the section
    # stands as drawn; extruding along local -Z runs it along the span
    if result["pieces"]:
        axis, span = result["axis"], result["span"]
        against_span = direction((-span["x"], -span["y"], 0.0))
        along_axis = direction((axis["x"], axis["y"], 0.0))
    sections = {}
    for piece in result["pieces"]:
        if piece["layer"] not in sections:
            pts = [point((v["x"], v["y"])) for v in piece["section"]]
            name = profile["assembly"][piece["layer"]].get("name")
            sections[piece["layer"]] = ifc.create_entity(
                "IfcArbitraryClosedProfileDef", ProfileType="AREA", ProfileName=name,
                OuterCurve=ifc.create_entity("IfcPolyline", Points=pts + [pts[0]]))
        s, e = piece["start"], piece["end"]
        length = math.hypot(e["x"] - s["x"], e["y"] - s["y"])
        position = ifc.create_entity("IfcAxis2Placement3D", Location=point((s["x"], s["y"], s["z"] - elevation)),
                                     Axis=against_span, RefDirection=along_axis)
        by_layer.setdefault(piece["layer"], []).append(ifc.create_entity(
            "IfcExtrudedAreaSolid", SweptArea=sections[piece["layer"]], Position=position, ExtrudedDirection=down,
            Depth=length))

    items = [item for i in sorted(by_layer) for item in by_layer[i]]
    rep = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                            RepresentationType="SweptSolid", Items=items)
    shape = ifc.create_entity("IfcProductDefinitionShape", Representations=[rep])
    entity.Representation = shape

    materials = {}

    def material(mid):
        if mid not in materials:
            materials[mid] = note_material(mid, ifc.create_entity("IfcMaterial", Name=material_name(mid)))
        return materials[mid]

    assembly = profile["assembly"]
    if not result["pieces"]:
        made = []
        for band in layers["bands"]:
            layer = assembly[band["layer"]]
            entry = ifc.create_entity("IfcMaterialLayer", Material=material(band["material_id"]),
                                      LayerThickness=band["d1"] - band["d0"], Name=layer.get("name"))
            category = category_of(layer)
            if category:
                entry.Category = category
            made.append(entry)
        layer_set = ifc.create_entity("IfcMaterialLayerSet", MaterialLayers=made,
                                      LayerSetName=profile.get("description") or profile.get("id"))
        relating = ifc.create_entity("IfcMaterialLayerSetUsage", ForLayerSet=layer_set, LayerSetDirection="AXIS3",
                                     DirectionSense="NEGATIVE" if layers["down"] < 0 else "POSITIVE",
                                     OffsetFromReferenceLine=float(layers["origin_z"] - elevation))
    else:
        used, constituents = set(), []
        for i in sorted(by_layer):
            layer = assembly[i]
            name = _unique(layer.get("name") or f"Layer {i + 1}", used)
            constituent = ifc.create_entity("IfcMaterialConstituent", Name=name, Material=material(layer.get("material_id")))
            category = category_of(layer)
            if category:
                constituent.Category = category
            constituents.append(constituent)
            part = ifc.create_entity("IfcShapeRepresentation", ContextOfItems=context, RepresentationIdentifier="Body",
                                     RepresentationType="SweptSolid", Items=by_layer[i])
            ifc.create_entity("IfcShapeAspect", ShapeRepresentations=[part], Name=name, ProductDefinitional=True,
                              PartOfProductDefinitionShape=shape)
        relating = ifc.create_entity("IfcMaterialConstituentSet", Name=profile.get("name") or profile.get("id"),
                                     MaterialConstituents=constituents)
    ifc.create_entity("IfcRelAssociatesMaterial", GlobalId=ifcopenshell.guid.new(), RelatedObjects=[entity],
                      RelatingMaterial=relating)
    return True
