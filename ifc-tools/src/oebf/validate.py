"""
validate.py — check an OEBF bundle against the schemas it carries and the
cross-references JSON Schema cannot express.

This is the "LLM validates its own edits before submission" tool from the
format design (section 2.10): run it after changing files in a bundle.

    oebf validate path/to/project.oebf

Returns a list of Problem(code, path, message, pointer, hint, severity); empty means the bundle is sound.
Severity and hint come from validation-codes.json (a copy of spec/validation-codes.json).
"""

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path

import jsonschema

from .grid_axis import axes_problem
from .roof_slopes import has_edge_slopes, roof_faces
from .spaces import SpacePlan, space_walls

# Folder -> key in model.json that lists its entities (None: not listed in the model).
ENTITY_FOLDERS = {
    "paths": None, "profiles": None, "symbols": None, "groups": None,
    "elements": "elements", "slabs": "slabs", "junctions": "junctions", "arrays": "arrays",
    "grids": "grids", "openings": "openings", "objects": "objects", "details": "details", "spaces": "spaces",
}

KIND_BY_IFC = {
    "IfcWall": "wall", "IfcWallStandardCase": "wall", "IfcSlab": "slab",
    "IfcBeam": "beam", "IfcColumn": "column", "IfcRoof": "roof",
}


# The base every schema id starts with. Bundles written before it use oebf://schema/0.1/<name>.
SCHEMA_BASE = "https://al4st41r.github.io/OpenEditableBimFormat/schema/"
_LEGACY_ID = re.compile(r"oebf://schema/([^/]+)/([^/]+)")


def schema_id(value):
    """A schema id in its https form. A legacy oebf://schema/<version>/<name> id is converted; anything else
    is returned unchanged."""
    m = _LEGACY_ID.fullmatch(value) if isinstance(value, str) else None
    return f"{SCHEMA_BASE}{m[1]}/{m[2]}.schema.json" if m else value


def _default_id(name: str) -> str:
    return f"{SCHEMA_BASE}0.1/{name}.schema.json"


def _load_catalogue() -> dict:
    return json.loads((Path(__file__).parent / "validation-codes.json").read_text())["codes"]


CATALOGUE = _load_catalogue()


def _pointer(*tokens) -> str:
    """An RFC 6901 JSON pointer from tokens; ~ becomes ~0 and / becomes ~1."""
    return "".join("/" + str(t).replace("~", "~0").replace("/", "~1") for t in tokens)


@dataclass(frozen=True)
class Problem:
    code: str
    path: str
    message: str
    pointer: str = ""     # JSON pointer into the file at path; "" is the whole file
    hint: str = ""        # filled from the catalogue when not given
    severity: str = ""    # "error" or "warning"; filled from the catalogue when not given

    def __post_init__(self):
        entry = CATALOGUE.get(self.code, {})
        if not self.hint:
            object.__setattr__(self, "hint", entry.get("hint", ""))
        if not self.severity:
            object.__setattr__(self, "severity", entry.get("severity", "error"))

    def to_dict(self) -> dict:
        return {"code": self.code, "path": self.path, "pointer": self.pointer, "message": self.message,
                "hint": self.hint, "severity": self.severity}

    def __str__(self):
        sep = f"#{self.pointer}" if self.pointer else ""
        return f"{self.code:<20} {self.path}{sep}: {self.message}"


def has_errors(problems) -> bool:
    return any(p.severity == "error" for p in problems)


def _load(path: Path):
    return json.loads(path.read_text())


def _storey_ids(node) -> set:
    out = set()
    if isinstance(node, dict):
        if node.get("type") == "Storey" and "id" in node:
            out.add(node["id"])
        for child in node.get("children", []):
            out |= _storey_ids(child)
    return out


# Hierarchy node types and group IFC classes of a spatial container a group may sit in (#326)
_CONTAINER_NODES = ("Site", "Building", "Facility", "FacilityPart")


def _container_ids(node) -> set:
    out = set()
    if isinstance(node, dict):
        if node.get("type") in _CONTAINER_NODES and "id" in node:
            out.add(node["id"])
        for child in node.get("children", []) or ():
            out |= _container_ids(child)
    return out


def _is_container_class(ifc_class) -> bool:
    if ifc_class in ("IfcSite", "IfcBuilding"):
        return True
    from .ifc_attributes import facility_kind
    return facility_kind(ifc_class) is not None


def _out_of_range(value, spec) -> bool:
    return ("min" in spec and value < spec["min"]) or ("max" in spec and value > spec["max"])


def _check_region_repeat(region, ri, rel, add):
    """A repeated unit must fit inside its pitch, and a stated depth must match the drawn unit (numeric vertices only)."""
    base = _pointer("geometry", "regions", ri)
    verts = region.get("vertices", [])
    if not all(isinstance(v.get(a), (int, float)) for v in verts for a in ("x", "y")) or not verts:
        return
    size = {a: max(v[a] for v in verts) - min(v[a] for v in verts) for a in ("x", "y")}
    for axis in ("x", "y"):
        pitch, count = region.get(f"repeat_{axis}_m"), region.get(f"count_{axis}", 1)
        if pitch is None and f"count_{axis}" in region:
            add("repeat-pitch-missing", rel, f"region {ri}: count_{axis} needs repeat_{axis}_m", f"{base}/count_{axis}")
        elif pitch is not None and count > 1 and pitch < size[axis] - 1e-9:
            add("repeat-overlap", rel, f"region {ri}: repeat_{axis}_m ({pitch}) is smaller than the unit ({round(size[axis], 4)} m), so the units overlap", f"{base}/repeat_{axis}_m")
    axis = "x" if "repeat_x_m" in region else "y" if "repeat_y_m" in region else None
    if axis and "depth_m" in region and abs(size[axis] - region["depth_m"]) > 0.001:
        add("repeat-depth-mismatch", rel, f"region {ri}: depth_m ({region['depth_m']}) does not match the drawn unit size along {axis} ({round(size[axis], 4)} m)", f"{base}/depth_m")


LAYER_REPEAT_FIELDS = ("depth_m", "repeat_x_m", "repeat_y_m", "offset_x_m", "offset_y_m")


def _check_layer_repeat(layer, li, rel, add):
    """A profile region layer's repeat: the pitch along the run must be at least the unit's length (depth_m) and the
    pitch of the rows at least the unit's height, or neighbouring units overlap."""
    name = f'layer {layer.get("layer")}'
    base = f"/assembly/{li}"
    fields = [k for k in LAYER_REPEAT_FIELDS if k in layer]
    if not fields:
        return
    if layer.get("type") != "region":
        add("layer-repeat-band", rel, f"{name}: {', '.join(fields)} only apply to a region layer (type region); a band layer ignores them", base)
        return
    depth, pitch = layer.get("depth_m"), layer.get("repeat_x_m")
    if (depth is None) != (pitch is None):
        add("layer-repeat-incomplete", rel, f"{name}: units along the run need both depth_m (the unit's length) and repeat_x_m (the pitch)",
            f"{base}/repeat_x_m" if depth is not None else f"{base}/depth_m")
    elif depth is not None and pitch < depth - 1e-9:
        add("layer-repeat-overlap", rel, f"{name}: repeat_x_m ({pitch}) is smaller than the unit's length depth_m ({depth}), so the units overlap", f"{base}/repeat_x_m")
    rows = layer.get("repeat_y_m")
    ys = [v.get("y") for v in layer.get("vertices", [])]
    if rows is not None and ys and all(isinstance(y, (int, float)) for y in ys):
        height = max(ys) - min(ys)
        if rows < height - 1e-9:
            add("layer-repeat-overlap", rel, f"{name}: repeat_y_m ({rows}) is smaller than the unit's height ({round(height, 4)} m), so the rows overlap", f"{base}/repeat_y_m")


def _check_georeference(georef, add):
    """A map_conversion needs an x direction and a named projected_crs; wrongly typed values are not judged here."""
    conv = georef.get("map_conversion") if isinstance(georef, dict) else None
    if not isinstance(conv, dict):
        return
    axis = [conv.get("x_axis_abscissa", 1), conv.get("x_axis_ordinate", 0)]
    if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in axis) and math.hypot(*axis) == 0:
        add("georeference-axis-zero", "model.json", "map_conversion's x axis (x_axis_abscissa, x_axis_ordinate) has zero length, so there is no x direction",
            "/georeference/map_conversion")
    crs = georef.get("projected_crs", {})
    if isinstance(crs, dict) and crs.get("name", "") == "":
        add("georeference-no-crs", "model.json", "georeference has a map_conversion but no projected_crs name, so IFC export leaves the conversion out",
            "/georeference")


def validate_bundle(bundle_dir) -> list:
    bundle = Path(bundle_dir)
    problems: list[Problem] = []

    def add(code, path, message, pointer=""):
        problems.append(Problem(code, str(path), message, pointer))

    # ── required top-level files ──
    docs = {}
    for name in ("manifest.json", "model.json"):
        try:
            docs[name] = _load(bundle / name)
        except FileNotFoundError:
            add("missing-file", name, "required file is missing")
        except json.JSONDecodeError as exc:
            add("json-invalid", name, str(exc))
    if "model.json" not in docs:
        return problems
    model = docs["model.json"]
    _check_georeference(model.get("georeference"), add)

    # ── schemas the bundle carries ──
    schemas = {}
    schema_dir = bundle / "schema"
    if schema_dir.is_dir():
        for f in schema_dir.glob("*.schema.json"):
            s = _load(f)
            schemas[schema_id(s.get("$id"))] = s
    if not schemas:
        add("schemas-missing", "schema/", "the bundle has no schema/ folder, so files cannot be checked against their schemas")

    def check_schema(rel, doc, sid):
        schema = schemas.get(schema_id(sid))
        if schema is None:
            if schemas:
                add("schema-unknown", rel, f'no schema "{sid}" in this bundle', "/$schema")
            return
        cls = jsonschema.validators.validator_for(schema)
        for err in list(cls(schema).iter_errors(doc))[:5]:
            where = "/".join(str(p) for p in err.absolute_path) or "(root)"
            add("schema", rel, f"{where}: {err.message}", _pointer(*err.absolute_path))

    if "manifest.json" in docs and _default_id("manifest") in schemas:
        check_schema("manifest.json", docs["manifest.json"], _default_id("manifest"))

    # ── entities ──
    entities: dict[str, dict] = {folder: {} for folder in ENTITY_FOLDERS}
    payloads: dict[str, set] = {folder: set() for folder in ENTITY_FOLDERS}
    for folder in ENTITY_FOLDERS:
        d = bundle / folder
        if not d.is_dir():
            continue
        for f in sorted(d.glob("*.json")):
            rel = f"{folder}/{f.name}"
            try:
                doc = _load(f)
            except json.JSONDecodeError as exc:
                add("json-invalid", rel, str(exc))
                continue
            sid = doc.get("$schema") if isinstance(doc, dict) else None
            if not str(schema_id(sid)).startswith(SCHEMA_BASE):
                add("schema-field", rel, 'missing "$schema" (expected an OEBF schema id)', "/$schema")
            else:
                check_schema(rel, doc, sid)
            if doc.get("id") != f.stem:
                add("id-filename", rel, f'id "{doc.get("id")}" does not match the file name "{f.stem}"', "/id")
            if doc.get("type") == "JunctionGeometry":
                payloads[folder].add(f.stem)       # geometry payload, not a registered entity
            entities[folder][f.stem] = doc

    materials = {}
    try:
        lib = _load(bundle / "materials" / "library.json")
        if _default_id("materials") in schemas:
            check_schema("materials/library.json", lib, _default_id("materials"))
        materials = {m["id"]: m for m in lib.get("materials", [])}
    except FileNotFoundError:
        add("missing-file", "materials/library.json", "materials library is missing")
    except json.JSONDecodeError as exc:
        add("json-invalid", "materials/library.json", str(exc))

    # ── ifc/mapping.json (optional) ──
    try:
        mapping = _load(bundle / "ifc" / "mapping.json")
    except FileNotFoundError:
        mapping = None
    except json.JSONDecodeError as exc:
        add("json-invalid", "ifc/mapping.json", str(exc))
        mapping = None
    if isinstance(mapping, dict):
        check_schema("ifc/mapping.json", mapping, _default_id("ifc-mapping"))
        for mid in sorted(mapping.get("materials", {})):
            if materials and mid not in materials:
                add("material-missing", "ifc/mapping.json", f'mapped material "{mid}" is not in the materials library', _pointer("materials", mid))

    # ── model.json registration ──
    for folder, key in ENTITY_FOLDERS.items():
        if key is None:
            continue
        listing = model.get(key, [])
        listed = set(listing)
        files = set(entities[folder]) - payloads[folder]
        for missing in sorted(listed - files):
            add("missing-file", "model.json", f'{key} lists "{missing}" but {folder}/{missing}.json does not exist',
                _pointer(key, listing.index(missing)))
        for extra in sorted(files - listed):
            add("unlisted-file", f"{folder}/{extra}.json", f'not listed in model.json "{key}"')

    # Assembly groups (#324): every id model.json lists has a file
    listing = model.get("groups", [])
    if isinstance(listing, list):
        for gid in listing:
            if gid not in entities["groups"]:
                add("missing-file", "model.json", f'groups lists "{gid}" but groups/{gid}.json does not exist',
                    _pointer("groups", listing.index(gid)))

    # Levels: storeys in the hierarchy, plus storey groups (bundles made in the editor have no hierarchy).
    storeys = _storey_ids(model.get("hierarchy")) | {
        gid for gid, g in entities["groups"].items()
        if g.get("ifc_type") == "IfcBuildingStorey" and isinstance(g.get("z_m", g.get("elevation_m")), (int, float))
    }
    paths, profiles, elements = entities["paths"], entities["profiles"], entities["elements"]
    grids, details = entities["grids"], entities["details"]

    # ── profiles, elements, slabs ──
    for pid, p in profiles.items():
        for li, layer in enumerate(p.get("assembly", [])):
            _check_layer_repeat(layer, li, f"profiles/{pid}.json", add)
            mid = layer.get("material_id")
            if mid and materials and mid not in materials:
                add("material-missing", f"profiles/{pid}.json", f'layer material "{mid}" is not in the materials library', f"/assembly/{li}/material_id")
            jid = layer.get("joint_material_id")
            if jid and materials and jid not in materials:
                add("material-missing", f"profiles/{pid}.json", f'layer joint material "{jid}" is not in the materials library', f"/assembly/{li}/joint_material_id")
    for eid, e in elements.items():
        if e.get("path_id") not in paths:
            add("path-missing", f"elements/{eid}.json", f'path "{e.get("path_id")}" does not exist', "/path_id")
        if e.get("profile_id") not in profiles:
            add("profile-missing", f"elements/{eid}.json", f'profile "{e.get("profile_id")}" does not exist', "/profile_id")
        ta = e.get("top_attach")
        if isinstance(ta, str) and ta:
            if ta == eid:
                add("top-attach-missing", f"elements/{eid}.json", "top_attach names the element itself", "/top_attach")
            elif ta not in entities["slabs"] and ta not in elements:
                add("top-attach-missing", f"elements/{eid}.json", f'top_attach "{ta}" is neither a slab nor an element of the bundle', "/top_attach")
    for sid, s in entities["slabs"].items():
        if s.get("boundary_path_id") not in paths:
            add("path-missing", f"slabs/{sid}.json", f'boundary path "{s.get("boundary_path_id")}" does not exist', "/boundary_path_id")
        elif has_edge_slopes(s):
            try:
                error = roof_faces(s, paths[s["boundary_path_id"]]).get("error")
            except (AttributeError, KeyError, TypeError, ValueError):
                error = None   # a malformed path: the schema check reports it
            if error:
                add("edge-slopes-invalid", f"slabs/{sid}.json", f"edge slopes give no roof: {error}", "/edge_slopes_deg")
        if materials and s.get("material_id") not in materials:
            add("material-missing", f"slabs/{sid}.json", f'material "{s.get("material_id")}" is not in the materials library', "/material_id")
        if s.get("profile_id") is not None:
            sp = profiles.get(s["profile_id"])
            if sp is None:
                add("profile-missing", f"slabs/{sid}.json", f'profile "{s["profile_id"]}" does not exist', "/profile_id")
            elif sp.get("profile_type") != "slab" or sp.get("alignment") not in ("top-face", "bottom-face"):
                add("slab-profile-invalid", f"slabs/{sid}.json",
                    f'profile "{s["profile_id"]}" is not a slab profile aligned to a face (top-face or bottom-face)', "/profile_id")
            else:
                total = sum(l.get("thickness", 0) or 0 for l in sp.get("assembly", []) if l.get("type") != "region")
                if abs(total - (s.get("thickness_m") or 0)) > 0.001:
                    add("slab-thickness-mismatch", f"slabs/{sid}.json",
                        f'thickness_m {s.get("thickness_m")} differs from the band total {round(total, 6)} of profile "{s["profile_id"]}"', "/thickness_m")
    for aid, a in entities["arrays"].items():
        if a.get("path_id") not in paths:
            add("path-missing", f"arrays/{aid}.json", f'path "{a.get("path_id")}" does not exist', "/path_id")
        if a.get("source_id") not in {*entities["symbols"], *elements, *entities["objects"]}:
            add("source-missing", f"arrays/{aid}.json", f'source "{a.get("source_id")}" does not exist', "/source_id")
    for sid, sym in entities["symbols"].items():
        for i, part in enumerate(sym.get("parts", [])):
            if materials and part.get("material_id") and part["material_id"] not in materials:
                add("material-missing", f"symbols/{sid}.json", f'part {i + 1} uses material "{part["material_id"]}", which is not in the materials library', f"/parts/{i}/material_id")
            if part.get("shape") == "box" and "size_m" not in part:
                add("part-incomplete", f"symbols/{sid}.json", f"part {i + 1} is a box with no size_m", f"/parts/{i}/size_m")
            if part.get("shape") == "cylinder" and not (part.get("radius_m") and part.get("length_m")):
                add("part-incomplete", f"symbols/{sid}.json", f"part {i + 1} is a cylinder and needs radius_m and length_m", f"/parts/{i}")
        if sym.get("geometry_definition") == "parts" and not sym.get("parts"):
            add("part-incomplete", f"symbols/{sid}.json", 'geometry_definition is "parts" but there is no parts list', "/parts")
    for oid, o in entities["objects"].items():
        rel = f"objects/{oid}.json"
        arr = o.get("array") or {}
        if arr.get("count_along", 1) * arr.get("count_up", 1) > 500:
            add("array-too-large", rel, "an array of more than 500 instances; use a smaller grid or an Array along a path", "/array")
        if o.get("symbol_id") not in entities["symbols"]:
            add("symbol-missing", rel, f'symbol "{o.get("symbol_id")}" does not exist', "/symbol_id")
        if "position" not in o:   # a free-standing object (#316) has no host and no path
            if o.get("host_element_id") not in elements:
                add("element-missing", rel, f'host element "{o.get("host_element_id")}" does not exist', "/host_element_id")
            if o.get("path_id") not in paths:
                add("path-missing", rel, f'path "{o.get("path_id")}" does not exist', "/path_id")
        if o.get("opening_id") and o["opening_id"] not in entities["openings"]:
            add("opening-missing", rel, f'opening "{o["opening_id"]}" does not exist', "/opening_id")
    # a group may hold elements, slabs, objects and groups; a group or system also spaces and openings (#325)
    holdable = {*elements, *entities["slabs"], *entities["objects"], *entities["groups"], *entities["spaces"],
                *entities["openings"]}
    # a group's parent may be a storey or a spatial container: a site, building or facility (#326)
    containers = _container_ids(model.get("hierarchy")) | {
        gid for gid, g in entities["groups"].items() if _is_container_class(g.get("ifc_type"))}
    for gid, g in entities["groups"].items():
        parent = g.get("parent_group_id")
        if parent is not None and parent not in storeys and parent not in containers:
            add("storey-missing", f"groups/{gid}.json",
                f'parent group "{parent}" is not a storey or a site, building or facility in model.json',
                "/parent_group_id")
        for ci, child in enumerate(g.get("children", [])):
            if child not in holdable:
                add("child-missing", f"groups/{gid}.json", f'child "{child}" does not exist', f"/children/{ci}")
    for oid, o in entities["openings"].items():
        rel, host = f"openings/{oid}.json", o.get("host_element_id")
        if "boundary_path_id" in o:
            # a slab opening (#258): a closed plan outline through the host slab's depth
            if host not in entities["slabs"]:
                why = "is an element, not a slab" if host in elements else "does not exist"
                add("slab-missing", rel, f'host slab "{host}" {why}; an opening with a boundary_path_id cuts a slab', "/host_element_id")
            bp = paths.get(o["boundary_path_id"])
            if bp is None:
                add("path-missing", rel, f'boundary path "{o["boundary_path_id"]}" does not exist', "/boundary_path_id")
            elif bp.get("closed") is not True:
                add("path-not-closed", rel, f'boundary path "{o["boundary_path_id"]}" is not closed, so it gives no outline to cut', "/boundary_path_id")
            continue
        if host not in elements:
            why = " (it is a slab; a slab opening needs boundary_path_id instead of path_id)" if host in entities["slabs"] else ""
            add("element-missing", rel, f'host element "{host}" does not exist{why}', "/host_element_id")
        if o.get("path_id") not in paths:
            add("path-missing", rel, f'path "{o.get("path_id")}" does not exist', "/path_id")

    # ── spaces (#302): the storey must exist; the boundary is derived from its walls, never stored ──
    plans = {}
    for sid, sp in entities["spaces"].items():
        rel, storey_id, seed = f"spaces/{sid}.json", sp.get("storey_id"), sp.get("seed")
        if storey_id not in storeys:
            add("storey-missing", rel, f'storey "{storey_id}" is not a storey in model.json or a storey group', "/storey_id")
            continue
        if not (isinstance(seed, dict) and all(isinstance(seed.get(a), (int, float)) and not isinstance(seed.get(a), bool) for a in ("x", "y"))):
            continue      # the schema check reports it
        try:
            if storey_id not in plans:
                plans[storey_id] = SpacePlan(space_walls(model, elements, paths, profiles, entities["groups"], storey_id))
            status = plans[storey_id].derive(seed)["status"]
        except (KeyError, TypeError, ValueError, AttributeError, ZeroDivisionError):
            continue      # a wall that cannot be read is reported on the wall
        if status == "not-enclosed":
            add("space-not-enclosed", rel, f'the walls of storey "{storey_id}" do not enclose the seed ({seed["x"]}, {seed["y"]}), so the space has no boundary or area', "/seed")
        elif status == "seed-in-wall":
            add("space-seed-in-wall", rel, f'the seed ({seed["x"]}, {seed["y"]}) lies inside a wall on storey "{storey_id}"', "/seed")

    # ── details ──
    for did, d in details.items():
        rel = f"details/{did}.json"
        members = d.get("members", [])
        roles = [m.get("role") for m in members]
        for r in sorted({r for r in roles if roles.count(r) > 1}):
            second = [i for i, role in enumerate(roles) if role == r][1]
            add("role-duplicate", rel, f'role "{r}" is used more than once', f"/members/{second}")
        for mi, m in enumerate(members):
            if m.get("profile_id") not in profiles:
                add("profile-missing", rel, f'member "{m.get("role")}" uses profile "{m.get("profile_id")}", which does not exist',
                    f"/members/{mi}/profile_id")
        params = d.get("parameters", {})
        for name, spec in params.items():
            if "min" in spec and "max" in spec and spec["min"] > spec["max"]:
                add("param-min-max", rel, f'parameter "{name}": min {spec["min"]} is above max {spec["max"]}', _pointer("parameters", name))
            if "default" in spec and _out_of_range(spec["default"], spec):
                add("param-default-range", rel, f'parameter "{name}": default {spec["default"]} is outside its range', _pointer("parameters", name, "default"))
        for ri, region in enumerate(d.get("geometry", {}).get("regions", [])):
            if materials and region.get("material_id") not in materials:
                add("material-missing", rel, f'region {ri} material "{region.get("material_id")}" is not in the materials library',
                    f"/geometry/regions/{ri}/material_id")
            sf = region.get("stands_for")
            if isinstance(sf, dict) and isinstance(sf.get("profile_id"), str) and sf["profile_id"] not in profiles:
                add("profile-missing", rel, f'region {ri} stands for a layer of profile "{sf["profile_id"]}", which does not exist',
                    f"/geometry/regions/{ri}/stands_for/profile_id")
            _check_region_repeat(region, ri, rel, add)
            for vi, v in enumerate(region.get("vertices", [])):
                for axis in ("x", "y"):
                    c = v.get(axis)
                    if isinstance(c, dict) and c.get("param") not in params:
                        add("param-undeclared", rel, f'region {ri} vertex {vi} {axis} uses undeclared parameter "{c.get("param")}"',
                            f"/geometry/regions/{ri}/vertices/{vi}/{axis}/param")
        cut = d.get("cut_height_m")
        if isinstance(cut, (int, float)):
            extrusion = d.get("geometry", {}).get("extrusion_m")
            if d.get("plane", "section") != "plan":
                add("cut-height-plane", rel, "cut_height_m applies to plan details only; a section is cut on its own plane", "/cut_height_m")
            elif isinstance(extrusion, (int, float)) and cut > extrusion:
                add("cut-height-range", rel, f"cut_height_m ({cut}) is above the top of the detail (extrusion_m {extrusion}), so nothing is cut", "/cut_height_m")
        datum = d.get("datum", {})
        if datum.get("kind") == "grid_elevation" and datum.get("reference") in ("top", "bottom"):
            add("datum-combination", rel, 'datum kind "grid_elevation" only supports reference "elevation"', "/datum/reference")
        cond = d.get("condition", {})
        if "member_count" in cond and cond["member_count"] != len(members):
            add("condition-count", rel, f'condition member_count is {cond["member_count"]} but the detail has {len(members)} members', "/condition/member_count")
        if "member_kinds" in cond and sorted(cond["member_kinds"]) != sorted(m.get("kind") for m in members):
            add("condition-kinds", rel, "condition member_kinds does not match the kinds of the members", "/condition/member_kinds")

    # ── junctions ──
    for jid, j in entities["junctions"].items():
        if j.get("type") != "Junction":
            continue
        rel = f"junctions/{jid}.json"
        els = j.get("elements", [])
        for ei, eid in enumerate(els):
            # a junction may join a slab too: a wall on a slab, a floor bearing on a wall (#310)
            if eid not in elements and eid not in entities["slabs"]:
                add("element-missing", rel, f'element "{eid}" does not exist', f"/elements/{ei}")
        if not set(j.get("priority", [])) <= set(els):
            add("priority-subset", rel, "priority lists an element that is not one of the junction's elements", "/priority")

        detail_id = j.get("detail_id")
        if detail_id is not None and detail_id not in details:
            add("detail-missing", rel, f'detail "{detail_id}" does not exist', "/detail_id")
        overrides = j.get("detail_overrides", {})
        if overrides and detail_id is None:
            add("override-no-detail", rel, "detail_overrides is set but the junction has no detail_id", "/detail_overrides")
        elif overrides and detail_id in details:
            params = details[detail_id].get("parameters", {})
            for name, value in overrides.items():
                if name not in params:
                    add("override-undeclared", rel, f'override "{name}" is not a parameter of detail "{detail_id}"', _pointer("detail_overrides", name))
                elif _out_of_range(value, params[name]):
                    add("override-range", rel, f'override "{name}" = {value} is outside the range of detail "{detail_id}"', _pointer("detail_overrides", name))

        loc = j.get("location")
        if loc and isinstance(loc, dict):
            grid = grids.get(loc.get("grid_id"))
            if grid is None:
                add("location-grid", rel, f'grid "{loc.get("grid_id")}" does not exist', "/location/grid_id")
            else:
                listed, named = grid.get("axes"), loc.get("axes")
                axes = {a["id"]: a for a in (listed if isinstance(listed, list) else [])
                        if isinstance(a, dict) and isinstance(a.get("id"), str)}
                found = []
                for ai, aid in enumerate(named if isinstance(named, list) else []):
                    if not isinstance(aid, str) or aid not in axes:
                        add("location-axis", rel, f'axis "{aid}" is not in grid "{loc["grid_id"]}"', f"/location/axes/{ai}")
                    else:
                        found.append(axes[aid])
                problem = axes_problem(*found) if len(found) == 2 else None
                if problem and problem.endswith("are parallel and do not intersect"):
                    add("location-parallel", rel, f'axes "{found[0]["id"]}" and "{found[1]["id"]}" are parallel and do not intersect', "/location/axes")
                elif problem:
                    add("location-axes", rel, problem, "/location/axes")
            if loc.get("level_id") not in storeys:
                add("location-level", rel, f'level "{loc.get("level_id")}" is not a storey in model.json', "/location/level_id")

    return sorted(problems, key=lambda p: (p.path, p.code, p.pointer))
