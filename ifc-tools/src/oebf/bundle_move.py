"""Move a freshly imported bundle into the frame of another georeference (#360), so a later IFC file whose map
conversion differs lands where it belongs when it is merged. Rules (the browser importer follows the same ones):
docs/plans/2026-12-29-ifc-merge-map-conversion.md; expected values in fixtures/geo/merge-move.json.

The move is a turn `t` about Z, a scale `k` and a shift: x' = dx + k(x cos t - y sin t),
y' = dy + k(x sin t + y cos t), z' = dz + k z. Positions are scaled and sizes are not, `k` being a map projection's
scale factor. "Bundle" is what is already there, "file" the IFC file being merged.
"""
import json
import math
from dataclasses import dataclass
from pathlib import Path

from .ifc_importer import DEFAULT_GROUP, _region_svg

_PREFIX = {"": 1.0, "EXA": 1e18, "PETA": 1e15, "TERA": 1e12, "GIGA": 1e9, "MEGA": 1e6, "KILO": 1e3, "HECTO": 1e2,
           "DECA": 10.0, "DECI": 1e-1, "CENTI": 1e-2, "MILLI": 1e-3, "MICRO": 1e-6, "NANO": 1e-9, "PICO": 1e-12}
TURN_TOLERANCE_RAD = 1e-9
SCALE_TOLERANCE = 1e-9
SHIFT_TOLERANCE_M = 1e-6
SCALE_RANGE = (0.99, 1.01)
VERTICAL_RUN = 1e-6   # a path is vertical when its run in plan is less than this part of its length
_FOLDERS = ("paths", "slabs", "elements", "objects", "openings", "spaces", "groups", "grids")


def unit_metres(name) -> float | None:
    """Metres per unit of a map unit name: an SI length name with prefix, FOOT, 'US SURVEY FOOT'; else None."""
    up = str(name if name is not None else "").strip().upper()
    if up == "FOOT":
        return 0.3048
    if up == "US SURVEY FOOT":
        return 1200 / 3937
    return _PREFIX.get(up[:-5]) if up.endswith("METRE") else None


def _round(value) -> float:
    return round(value, 6) + 0.0   # no negative zero


def _turn_180(degrees) -> float:
    """`degrees` in (-180, 180]."""
    d = _round(math.fmod(degrees, 360.0))
    return _round(d - 360 if d > 180 else d + 360 if d <= -180 else d)


@dataclass(frozen=True)
class Move:
    dx: float
    dy: float
    dz: float
    cos: float
    sin: float
    turn: float    # radians
    k: float

    @classmethod
    def from_report(cls, move: dict) -> "Move":
        t = math.radians(move["turn_deg"])
        return cls(move["dx_m"], move["dy_m"], move["dz_m"], math.cos(t), math.sin(t), t, move["scale"])

    def report(self) -> dict:
        return {"dx_m": _round(self.dx), "dy_m": _round(self.dy), "dz_m": _round(self.dz),
                "turn_deg": _turn_180(math.degrees(self.turn)), "scale": _round(self.k)}

    def plan(self, x, y) -> tuple:
        return (_round(self.dx + self.k * (x * self.cos - y * self.sin)),
                _round(self.dy + self.k * (x * self.sin + y * self.cos)))

    def z(self, z) -> float:
        return _round(self.dz + self.k * z)

    def direction(self, x, y) -> tuple:
        return _round(x * self.cos - y * self.sin), _round(x * self.sin + y * self.cos)


@dataclass(frozen=True)
class Relation:
    move: dict | None = None     # the report form, rounded; None when the file is not to be moved
    reason: str | None = None    # why the two cannot be related, in plain English
    exact: Move | None = None    # the same move unrounded, for computing

    @property
    def moved(self) -> bool:
        return self.exact is not None


def _frame(georef):
    """(eastings, northings, height, abscissa, ordinate, scale), the axis unit length; None when unusable."""
    c = georef["map_conversion"]
    a, o = c.get("x_axis_abscissa", 1), c.get("x_axis_ordinate", 0)
    length = math.hypot(a, o)
    s = c.get("scale", 1)
    if not (length > 0 and s > 0):
        return None
    return c.get("eastings"), c.get("northings"), c.get("orthogonal_height"), a / length, o / length, s


def relation(bundle_georef: dict | None, file_georef: dict | None) -> Relation:
    """How the file's local coordinates relate to the bundle's. No move and no reason: the file has no georeference,
    or one that places it where the bundle's would."""
    if not file_georef or file_georef == bundle_georef:
        return Relation()
    if not bundle_georef:
        return Relation(reason="the bundle has no georeference")
    georefs = (("bundle", bundle_georef), ("file", file_georef))
    missing = [which for which, g in georefs if not g.get("map_conversion")]
    if len(missing) == 2:
        return Relation(reason="neither the bundle nor the file has a map conversion in its georeference")
    if missing:
        return Relation(reason=f"the {missing[0]} has no map conversion in its georeference")
    frames = []
    for which, g in georefs:
        frames.append(_frame(g))
        if frames[-1] is None:
            return Relation(reason=f"the map conversion of the {which} cannot be used (zero-length x axis, or scale "
                                   "not above 0)")
    names = [((g.get("projected_crs") or {}).get("name") or "").strip() for _, g in georefs]
    if names[0].lower() != names[1].lower():
        return Relation(reason=f"their coordinate reference systems differ: {names[0] or 'none named'} (bundle) and "
                               f"{names[1] or 'none named'} (file)")
    units = []
    for which, g in georefs:
        unit = (g.get("projected_crs") or {}).get("map_unit", "METRE")
        units.append(unit_metres(unit))
        if units[-1] is None:
            return Relation(reason=f'the map unit "{unit}" of the {which} is not known')
    (ea, na, ha, aa, oa, sa), (eb, nb, hb, ab, ob, sb) = frames
    if any(not isinstance(v, (int, float)) or not math.isfinite(v) for v in (ea, na, ha, eb, nb, hb)):
        return Relation(reason="a map conversion has no eastings, northings or height")
    u = units[1] / units[0]   # the file's map unit in the bundle's
    k = u * sb / sa
    if not SCALE_RANGE[0] <= k <= SCALE_RANGE[1]:
        return Relation(reason=f"the relative scale is {k:g}, outside {SCALE_RANGE[0]} to {SCALE_RANGE[1]}, so one "
                               "file's scale or map unit is probably wrong")
    # differences of eastings and northings first, so no precision is lost on large map coordinates
    de, dn = u * eb - ea, u * nb - na
    cos, sin = aa * ab + oa * ob, aa * ob - oa * ab
    move = Move((aa * de + oa * dn) / sa, (-oa * de + aa * dn) / sa, (u * hb - ha) / sa, cos, sin, math.atan2(sin, cos), k)
    if abs(move.turn) < TURN_TOLERANCE_RAD and abs(k - 1) < SCALE_TOLERANCE \
            and math.hypot(move.dx, move.dy, move.dz) < SHIFT_TOLERANCE_M:
        return Relation()
    return Relation(move=move.report(), exact=move)


# ── one document ─────────────────────────────────────────────────────────────

def _point(p: dict, move: Move, keep_z=False) -> dict:
    x, y = move.plan(p["x"], p["y"])
    out = {**p, "x": x, "y": y}
    if "z" in p and not keep_z:
        out["z"] = move.z(p["z"])
    return out


def _levels(doc: dict, move: Move, keys=("z_m", "elevation_m")) -> dict:
    return {**doc, **{k: move.z(doc[k]) for k in keys if isinstance(doc.get(k), (int, float))}}


def _top(plane: dict, move: Move) -> dict:
    """One plane of an element's `top`; its heights above the path are sizes and are kept."""
    out = dict(plane)
    if "point" in out:
        out["point"] = _point(out["point"], move)
    if "normal" in out:
        n = out["normal"]
        x, y = move.direction(n["x"], n["y"])
        out["normal"] = {**n, "x": x, "y": y}
    if "boundary" in out:
        out["boundary"] = [_point(p, move) for p in out["boundary"]]
    return out


def _quarter(move: Move) -> int | None:
    """The number of quarter turns (0-3) of the move, else None."""
    n = round(move.turn / (math.pi / 2))
    return n % 4 if abs(move.turn - n * math.pi / 2) < TURN_TOLERANCE_RAD else None


def _axis(axis: dict, move: Move) -> dict:
    direction, turn = axis.get("direction"), math.degrees(move.turn)
    origin = axis.get("origin") or {"x": 0, "y": 0}
    if direction == "radial":
        return {**axis, "angle_deg": _turn_180(axis["angle_deg"] + turn), "origin": _point(origin, move)}
    if direction == "arc":
        return {**axis, "radius_m": _round(axis["radius_m"] * move.k), "origin": _point(origin, move)}
    # 'y' runs north-south at x = offset_m, 'x' east-west at y = offset_m (viewer/src/grid/gridAxis.js)
    x, y = move.plan(*((axis["offset_m"], 0) if direction == "y" else (0, axis["offset_m"])))
    quarter = _quarter(move)
    if quarter is not None:
        new = direction if quarter % 2 == 0 else {"x": "y", "y": "x"}[direction]
        return {**axis, "direction": new, "offset_m": x if new == "y" else y}
    return {**{k: v for k, v in axis.items() if k != "offset_m"}, "direction": "radial",
            "angle_deg": _turn_180(turn + (90 if direction == "y" else 0)), "origin": {"x": x, "y": y}}


def move_doc(folder: str, doc: dict, move: "Move | dict", boundary: bool = False) -> dict:
    """A moved copy of an entity of `folder`. `boundary`: a path that is a slab's or slab opening's outline, which
    moves in plan only (the slab's elevation_m carries the level). `move` is a Move or its report form."""
    if isinstance(move, dict):
        move = Move.from_report(move)
    out = dict(doc)
    if folder == "paths":
        out["segments"] = [
            {key: _point(v, move, boundary) if key in ("start", "mid", "end", "cp1", "cp2")
             else [_point(p, move, boundary) for p in v] if key == "points" else v for key, v in seg.items()}
            for seg in doc.get("segments") or []]
        return out if boundary else _levels(out, move, ("z_m",))
    if folder == "slabs":
        out["elevation_m"] = move.z(doc.get("elevation_m", 0))
        if doc.get("profile_id") or doc.get("profile_x_axis"):
            axis = doc.get("profile_x_axis") or {"x": 1, "y": 0}
            x, y = move.direction(axis["x"], axis["y"])
            out["profile_x_axis"] = {"x": x, "y": y}
    elif folder == "elements":
        top = doc.get("top")
        if top is not None:
            out["top"] = [_top(p, move) for p in top] if isinstance(top, list) else _top(top, move)
    elif folder in ("objects", "openings"):
        if isinstance(doc.get("position"), dict):
            out["position"] = _point(doc["position"], move)
            turned = _turn_180(doc.get("rotation_deg", 0) + math.degrees(move.turn))
            if "rotation_deg" in doc or turned:
                out["rotation_deg"] = turned
        if isinstance(doc.get("path_position"), (int, float)):
            out["path_position"] = _round(doc["path_position"] * move.k)
    elif folder == "spaces":
        if isinstance(doc.get("seed"), dict):
            out["seed"] = _point(doc["seed"], move)
    elif folder == "groups":
        if doc.get("id") != DEFAULT_GROUP:   # the made-up storey stays at its height
            out = _levels(out, move)
    elif folder == "grids":
        out["axes"] = [_axis(a, move) for a in doc.get("axes") or []]
        if "elevations" in doc:
            out["elevations"] = [_levels(e, move, ("z_m",)) for e in doc["elevations"]]
    return out


# ── a whole bundle ───────────────────────────────────────────────────────────

def _vertical(path: dict | None) -> int:
    """1 for a path that runs straight up, -1 straight down, else 0."""
    points = []
    for seg in (path or {}).get("segments") or []:
        points += seg.get("points") or [seg[k] for k in ("start", "cp1", "mid", "cp2", "end") if k in seg]
    steps = list(zip(points, points[1:]))
    length = sum(math.dist((a["x"], a["y"], a["z"]), (b["x"], b["y"], b["z"])) for a, b in steps)
    run = sum(math.hypot(b["x"] - a["x"], b["y"] - a["y"]) for a, b in steps)
    if length <= 0 or run >= VERTICAL_RUN * length:
        return 0
    return 1 if points[-1]["z"] >= points[0]["z"] else -1


def _turn_profile(doc: dict, profile_id: str, angle: float) -> tuple[dict, str]:
    """(profile JSON, SVG) of a section of regions turned by `angle` radians about its origin, as `profile_id`."""
    origin = doc.get("origin") or {}
    ox, oy, c, s = origin.get("x", 0.0), origin.get("y", 0.0), math.cos(angle), math.sin(angle)
    assembly = []
    for layer in doc["assembly"]:
        assembly.append({**layer, "vertices": [
            {**v, "x": _round(ox + (v["x"] - ox) * c - (v["y"] - oy) * s),
             "y": _round(oy + (v["x"] - ox) * s + (v["y"] - oy) * c)} for v in layer["vertices"]]})
    regions = [[(v["x"], v["y"]) for v in layer["vertices"]] for layer in assembly]
    width, height, svg = _region_svg(regions)
    return {**doc, "id": profile_id, "svg_file": f"profiles/{profile_id}.svg", "width": width, "height": height,
            "assembly": assembly}, svg


def _turn_columns(bundle_dir: Path, files: dict, move: Move) -> list:
    """The section of an element on a vertical path lies in world axes, so it does not turn with its path: turn its
    profile's regions, by t on a path that runs up and -t on one that runs down. A profile other elements use unturned
    is left to them, and the turned one written under a new id. Changes the element docs in `files`."""
    if abs(move.turn) < TURN_TOLERANCE_RAD:
        return []
    users = {}   # profile id -> {direction (0 for any other use): [(folder, id)]}
    for (folder, stem), doc in files.items():
        if folder in ("elements", "slabs") and doc.get("profile_id"):
            direction = _vertical(files.get(("paths", doc.get("path_id")))) if folder == "elements" else 0
            users.setdefault(doc["profile_id"], {}).setdefault(direction, []).append((folder, stem))
    warnings = []
    for pid, by_direction in sorted(users.items()):
        columns = sorted((d for d in by_direction if d), reverse=True)
        path = bundle_dir / "profiles" / f"{pid}.json"
        if not columns or not path.is_file():
            continue
        profile = json.loads(path.read_text())
        layers = profile.get("assembly") or []
        if not layers or any(a.get("type") != "region" or len(a.get("vertices") or []) < 3 for a in layers):
            ids = ", ".join(stem for d in columns for _, stem in by_direction[d])
            warnings.append(f"{ids}: profile {pid} is not a section of regions only, so it was not turned with the file")
            continue
        for direction in columns:
            new = pid
            if len(by_direction) > 1:
                new, n = f"{pid}-turned", 1
                while (bundle_dir / "profiles" / f"{new}.json").exists():
                    n += 1
                    new = f"{pid}-turned-{n}"
                for key in by_direction[direction]:
                    files[key] = {**files[key], "profile_id": new}
            doc, svg = _turn_profile(profile, new, direction * move.turn)
            (bundle_dir / "profiles" / f"{new}.json").write_text(json.dumps(doc, indent=2))
            (bundle_dir / doc["svg_file"]).write_text(svg)
    return warnings


def _move_storey_nodes(node: dict, move: Move) -> None:
    for child in node.get("children") or ():
        if isinstance(child, dict):
            if child.get("type") == "Storey" and child.get("id") != DEFAULT_GROUP \
                    and isinstance(child.get("elevation"), (int, float)):
                child["elevation"] = move.z(child["elevation"])
            _move_storey_nodes(child, move)


def move_bundle(bundle_dir: Path, move: "Move | dict") -> list:
    """Move every coordinate of a freshly imported bundle, on disk. The georeference in model.json is left as it is.
    Returns warnings."""
    bundle_dir = Path(bundle_dir)
    if isinstance(move, dict):
        move = Move.from_report(move)
    before = {(folder, f.stem): json.loads(f.read_text())
              for folder in (*_FOLDERS, "junctions") for f in sorted((bundle_dir / folder).glob("*.json"))}
    files = dict(before)
    boundaries = {doc["boundary_path_id"] for (folder, _), doc in files.items()
                  if folder in ("slabs", "openings") and doc.get("boundary_path_id")}
    warnings = _turn_columns(bundle_dir, files, move)
    radial = {}   # grid id -> ids of the axes that stopped being x or y axes
    for (folder, stem), doc in list(files.items()):
        if folder not in _FOLDERS:
            continue
        files[(folder, stem)] = move_doc(folder, doc, move, folder == "paths" and stem in boundaries)
        if folder == "grids" and _quarter(move) is None:
            radial[stem] = {a.get("id") for a in doc.get("axes") or [] if a.get("direction") in ("x", "y")}
    for (folder, stem), doc in list(files.items()):
        location = doc.get("location") if folder == "junctions" else None
        if location and radial.get(location.get("grid_id"), set()) & set(location.get("axes") or ()):
            files[(folder, stem)] = {k: v for k, v in doc.items() if k != "location"}
            warnings.append(f"{stem}: its location on grid {location['grid_id']} was dropped, as the grid's axes are "
                            "turned by other than a quarter turn")
    for (folder, stem), doc in files.items():
        if doc != before[(folder, stem)]:
            (bundle_dir / folder / f"{stem}.json").write_text(json.dumps(doc, indent=2))
    model = json.loads((bundle_dir / "model.json").read_text())
    _move_storey_nodes(model.get("hierarchy") or {}, move)
    (bundle_dir / "model.json").write_text(json.dumps(model, indent=2))
    return warnings
