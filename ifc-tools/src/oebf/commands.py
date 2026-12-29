"""commands.py — run the bundle command language in spec/commands.json (design section 2.10, item 10).

    oebf apply path/to/project.oebf commands.json

The commands run on a copy of the bundle. The copy is validated, and only when it has no problem the original did not
already have are the changes written back. A command that fails leaves the bundle exactly as it was.
"""

import filecmp
import json
import math
import re
import shutil
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from .rules import path_length
from .validate import validate_bundle

SLUG = re.compile(r"^[a-z0-9][a-z0-9-]*$")
CATALOGUE = Path(__file__).resolve().parents[3] / "spec" / "commands.json"


class CommandError(Exception):
    pass


@dataclass
class Result:
    applied: list = field(default_factory=list)      # one line per command that ran
    problems: list = field(default_factory=list)     # problems the commands introduced
    written: bool = False
    files: list = field(default_factory=list)        # (status, posix relpath): added / changed / deleted


def catalogue() -> dict:
    return json.loads(CATALOGUE.read_text())["commands"]


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _read(path: Path):
    return json.loads(path.read_text())


def _write(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n")


def _check_params(cmd: dict, spec: dict, index: int):
    name = cmd["command"]
    for key, p in spec["parameters"].items():
        if p.get("required") and key not in cmd:
            raise CommandError(f"command {index} ({name}): missing {key}")
    for key in cmd:
        if key != "command" and key not in spec["parameters"]:
            raise CommandError(f"command {index} ({name}): unknown parameter {key}")
    for key, value in cmd.items():
        kind = spec["parameters"].get(key, {}).get("type")
        ok = {
            "slug": isinstance(value, str) and bool(SLUG.match(value)),
            "string": isinstance(value, str),
            "boolean": isinstance(value, bool),
            "object": isinstance(value, dict),
            "number": _is_num(value),
            "point": isinstance(value, list) and len(value) in (2, 3) and all(_is_num(n) for n in value),
            "points": isinstance(value, list) and len(value) >= 2 and all(
                isinstance(p, list) and len(p) in (2, 3) and all(_is_num(n) for n in p) for p in value),
        }.get(kind, True)
        if not ok:
            raise CommandError(f"command {index} ({name}): {key} is not a valid {kind}")


# ── the commands ─────────────────────────────────────────────────────────────

def _add_path(b: Path, c: dict) -> str:
    target = b / "paths" / f"{c['id']}.json"
    if target.exists():
        raise CommandError(f"path {c['id']} already exists")
    pts = [{"x": p[0], "y": p[1], "z": p[2] if len(p) == 3 else 0.0} for p in c["points"]]
    pairs = list(zip(pts, pts[1:])) + ([(pts[-1], pts[0])] if c.get("closed") else [])
    _write(target, {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json", "id": c["id"], "type": "Path",
        **({"description": c["description"]} if "description" in c else {}),
        "closed": bool(c.get("closed", False)),
        "segments": [{"type": "line", "start": a, "end": e} for a, e in pairs],
    })
    return f"added path {c['id']} ({len(pairs)} segment{'s' if len(pairs) != 1 else ''})"


def _first_storey(node):
    if isinstance(node, dict):
        if node.get("type") == "Storey":
            return node
        for child in node.get("children", []):
            found = _first_storey(child)
            if found:
                return found
    return None


def _parent_children(b: Path, model: dict, group_id: str):
    """The children list of a storey (in the model hierarchy) or a group file, and a function that saves it."""
    def walk(node):
        if isinstance(node, dict):
            if node.get("id") == group_id and isinstance(node.get("children"), list):
                return node
            for child in node.get("children", []):
                if isinstance(child, dict) and (hit := walk(child)):
                    return hit
        return None
    node = walk(model.get("hierarchy"))
    if node is not None:
        return node["children"], lambda: _write(b / "model.json", model)
    gfile = b / "groups" / f"{group_id}.json"
    if gfile.exists():
        group = _read(gfile)
        group.setdefault("children", [])
        return group["children"], lambda: _write(gfile, group)
    raise CommandError(f"there is no storey or group called {group_id}")


def _add_element(b: Path, c: dict) -> str:
    for kind, key in (("paths", "path_id"), ("profiles", "profile_id")):
        if not (b / kind / f"{c[key]}.json").exists():
            raise CommandError(f"{key} {c[key]} does not exist")
    if (b / "elements" / f"{c['id']}.json").exists():
        raise CommandError(f"element {c['id']} already exists")
    model = _read(b / "model.json")
    parent = c.get("parent_group_id") or (_first_storey(model.get("hierarchy")) or {}).get("id")
    if not parent:
        raise CommandError("the model has no storey; give parent_group_id")
    children, save_parent = _parent_children(b, model, parent)
    _write(b / "elements" / f"{c['id']}.json", {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json", "id": c["id"], "type": "Element", "description": c["description"],
        "ifc_type": c.get("ifc_type", "IfcWall"), "path_id": c["path_id"], "profile_id": c["profile_id"],
        "sweep_mode": "perpendicular", "cap_start": "junction", "cap_end": "junction",
        "start_offset": 0.0, "end_offset": 0.0, "parent_group_id": parent,
        **({"properties": c["properties"]} if "properties" in c else {}),
    })
    children.append(c["id"])
    save_parent()
    model = _read(b / "model.json")
    model.setdefault("elements", []).append(c["id"])
    _write(b / "model.json", model)
    return f"added element {c['id']} to {parent}"


def _set_element_profile(b: Path, c: dict) -> str:
    f = b / "elements" / f"{c['element_id']}.json"
    if not f.exists():
        raise CommandError(f"element {c['element_id']} does not exist")
    if not (b / "profiles" / f"{c['profile_id']}.json").exists():
        raise CommandError(f"profile {c['profile_id']} does not exist")
    el = _read(f)
    el["profile_id"] = c["profile_id"]
    _write(f, el)
    return f"{c['element_id']} now uses {c['profile_id']}"


def _remove_element(b: Path, c: dict) -> str:
    f = b / "elements" / f"{c['element_id']}.json"
    if not f.exists():
        raise CommandError(f"element {c['element_id']} does not exist")
    f.unlink()
    model = _read(b / "model.json")
    model["elements"] = [e for e in model.get("elements", []) if e != c["element_id"]]

    def strip(node):
        if isinstance(node, dict) and isinstance(node.get("children"), list):
            node["children"] = [ch for ch in node["children"] if ch != c["element_id"]]
            for ch in node["children"]:
                strip(ch)
    strip(model.get("hierarchy"))
    _write(b / "model.json", model)
    for g in (b / "groups").glob("*.json") if (b / "groups").is_dir() else []:
        group = _read(g)
        if c["element_id"] in group.get("children", []):
            group["children"] = [ch for ch in group["children"] if ch != c["element_id"]]
            _write(g, group)
    return f"removed element {c['element_id']}"


# ── placing: add_opening, add_object and place_object ───────────────────────────

TOL = 1e-6          # m: as rules.TOL, an opening may end this far past its wall's end
ARC_STEPS = 64      # chords an arc is split into when a point is projected onto it


def _fmt(x) -> str:
    """round(x, 4) as text, a whole number without its .0 (the same text in the browser port)."""
    r = round(x, 4) + 0.0
    return str(int(r)) if r == int(r) else str(r)


def _pt(p) -> str:
    return f"({_fmt(p[0])}, {_fmt(p[1])})"


def _arc_points(s, m, e):
    """ARC_STEPS + 1 plan points along the circular arc through s, m and e, and the arc length between two of them;
    None when the three points are in line."""
    ax, ay, bx, by, cx, cy = s["x"], s["y"], m["x"], m["y"], e["x"], e["y"]
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if abs(d) < 1e-12:
        return None
    ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d
    uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d
    r = math.hypot(ax - ux, ay - uy)
    a0, a1, a2 = (math.atan2(py - uy, px - ux) for px, py in ((ax, ay), (bx, by), (cx, cy)))
    sweep = (a2 - a0) % (2 * math.pi)
    if (a1 - a0) % (2 * math.pi) > sweep:     # the mid point is on the other side: the arc runs clockwise
        sweep -= 2 * math.pi
    return [(ux + r * math.cos(a0 + sweep * i / ARC_STEPS), uy + r * math.sin(a0 + sweep * i / ARC_STEPS))
            for i in range(ARC_STEPS + 1)], r * abs(sweep) / ARC_STEPS


def _pieces(path: dict):
    """The path as plan chords [(a, b, start s, length along)], measured as rules.path_length measures a
    path_position: a segment along its straight chord, an arc along its arc, both with their rise."""
    out, acc = [], 0.0
    for seg in path.get("segments", []):
        ends = [seg.get("start"), seg.get("end")] if "start" in seg else [(seg.get("points") or [None])[0], (seg.get("points") or [None])[-1]]
        if not all(isinstance(q, dict) and _is_num(q.get("x")) and _is_num(q.get("y")) for q in ends):
            raise CommandError(f"path {path.get('id')} has a segment without a start and an end, so a point cannot be placed on it")
        s, e = ends
        mid = seg.get("mid")
        arc = _arc_points(s, mid, e) if seg.get("type") == "arc" and isinstance(mid, dict) and _is_num(mid.get("x")) and _is_num(mid.get("y")) else None
        dz = (e.get("z", 0.0) or 0.0) - (s.get("z", 0.0) or 0.0)
        if arc:
            pts, step = arc
            step = math.hypot(step, dz / (len(pts) - 1))
            for p, q in zip(pts, pts[1:]):
                out.append((p, q, acc, step))
                acc += step
        else:
            L = math.sqrt((e["x"] - s["x"]) ** 2 + (e["y"] - s["y"]) ** 2 + dz ** 2)
            out.append(((s["x"], s["y"]), (e["x"], e["y"]), acc, L))
            acc += L
    return out


def _project(path: dict, point):
    """(distance from the path in plan, distance along it, nearest plan point) for a plan point."""
    best = None
    for a, b, s0, L in _pieces(path):
        dx, dy = b[0] - a[0], b[1] - a[1]
        q = dx * dx + dy * dy
        t = 0.0 if q < 1e-18 else min(1.0, max(0.0, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / q))
        near = (a[0] + dx * t, a[1] + dy * t)
        d = math.dist(point[:2], near)
        if best is None or d < best[0] - 1e-12:
            best = (d, s0 + L * t, near)
    if best is None:
        raise CommandError(f"path {path.get('id')} has no segments")
    return best


def _point_at(path: dict, s: float):
    """The plan point at distance s along the path (clamped to its ends)."""
    pieces = _pieces(path)
    for a, b, s0, L in pieces:
        if s <= s0 + L or (a, b, s0, L) == pieces[-1]:
            t = 0.0 if L < 1e-12 else min(1.0, max(0.0, (s - s0) / L))
            return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def _wall(b: Path, host_id: str):
    """The host element, its path and the element's start and end along the path (after its offsets)."""
    f = b / "elements" / f"{host_id}.json"
    if not f.exists():
        raise CommandError(f"element {host_id} does not exist")
    host = _read(f)
    pf = b / "paths" / f"{host.get('path_id')}.json"
    if not host.get("path_id") or not pf.exists():
        raise CommandError(f"element {host_id} has no path to place on")
    path = _read(pf)
    length = path_length(path)
    if length is None:
        raise CommandError(f"path {path.get('id')} has a segment that cannot be measured")
    so = host.get("start_offset") if _is_num(host.get("start_offset")) else 0.0
    eo = host.get("end_offset") if _is_num(host.get("end_offset")) else 0.0
    return host, path, so, length - eo


def _reach(b: Path, host: dict):
    """How far from the path the wall's further face is (half its thickness for a centred profile), and a note."""
    pf = b / "profiles" / f"{host.get('profile_id')}.json"
    prof = _read(pf) if host.get("profile_id") and pf.exists() else {}
    width = prof.get("width")
    if not (_is_num(width) and width > 0):
        width = sum(l["thickness"] for l in prof.get("assembly", []) if isinstance(l, dict) and _is_num(l.get("thickness")))
    if not width > 0:
        raise CommandError(f"cannot tell how thick element {host['id']} is (profile {host.get('profile_id')} gives no width); give path_position instead of point")
    ox = (prof.get("origin") or {}).get("x")
    ox = ox if _is_num(ox) and 0 <= ox <= width else width / 2
    reach = max(ox, width - ox)
    note = f"half its {_fmt(width)} m thickness" if abs(reach - width / 2) < 1e-9 else f"its further face, the profile being {_fmt(width)} m thick"
    return reach, note


def _along(b: Path, host: dict, path: dict, point) -> float:
    """The distance along the host path of a plan point on the wall; CommandError with the nearest point if off it."""
    reach, note = _reach(b, host)
    d, s, near = _project(path, point)
    if d > reach + TOL:
        raise CommandError(
            f"point {_pt(point)} is {_fmt(d)} m from the path of element {host['id']}; it must be within {_fmt(reach)} m "
            f"({note}). The nearest point on the path is {_pt(near)}, {_fmt(s)} m along {path['id']}")
    return s


def _place_hint(path, lo, hi, what):
    return (f"{what} between {_fmt(lo)} and {_fmt(hi)} m along {path['id']}, "
            f"that is between {_pt(_point_at(path, lo))} and {_pt(_point_at(path, hi))}")


def _register(b: Path, key: str, entity_id: str):
    model = _read(b / "model.json")
    model.setdefault(key, []).append(entity_id)
    _write(b / "model.json", model)


def _add_opening(b: Path, c: dict) -> str:
    if ("path_position" in c) == ("point" in c):
        raise CommandError("give either path_position or point, not both" if "point" in c else "give path_position or point")
    for key in ("width_m", "height_m"):
        if c[key] <= 0:
            raise CommandError(f"{key} must be more than 0")
    if (b / "openings" / f"{c['id']}.json").exists():
        raise CommandError(f"opening {c['id']} already exists")
    host, path, lo, hi = _wall(b, c["host_element_id"])
    w = c["width_m"]
    if w > hi - lo + TOL:
        raise CommandError(f"an opening {_fmt(w)} m wide does not fit in element {host['id']}, which runs from "
                           f"{_fmt(lo)} to {_fmt(hi)} m along {path['id']} ({_fmt(hi - lo)} m)")
    if "point" in c:
        centre = _along(b, host, path, c["point"])
        pos = centre - w / 2
        if pos < lo - TOL or pos + w > hi + TOL:
            raise CommandError(
                f"an opening {_fmt(w)} m wide centred at {_fmt(centre)} m along {path['id']} would run from {_fmt(pos)} to "
                f"{_fmt(pos + w)} m, past the end of element {host['id']} ({_fmt(lo)} to {_fmt(hi)} m). "
                + _place_hint(path, lo + w / 2, hi - w / 2, "Centre it"))
        how = f"centred at {_pt(c['point'][:2])}"
    else:
        pos = c["path_position"]
        if pos < lo - TOL or pos + w > hi + TOL:
            raise CommandError(
                f"the opening would run from {_fmt(pos)} to {_fmt(pos + w)} m along {path['id']}, past the end of element "
                f"{host['id']} ({_fmt(lo)} to {_fmt(hi)} m); give a path_position between {_fmt(lo)} and {_fmt(hi - w)}")
        how = "by path_position"
    pos = round(pos, 6) + 0.0
    _write(b / "openings" / f"{c['id']}.json", {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json", "id": c["id"], "type": "Opening",
        **({"description": c["description"]} if "description" in c else {}),
        "host_element_id": host["id"], "path_id": path["id"], "path_position": pos,
        "width_m": w, "height_m": c["height_m"], "sill_height_m": c.get("sill_height_m", 0.0),
        "ifc_type": c.get("ifc_type", "IfcOpeningElement"),
    })
    _register(b, "openings", c["id"])
    return f"added opening {c['id']} in {host['id']} at {_fmt(pos)} m along {path['id']} ({how})"


def _add_object(b: Path, c: dict) -> str:
    placed = [k for k in ("opening_id", "path_position", "point") if k in c]
    if len(placed) != 1:
        raise CommandError("give one of opening_id, path_position or point" if not placed else
                           f"give only one of opening_id, path_position or point (got {', '.join(placed)})")
    symbol = _new_object_symbol(b, c)
    host, path, lo, hi = _wall(b, c["host_element_id"])
    if "opening_id" in c:
        of = b / "openings" / f"{c['opening_id']}.json"
        if not of.exists():
            raise CommandError(f"opening {c['opening_id']} does not exist")
        o = _read(of)
        if o.get("host_element_id") != host["id"]:
            raise CommandError(f"opening {c['opening_id']} is in {o.get('host_element_id')}, not {host['id']}")
        if not (_is_num(o.get("path_position")) and _is_num(o.get("width_m"))):
            raise CommandError(f"opening {c['opening_id']} has no path_position and width_m to centre on")
        centre = o["path_position"] + o["width_m"] / 2
        how = f"in {c['opening_id']}"
    else:
        if "point" in c:
            centre = _along(b, host, path, c["point"])
            how = f"at {_pt(c['point'][:2])}"
        else:
            centre = c["path_position"]
            how = "by path_position"
        if centre < lo - TOL or centre > hi + TOL:
            raise CommandError(f"{_fmt(centre)} m along {path['id']} is past the end of element {host['id']} "
                               f"({_fmt(lo)} to {_fmt(hi)} m). " + _place_hint(path, lo, hi, "Place it"))
    centre = round(centre, 6) + 0.0
    parent, children, save_parent = _object_parent(b, c, _read(b / "model.json"), host.get("parent_group_id"))
    _write_object(b, c, symbol, parent, children, save_parent,
                  {"host_element_id": host["id"], "path_id": path["id"], "path_position": centre,
                   **({"opening_id": c["opening_id"]} if "opening_id" in c else {})},
                  {"base_height_m": c["base_height_m"]} if "base_height_m" in c else {})
    return f"added object {c['id']} to {parent}, {how}, centred at {_fmt(centre)} m along {path['id']}"


def _new_object_symbol(b: Path, c: dict) -> dict:
    """The symbol of an object about to be added: its id must be free and the symbol must exist."""
    if (b / "objects" / f"{c['id']}.json").exists():
        raise CommandError(f"object {c['id']} already exists")
    sf = b / "symbols" / f"{c['symbol_id']}.json"
    if not sf.exists():
        raise CommandError(f"symbol {c['symbol_id']} does not exist")
    return _read(sf)


def _object_parent(b: Path, c: dict, model: dict, host_parent=None):
    """The storey or group a new object goes in, its children list and the function that saves it."""
    parent = c.get("parent_group_id") or host_parent or (_first_storey(model.get("hierarchy")) or {}).get("id")
    if not parent:
        raise CommandError("the model has no storey; give parent_group_id")
    return (parent, *_parent_children(b, model, parent))


def _write_object(b: Path, c: dict, symbol: dict, parent: str, children: list, save_parent, placement: dict, tail: dict):
    """Write the object file and list it in its parent and in model.json."""
    _write(b / "objects" / f"{c['id']}.json", {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json", "id": c["id"], "type": "Object",
        **({"description": c["description"]} if "description" in c else {}),
        "ifc_type": c.get("ifc_type") or symbol.get("ifc_type") or "IfcBuildingElementProxy",
        "symbol_id": c["symbol_id"], **placement,
        "parameter_overrides": c.get("parameter_overrides", {}), "parent_group_id": parent,
        **tail,
        **({"properties": c["properties"]} if "properties" in c else {}),
    })
    children.append(c["id"])
    save_parent()
    _register(b, "objects", c["id"])


def _storey_level(b: Path, model: dict, group_id: str):
    """The level of a storey in metres: elevation in the model hierarchy, else z_m (or elevation_m) of a storey group
    file. None when group_id is not a storey with a level."""
    def walk(node):
        if isinstance(node, dict):
            if node.get("id") == group_id:
                return node
            for child in node.get("children", []):
                if (hit := walk(child)) is not None:
                    return hit
        return None
    node = walk(model.get("hierarchy"))
    if node is not None:
        levels = [node.get("elevation")] if node.get("type") == "Storey" else []
    else:
        gfile = b / "groups" / f"{group_id}.json"
        group = _read(gfile) if gfile.exists() else {}
        levels = [group.get("z_m"), group.get("elevation_m")] if group.get("ifc_type") == "IfcBuildingStorey" else []
    return next((z for z in levels if _is_num(z)), None)


def _rotation(deg) -> float:
    """deg turned into [0, 360) and rounded to 6 decimals (the same result as aiCommands.js)."""
    r = math.fmod(deg, 360.0)
    if r < 0:
        r += 360.0
    r = round(r, 6) + 0.0
    return 0.0 if r >= 360.0 else r


def _place_object(b: Path, c: dict) -> str:
    if ("host_element_id" in c) == ("position" in c):
        raise CommandError("give either host_element_id or position, not both" if "position" in c else
                           "give host_element_id (on a wall) or position (free-standing)")
    if "host_element_id" in c:
        if "rotation_deg" in c:
            raise CommandError("rotation_deg cannot be used with host_element_id: a hosted object follows its wall")
        return _add_object(b, c)
    hosted = [k for k in ("opening_id", "path_position", "point", "base_height_m") if k in c]
    if hosted:
        raise CommandError(f"{', '.join(hosted)} cannot be used with position: a free-standing object has no host wall")
    symbol = _new_object_symbol(b, c)
    model = _read(b / "model.json")
    parent, children, save_parent = _object_parent(b, c, model)
    xyz = list(c["position"])
    if len(xyz) == 2:
        level = _storey_level(b, model, parent)
        if level is None:
            raise CommandError(f"{parent} is not a storey with a level; give position as [x, y, z]")
        xyz.append(level)
    x, y, z = (round(v, 6) + 0.0 for v in xyz)
    turn = _rotation(c.get("rotation_deg", 0.0))
    _write_object(b, c, symbol, parent, children, save_parent,
                  {"position": {"x": x, "y": y, "z": z}, **({"rotation_deg": turn} if turn else {})}, {})
    turned = f", turned {_fmt(turn)}°" if turn else ""
    return f"added object {c['id']} to {parent}, free-standing at ({_fmt(x)}, {_fmt(y)}, {_fmt(z)}){turned}"


HANDLERS = {"add_path": _add_path, "add_element": _add_element,
            "set_element_profile": _set_element_profile, "remove_element": _remove_element,
            "add_opening": _add_opening, "add_object": _add_object,
            "place_object": _place_object}


# ── applying ─────────────────────────────────────────────────────────────────

def _sync_back(src: Path, dst: Path):
    """Make dst match src: copy new and changed files, delete the ones src no longer has."""
    for f in src.rglob("*"):
        if f.is_file():
            rel = f.relative_to(src)
            if not (dst / rel).exists() or not filecmp.cmp(f, dst / rel, shallow=False):
                (dst / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(f, dst / rel)
    for f in dst.rglob("*"):
        if f.is_file() and not (src / f.relative_to(dst)).exists():
            f.unlink()


def _diff_files(src: Path, dst: Path) -> list:
    """The files _sync_back would add, change or delete, as sorted (status, relpath) pairs."""
    out = []
    for f in src.rglob("*"):
        if f.is_file():
            rel = f.relative_to(src)
            if not (dst / rel).exists():
                out.append(("added", rel.as_posix()))
            elif not filecmp.cmp(f, dst / rel, shallow=False):
                out.append(("changed", rel.as_posix()))
    for f in dst.rglob("*"):
        if f.is_file() and not (src / f.relative_to(dst)).exists():
            out.append(("deleted", f.relative_to(dst).as_posix()))
    return sorted(out, key=lambda t: (t[1], t[0]))


def apply_commands(bundle_dir, doc, dry_run: bool = False) -> Result:
    """Run a command document ({"commands": [...]} or a bare list) on a bundle. Raises CommandError, writing nothing."""
    bundle = Path(bundle_dir)
    commands = doc["commands"] if isinstance(doc, dict) else doc
    if not isinstance(commands, list) or not commands:
        raise CommandError('expected {"commands": [...]} with at least one command')
    cat = catalogue()
    for i, cmd in enumerate(commands, 1):
        if not isinstance(cmd, dict) or cmd.get("command") not in cat:
            raise CommandError(f"command {i}: unknown command {cmd.get('command') if isinstance(cmd, dict) else cmd!r} (known: {', '.join(cat)})")
        _check_params(cmd, cat[cmd["command"]], i)

    before = {(p.code, p.path, p.message) for p in validate_bundle(bundle)}
    result = Result()
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp) / bundle.name
        shutil.copytree(bundle, work)
        for i, cmd in enumerate(commands, 1):
            try:
                result.applied.append(HANDLERS[cmd["command"]](work, cmd))
            except CommandError as exc:
                raise CommandError(f"command {i} ({cmd['command']}): {exc}") from None
        result.files = _diff_files(work, bundle)
        # only errors block; a warning the commands introduce does not stop the write
        result.problems = [p for p in validate_bundle(work) if p.severity == "error" and (p.code, p.path, p.message) not in before]
        if not result.problems and not dry_run:
            _sync_back(work, bundle)
            result.written = True
    return result
