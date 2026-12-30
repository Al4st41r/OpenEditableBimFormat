"""query.py — `oebf query`: a bundle as an in-memory SQLite database, queried with one read-only SQL statement (#303).

Each entity type is a table (elements, slabs, openings, objects, paths, profiles, materials, ...). An entity's JSON is
flattened into columns: top-level scalars as they are, nested objects joined with `_` (properties.fire_rating becomes
properties_fire_rating), lists as JSON text, booleans as 0 and 1, numbers kept numeric. Every table also has `id` and
`json` (the raw entity, for json_extract). Derived columns (lengths, areas, volumes, mass, carbon) are added per table;
a derived column wins over a flattened one of the same name.

volume_m3, mass_kg, carbon_kgco2e and the quantities table are a GROSS take-off: each wall is measured on its own along
its path, not trimmed at its junctions, so the volume at a corner is counted in both walls. The net_* columns of
elements, slabs, objects and arrays and the net_quantities table are NET figures (#340): the viewer's own
computeQuantities, run through node (viewer/scripts/quantities.mjs), so they equal its Quantities panel. Node is started
only for a statement that reads one of them; where it cannot run they are NULL, and a note says why.

The rest is pure Python and the standard library's sqlite3; nothing heavy is imported unless a bundle needs it (a slab
laid up from a profile with regions reads slab_profile).

    build_database(bundle_dir, net=False) -> (sqlite3.Connection, notes)
    run_query(bundle_dir, sql, limit=None) -> {"columns", "rows", "row_count", "notes"}
    describe(bundle_dir) -> {"tables": {name: {"description", "columns": [[name, type], ...]}}, "notes"}
"""

import json
import math
import os
import shutil
import sqlite3
import subprocess
from contextlib import nullcontext
from pathlib import Path

from . import spaces as sp
from . import wall_top
from .roof_slopes import has_edge_slopes, roof_faces, roof_underside

DEFAULT_HEIGHT = 2.7
EPS = 1e-9
SAMPLE_STEP = 0.1   # metres between height samples along a wall with a sloping top

GROSS_NOTE = ("Gross take-off: each wall is measured on its own along its path, not trimmed at junctions, so corner "
              "volumes count in both walls; the net_* columns and the net_quantities table give net figures.")
NET_NOTE = "Net figures (net_* columns, net_quantities) are trimmed at junctions, as the viewer's Quantities panel."

VIEWER_DIR = Path(__file__).resolve().parents[3] / "viewer"
NET_TIMEOUT = 90   # seconds

LISTED = ("elements", "slabs", "objects", "openings", "junctions", "arrays", "grids", "spaces", "details")
WHOLE_FOLDER = ("paths", "profiles", "symbols", "groups")

R, I, T, A = "REAL", "INTEGER", "TEXT", "ANY"
BBOX = [("min_x", R), ("min_y", R), ("min_z", R), ("max_x", R), ("max_y", R), ("max_z", R)]
QTY = [("volume_m3", R), ("mass_kg", R), ("carbon_kgco2e", R), ("biogenic_kgco2e", R)]
NET = [("net_volume_m3", R), ("net_mass_kg", R), ("net_carbon_kgco2e", R), ("net_biogenic_kgco2e", R)]
LAYER_ROW = [("entity_id", T), ("entity_table", T), ("storey_id", T), ("ifc_type", T), ("layer", I),
             ("layer_name", T), ("function", T), ("material_id", T), ("material_name", T), *QTY]

# Derived columns of each table, with their types (a derived column wins over a flattened one of the same name).
DERIVED = {
    "storeys": [("name", T), ("description", T), ("elevation_m", R), ("height_m", R), ("source", T),
                ("element_count", I), ("slab_count", I), ("object_count", I), ("opening_count", I), ("space_count", I)],
    "paths": [("length_m", R), ("plan_length_m", R), ("segment_count", I), ("closed", I),
              ("start_x", R), ("start_y", R), ("start_z", R), ("end_x", R), ("end_y", R), ("end_z", R), *BBOX],
    "profiles": [("layer_count", I), ("band_count", I), ("region_count", I), ("total_thickness_m", R),
                 ("height_m", R), ("section_area_m2", R)],
    "elements": [("storey_id", T), ("profile_description", T), ("length_m", R), ("height_m", R), ("width_m", R),
                 ("face_area_m2", R), ("opening_count", I), ("opening_area_m2", R), ("net_face_area_m2", R), *QTY, *NET, *BBOX],
    "slabs": [("storey_id", T), ("area_m2", R), ("gross_area_m2", R), ("opening_area_m2", R), ("perimeter_m", R),
              ("opening_count", I), ("net_area_m2", R), *QTY, *NET, *BBOX],
    "openings": [("host_id", T), ("host_type", T), ("storey_id", T), ("area_m2", R), ("x", R), ("y", R), ("z", R), *BBOX],
    "objects": [("storey_id", T), ("x", R), ("y", R), ("z", R), ("count", I), *QTY, *NET],
    "arrays": [("path_length_m", R), ("count", I), *QTY, *NET],
    "junctions": [("element_count", I), ("elements", T)],
    "spaces": [("status", T), ("net_area_m2", R), ("gross_area_m2", R), ("net_perimeter_m", R), ("height_m", R),
               ("volume_m3", R)],
    "materials": [("density_kg_m3", R), ("carbon_kgco2e_m3", R), ("biogenic_kgco2e_m3", R)],
    "symbols": [("volume_m3", R)],
    "grids": [], "details": [], "groups": [],
    "quantities": LAYER_ROW,
    "net_quantities": [*LAYER_ROW, ("joint", I), ("whole_units", I), ("cut_units", I)],
}
NET_TABLES = ("elements", "slabs", "objects", "arrays")

DESCRIPTIONS = {
    "storeys": "One row per storey (model.json hierarchy Storeys and storey groups): elevation, height to the next "
               "storey (else 2.7 m) and how many elements, slabs, objects, openings and spaces are on it.",
    "paths": "Every file in paths/. length_m is the 3D length (arcs, Béziers and splines sampled as the viewer draws "
             "them), plan_length_m its length in plan; start, end and bounding box in model coordinates.",
    "profiles": "Every file in profiles/. total_thickness_m sums the band layers; height_m is height_limit_m (else "
                "2.7 m), or the regions' height for a section of plain regions only (a column or beam), whose "
                "section_area_m2 is the regions' polygon area.",
    "elements": "Elements listed in model.json. length_m is the path length less start_offset and end_offset; "
                "height_m the mean top above the path (profile height_limit_m else 2.7 m, or the sloping top or "
                "top_attach plane where it applies); face_area_m2 one face (length x height); opening_area_m2 its "
                "hosted openings (width x height clipped to the wall); volume, mass and carbon are the sums of its "
                "quantities rows. Gross: not trimmed at junctions; the net_* columns are.",
    "slabs": "Slabs listed in model.json. area_m2 is the outline's plan area less hosted slab openings; volume is "
             "area x thickness_m (or the bands and region pieces of a slab profile). net_area_m2 clips the openings to "
             "the outline; the net_* figures also take them out of the region pieces, and the walls that pass through.",
    "openings": "Openings listed in model.json. host_type is 'element' (a wall opening: area width x height, x/y/z "
                "the point at path_position along its path, z at the sill) or 'slab' (area of the outline, x/y its "
                "centroid). Doors and windows by ifc_type.",
    "objects": "Objects listed in model.json: x/y/z at path_position along path_id (plus base_height_m) for a hosted "
               "object, its position (the centre of its base) for a free-standing one, count from "
               "its array (count_along x count_up), volume from its symbol's box and cylinder parts.",
    "arrays": "Arrays listed in model.json: path length, instance count and the volume of the source symbol's parts.",
    "junctions": "Junctions listed in model.json, with the number of elements they join.",
    "spaces": "Spaces listed in model.json, with the boundary derived from the walls of their storey (status 'ok', "
              "'not-enclosed' or 'seed-in-wall'); volume_m3 is net area x storey height.",
    "materials": "materials/library.json. density, carbon (A1-A3) and biogenic factors per m3, as the viewer's "
                 "quantities panel reads them (air has none).",
    "symbols": "Every file in symbols/, with the volume of its box and cylinder parts.",
    "grids": "Grids listed in model.json.",
    "details": "Details listed in model.json.",
    "groups": "Every file in groups/.",
    "quantities": "One row per entity and material layer (elements, slabs, objects, arrays): volume, mass, carbon "
                  "(A1-A3) and biogenic carbon. Wall layers are thickness x length x height less hosted openings; "
                  "coursed layers are measured gross (units and joints together). GROSS take-off: walls are not "
                  "trimmed at junctions.",
    "net_quantities": "NET take-off, one row per entity, layer and material: trimmed at junctions and with overlaps "
                      "counted once, as the viewer's Quantities panel, whose figures these are (sum by material_id). "
                      "A coursed layer is its units; the mortar between them is a row of its own with joint = 1. "
                      "whole_units and cut_units count the units (bricks, blocks, studs) of coursed wall layers: whole "
                      "is laid and left at full size, cut is shortened by a corner, T, cross, wall end, opening or "
                      "sloping top. Each region piece of a slab profile (joists) is one unit, cut where a slab "
                      "opening takes part of it. Pieces in the model, not units to buy; NULL where not counted by "
                      "unit, so a material with NULL rows beside counted ones is counted only in part. "
                      "Needs node; empty, with a note, where it cannot run.",
}


class QueryError(Exception):
    """The bundle cannot be read, or the SQL cannot be run."""


# ── helpers ─────────────────────────────────────────────────────────────────

def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _sum_or_none(values):
    vals = [v for v in values if v is not None]
    return sum(vals) if vals else None


def _area(poly):
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1]))) / 2 if len(poly) >= 3 else 0.0


def _bbox(points3):
    if not points3:
        return {k: None for k, _ in BBOX}
    xs, ys, zs = zip(*points3)
    return {"min_x": min(xs), "min_y": min(ys), "min_z": min(zs), "max_x": max(xs), "max_y": max(ys), "max_z": max(zs)}


# ── paths in 3D ─────────────────────────────────────────────────────────────

def _pt(p, z_default=0.0):
    z = p.get("z")
    return (float(p["x"]), float(p["y"]), float(z) if _num(z) else z_default)


def _with_z(plan, z0, z1):
    """Plan points with z running evenly from z0 to z1 along their plan length."""
    total = sum(math.dist(a, b) for a, b in zip(plan, plan[1:]))
    out, acc = [], 0.0
    for i, p in enumerate(plan):
        if i:
            acc += math.dist(plan[i - 1], p)
        out.append((p[0], p[1], z0 + (z1 - z0) * (acc / total if total > EPS else 0.0)))
    return out


def path_points(path, arc_steps=None):
    """A path's segments as a 3D polyline [(x, y, z)], sampled as spaces.path_polyline samples them in plan (arcs in
    chords of at most 5 degrees, Béziers in 32, splines in 16 a span), with z along each piece. A closed path ends at
    its first point."""
    pts = []
    for seg in (path or {}).get("segments") or ():
        kind = seg.get("type")
        try:
            if kind == "line":
                run = [_pt(seg["start"]), _pt(seg["end"])]
            elif kind == "arc" and seg.get("mid"):
                a, m, b = _pt(seg["start"]), _pt(seg["mid"]), _pt(seg["end"])
                plan = sp._arc_chords(a[:2], m[:2], b[:2], arc_steps)
                run = _with_z(plan, a[2], b[2])
            elif kind == "bezier" and seg.get("cp1") and seg.get("cp2"):
                a, b = _pt(seg["start"]), _pt(seg["end"])
                c1 = _pt(seg["cp1"], a[2] + (b[2] - a[2]) / 3)
                c2 = _pt(seg["cp2"], a[2] + 2 * (b[2] - a[2]) / 3)
                plan = sp._bezier_chords(a[:2], c1[:2], c2[:2], b[:2])
                zs = sp._bezier_chords((a[2], 0), (c1[2], 0), (c2[2], 0), (b[2], 0))
                run = [(p[0], p[1], z[0]) for p, z in zip(plan, zs)]
            elif kind == "spline" and seg.get("points"):
                P = [_pt(p) for p in seg["points"]]
                plan = sp._spline_chords([p[:2] for p in P])
                zs = sp._spline_chords([(p[2], 0.0) for p in P])
                run = [(p[0], p[1], z[0]) for p, z in zip(plan, zs)]
            else:
                continue
        except (KeyError, TypeError, ValueError):
            continue
        for p in run:
            if not pts or math.dist(p, pts[-1]) > EPS:
                pts.append(p)
    if (path or {}).get("closed") and len(pts) >= 3 and math.dist(pts[0], pts[-1]) > EPS:
        pts.append(pts[0])
    return pts


def _length(pts):
    return sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))


def _plan_length(pts):
    return sum(math.dist(a[:2], b[:2]) for a, b in zip(pts, pts[1:]))


def _trim_end(pts, d):
    """The polyline with its last end trimmed by d (or extended, d < 0), as viewer/src/geometry/sweep.js _trimEnd."""
    if not d:
        return pts
    pts = list(pts)

    def unit(a, b):
        L = math.dist(a, b)
        return tuple((b[k] - a[k]) / L for k in range(3)) if L > EPS else (0.0, 0.0, 0.0)

    if d < 0:
        u = unit(pts[-2], pts[-1])
        pts[-1] = tuple(pts[-1][k] - u[k] * d for k in range(3))
        return pts
    remaining = d
    while len(pts) > 2:
        seg = math.dist(pts[-1], pts[-2])
        if seg > remaining:
            break
        remaining -= seg
        pts.pop()
    u = unit(pts[-2], pts[-1])
    pts[-1] = tuple(pts[-1][k] - u[k] * remaining for k in range(3))
    return pts


def offset_points(pts, start_offset=0.0, end_offset=0.0):
    """The path trimmed by start_offset and end_offset (negative extends), as sweep.js offsetPolyline: unchanged when
    the two together reach the whole length."""
    so = start_offset if _num(start_offset) else 0.0
    eo = end_offset if _num(end_offset) else 0.0
    if len(pts) < 2 or (not so and not eo) or so + eo >= _length(pts) - EPS:
        return pts
    pts = _trim_end(list(reversed(pts)), so)[::-1]
    return _trim_end(pts, eo)


def point_at(pts, s):
    """(point (x, y, z), plan direction (ux, uy)) at distance s along a polyline (clamped to its ends)."""
    if not pts:
        return None, (1.0, 0.0)
    if len(pts) == 1:
        return pts[0], (1.0, 0.0)
    acc = 0.0
    segs = [(a, b) for a, b in zip(pts, pts[1:]) if math.dist(a, b) > EPS] or [(pts[0], pts[-1])]
    for i, (a, b) in enumerate(segs):
        L = math.dist(a, b)
        if acc + L >= s or i == len(segs) - 1:
            t = min(1.0, max(0.0, (s - acc) / L)) if L > EPS else 0.0
            p = tuple(a[k] + (b[k] - a[k]) * t for k in range(3))
            return p, sp._unit(b[0] - a[0], b[1] - a[1])
        acc += L
    return pts[-1], (1.0, 0.0)


# ── profiles ────────────────────────────────────────────────────────────────

def _verts(layer):
    return [(float(v["x"]), float(v["y"])) for v in layer.get("vertices") or ()
            if isinstance(v, dict) and _num(v.get("x")) and _num(v.get("y"))]


def _is_coursed(layer):
    return any(_num(layer.get(k)) and layer[k] > 0 for k in ("repeat_x_m", "repeat_y_m"))


class ProfileInfo:
    """A profile read for take-off: its band and region layers and the shape of its section."""

    def __init__(self, profile):
        self.profile = profile or {}
        asm = [l for l in self.profile.get("assembly") or () if isinstance(l, dict)]
        self.bands = [l for l in asm if l.get("type") != "region" and _num(l.get("thickness")) and l["thickness"] > 0]
        self.regions = [l for l in asm if l.get("type") == "region" and len(_verts(l)) >= 3]
        self.layer_count = len(asm)
        self.total_thickness = sum(l["thickness"] for l in self.bands)
        hl = self.profile.get("height_limit_m")
        self.limit_height = float(hl) if _num(hl) and hl > 0 else DEFAULT_HEIGHT
        # a wall-like section has bands or coursed regions that rise to the wall height; else it is plain regions only
        # (a column or beam section), measured as drawn
        self.wall_like = bool(self.bands) or any(_is_coursed(r) for r in self.regions) or not self.regions
        xs = [0.0, self.total_thickness] if self.bands else []
        ys = []
        for r in self.regions:
            v = _verts(r)
            xs += [p[0] for p in v]
            ys += [p[1] for p in v]
        self.x_min, self.x_max = (min(xs), max(xs)) if xs else (0.0, 0.0)
        self.y_min = min([0.0, *ys]) if self.wall_like else (min(ys) if ys else 0.0)
        self.y_max = max(ys) if ys else 0.0
        width = self.total_thickness if self.bands else self.profile.get("width")
        if not (_num(width) and width > 0):
            width = self.x_max - self.x_min
        self.width = float(width) if width else 0.0
        ox = (self.profile.get("origin") or {}).get("x")
        self.origin_x = float(ox) if _num(ox) else (self.width / 2 if self.bands or not self.regions
                                                   else (self.x_min + self.x_max) / 2)

    @property
    def height(self):
        """The section's height: height_limit_m (else 2.7 m) for a wall-like section, else the regions' height."""
        return self.limit_height if self.wall_like else self.y_max - self.y_min

    def sections(self, height):
        """[(layer, kind, section polygon [(x, y)])] with bands and coursed regions rising to `height`."""
        out, cursor = [], 0.0
        bands, regions = {id(l) for l in self.bands}, {id(l) for l in self.regions}
        for l in self.profile.get("assembly") or ():
            if not isinstance(l, dict):
                continue
            if id(l) in bands:
                t = l["thickness"]
                out.append((l, "band", [(cursor, 0.0), (cursor + t, 0.0), (cursor + t, height), (cursor, height)]))
                cursor += t
            elif id(l) in regions:
                v = _verts(l)
                if _is_coursed(l):
                    x0, x1 = min(p[0] for p in v), max(p[0] for p in v)
                    if _num(l.get("repeat_y_m")) and l["repeat_y_m"] > 0:
                        y0, y1 = 0.0, height
                    else:
                        y0, y1 = min(p[1] for p in v), max(p[1] for p in v)
                    out.append((l, "coursed", [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]))
                else:
                    out.append((l, "region", v))
        return out

    def section_area(self):
        """The section area of a profile of plain regions only, else None."""
        if self.wall_like:
            return None
        return sum(_area(_verts(r)) for r in self.regions)


def _clip_y(poly, y0, y1):
    """The part of a section polygon between heights y0 and y1."""
    p = wall_top._clip_half(list(poly), lambda x, y: y - y0)
    if len(p) >= 3:
        p = wall_top._clip_half(p, lambda x, y: y1 - y)
    return p if len(p) >= 3 else []


# ── materials ───────────────────────────────────────────────────────────────

def _per_m3(factor, unit, density):
    if not _num(factor):
        return None
    if unit == "kgCO2e/kg":
        return None if density is None else factor * density
    if unit == "kgCO2e/m3":
        return factor
    return None


def material_factors(material):
    """(density kg/m3, carbon kgCO2e/m3, biogenic kgCO2e/m3), each None when unknown: a port of materialFactors in
    viewer/src/quantities/quantities.js. Air (category 'air') has no mass and no carbon."""
    if isinstance(material, dict) and material.get("category") == "air":
        return 0.0, 0.0, 0.0
    props = (material or {}).get("properties") or {}
    props = props if isinstance(props, dict) else {}
    c = props.get("carbon") or {}
    c = c if isinstance(c, dict) else {}
    nonneg = lambda v: v if _num(v) and v >= 0 else None
    density = nonneg(props.get("density_kg_m3"))
    if density is None:
        density = nonneg(c.get("density_kg_m3"))
    carbon = props["embodied_carbon_kgco2e_m3"] if _num(props.get("embodied_carbon_kgco2e_m3")) \
        else _per_m3(c.get("factor"), c.get("unit"), density)
    bio_unit = c.get("biogenic_unit") if c.get("biogenic_unit") is not None else c.get("unit")
    biogenic = _per_m3(c.get("biogenic_factor"), bio_unit, density)
    return density, carbon, biogenic


# ── symbols ─────────────────────────────────────────────────────────────────

def symbol_parts(symbol, overrides=None):
    """The shapes of a symbol, as viewer/src/loader/symbolParts.js: its parts, or one box from its parameters."""
    if symbol.get("geometry_definition") == "parts" and isinstance(symbol.get("parts"), list) and symbol["parts"]:
        return [p for p in symbol["parts"] if isinstance(p, dict)]
    params = {**(symbol.get("parameters") or {}), **(overrides or {})}
    w = params.get("width_m", 0.1)
    d = params.get("depth_m", 0.1)
    h = params.get("height_m", 1)
    return [{"shape": "box", "material_id": params.get("material"), "size_m": {"x": w, "y": d, "z": h}}]


def part_volume(part):
    """The volume of a box or cylinder part, else None (quantities.js partVolume)."""
    if part.get("shape") == "box" and isinstance(part.get("size_m"), dict):
        s = part["size_m"]
        vals = [s.get(k, 0.1) for k in "xyz"]
        return abs(vals[0] * vals[1] * vals[2]) if all(_num(v) for v in vals) else None
    if part.get("shape") == "cylinder" and _num(part.get("radius_m")) and _num(part.get("length_m")):
        return math.pi * part["radius_m"] ** 2 * abs(part["length_m"])
    return None


def array_count(array, length):
    """arrayDistributor.js computeInstanceCount."""
    usable = length - (array.get("start_offset") or 0) - (array.get("end_offset") or 0)
    if usable <= 0:
        return 0
    mode, spacing = array.get("mode"), array.get("spacing")
    if mode == "count":
        return array.get("count") or 0
    if mode in ("spacing", "fill") and _num(spacing) and spacing > 0:
        return math.floor(usable / spacing) + (1 if mode == "spacing" else 0)
    return 0


# ── flattening ──────────────────────────────────────────────────────────────

def flatten(obj, prefix="", out=None):
    """An entity as {column: value}: nested objects joined with `_`, lists as JSON text, booleans as 0/1, $schema
    left out."""
    out = {} if out is None else out
    for k, v in obj.items():
        if not prefix and k == "$schema":
            continue
        name = f"{prefix}{k}"
        if isinstance(v, dict) and v:
            flatten(v, name + "_", out)
        elif isinstance(v, (dict, list)):
            out[name] = json.dumps(v, ensure_ascii=False)
        elif isinstance(v, bool):
            out[name] = int(v)
        elif isinstance(v, float) and not math.isfinite(v):
            out[name] = None
        else:
            out[name] = v
    return out


# ── the bundle ──────────────────────────────────────────────────────────────

class _Bundle:
    def __init__(self, root: Path, notes):
        self.root = root
        self.notes = notes
        try:
            self.model = json.loads((root / "model.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            raise QueryError(f"{root} has no model.json; is it an OEBF bundle folder?")
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise QueryError(f"model.json cannot be read: {exc}")
        if not isinstance(self.model, dict):
            raise QueryError("model.json is not a JSON object")
        self.data = {}
        for folder in LISTED:
            ids = [i for i in self.model.get(folder) or () if isinstance(i, str)]
            self.data[folder] = self._read(folder, ids)
        for folder in WHOLE_FOLDER:
            self.data[folder] = self._read(folder, None)
        for gid in self.model.get("groups") or ():   # groups listed in model.json but stored elsewhere are not read
            if isinstance(gid, str) and gid not in self.data["groups"]:
                self.notes.append(f"groups/{gid}.json is listed in model.json but cannot be read; skipped")
        self.materials = self._materials()

    def _read(self, folder, ids):
        out = {}
        d = self.root / folder
        files = [d / f"{i}.json" for i in ids] if ids is not None else (sorted(d.glob("*.json")) if d.is_dir() else [])
        for f in files:
            try:
                ent = json.loads(f.read_text(encoding="utf-8"))
            except FileNotFoundError:
                self.notes.append(f"{folder}/{f.name} is listed in model.json but not found; skipped")
                continue
            except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
                self.notes.append(f"{folder}/{f.name} cannot be read ({exc.__class__.__name__}); skipped")
                continue
            if not isinstance(ent, dict):
                self.notes.append(f"{folder}/{f.name} is not a JSON object; skipped")
                continue
            eid = ent.get("id") if isinstance(ent.get("id"), str) else f.stem
            out[eid] = ent
        return out

    def _materials(self):
        f = self.root / "materials" / "library.json"
        if not f.is_file():
            return {}
        try:
            lib = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            self.notes.append(f"materials/library.json cannot be read ({exc.__class__.__name__}); no materials")
            return {}
        out = {}
        for m in (lib.get("materials") if isinstance(lib, dict) else None) or ():
            if isinstance(m, dict) and isinstance(m.get("id"), str):
                out.setdefault(m["id"], m)
        return out


class _Builder:
    """Reads a bundle and works out the rows of every table."""

    def __init__(self, root: Path, notes):
        self.b = _Bundle(root, notes)
        self.notes = notes
        self.root = root
        d = self.b.data
        self.levels = sp.storey_levels(self.b.model, d["groups"])
        self.members = sp.storey_members(self.b.model)
        self.group_members = {}
        for gid, g in d["groups"].items():
            if gid in self.levels:
                for c in g.get("children") or ():
                    if isinstance(c, str):
                        self.group_members.setdefault(c, gid)
        self.points = {pid: path_points(p) for pid, p in d["paths"].items()}
        self.pinfo = {pid: ProfileInfo(p) for pid, p in d["profiles"].items()}
        self.rows = {name: [] for name in DERIVED}   # table -> [(id, entity, derived dict)]
        self.quantities = []

    def storey_of(self, eid, ent):
        pg = ent.get("parent_group_id")
        if pg in self.levels:
            return pg
        return self.members.get(eid) or self.group_members.get(eid)

    def factors(self, material_id):
        return material_factors(self.b.materials.get(material_id))

    def quantity(self, entity_id, table, storey_id, ifc_type, layer_no, layer_name, function, material_id, volume):
        density, carbon, bio = self.factors(material_id)
        times = lambda f: None if f is None else f * volume
        return {"entity_id": entity_id, "entity_table": table, "storey_id": storey_id, "ifc_type": ifc_type,
                "layer": layer_no if isinstance(layer_no, int) and not isinstance(layer_no, bool) else None,
                "layer_name": layer_name, "function": function, "material_id": material_id,
                "material_name": (self.b.materials.get(material_id) or {}).get("name"),
                "volume_m3": volume, "mass_kg": times(density), "carbon_kgco2e": times(carbon),
                "biogenic_kgco2e": times(bio)}

    def add_quantity(self, *args):
        row = self.quantity(*args)
        self.quantities.append(row)
        return row

    def net_rows(self, parts):
        """net_quantities' rows from the `parts` of viewer/scripts/quantities.mjs, layers named as in quantities."""
        d, out = self.b.data, []
        for p in parts:
            eid, table = p["entityId"], p["table"]
            ent = d[table].get(eid)
            if ent is None:
                continue
            ifc_type, function, idx = ent.get("ifc_type"), None, p["layerIndex"]
            if table in ("elements", "slabs"):
                layers = (d["profiles"].get(ent.get("profile_id")) or {}).get("assembly") or []
            else:
                symbol = d["symbols"].get(ent.get("symbol_id" if table == "objects" else "source_id")) or {}
                layers = symbol_parts(symbol, ent.get("parameter_overrides") if table == "objects" else None)
                ifc_type = ifc_type or symbol.get("ifc_type")
            layer = layers[idx] if idx is not None and idx < len(layers) else {}
            if table in ("elements", "slabs"):
                function = layer.get("function") if idx is not None else ent.get("function")
            row = self.quantity(eid, table, self.storey_of(eid, ent), ifc_type, p["layer"], layer.get("name"), function,
                                p["materialId"], p["volumeM3"])
            out.append({**row, "joint": int(p["joint"]), "whole_units": p.get("wholeUnits"),
                        "cut_units": p.get("cutUnits")})
        return out

    @staticmethod
    def totals(rows):
        return {"volume_m3": sum(r["volume_m3"] for r in rows) if rows else None,
                "mass_kg": _sum_or_none(r["mass_kg"] for r in rows),
                "carbon_kgco2e": _sum_or_none(r["carbon_kgco2e"] for r in rows),
                "biogenic_kgco2e": _sum_or_none(r["biogenic_kgco2e"] for r in rows)}

    # ── tables ──

    def build(self):
        d = self.b.data
        for pid, p in d["paths"].items():
            self.rows["paths"].append((pid, p, self.path_row(pid)))
        for pid, p in d["profiles"].items():
            info = self.pinfo[pid]
            self.rows["profiles"].append((pid, p, {
                "layer_count": info.layer_count, "band_count": len(info.bands), "region_count": len(info.regions),
                "total_thickness_m": info.total_thickness if info.bands else None,
                "height_m": info.height, "section_area_m2": info.section_area()}))
        wall_openings, slab_openings = {}, {}
        for oid, o in d["openings"].items():
            host = o.get("host_element_id")
            if host in d["slabs"] or o.get("boundary_path_id"):
                slab_openings.setdefault(host, []).append((oid, o))
            else:
                wall_openings.setdefault(host, []).append((oid, o))
        self.wall_info = {}
        for eid, e in d["elements"].items():
            self.rows["elements"].append((eid, e, self.element_row(eid, e, wall_openings.get(eid, []))))
        self.slab_info = {}
        for sid, s in d["slabs"].items():
            self.rows["slabs"].append((sid, s, self.slab_row(sid, s, slab_openings.get(sid, []))))
        for oid, o in d["openings"].items():
            self.rows["openings"].append((oid, o, self.opening_row(oid, o)))
        for oid, o in d["objects"].items():
            self.rows["objects"].append((oid, o, self.object_row(oid, o)))
        for aid, a in d["arrays"].items():
            self.rows["arrays"].append((aid, a, self.array_row(aid, a)))
        for jid, j in d["junctions"].items():
            els = [x for x in j.get("elements") or () if isinstance(x, str)]
            self.rows["junctions"].append((jid, j, {"element_count": len(els),
                                                    "elements": json.dumps(els, ensure_ascii=False)}))
        self.rows["spaces"] = self.space_rows()
        for mid, m in self.b.materials.items():
            density, carbon, bio = material_factors(m)
            self.rows["materials"].append((mid, m, {"density_kg_m3": density, "carbon_kgco2e_m3": carbon,
                                                    "biogenic_kgco2e_m3": bio}))
        for sid, s in d["symbols"].items():
            vols = [part_volume(p) for p in symbol_parts(s)]
            self.rows["symbols"].append((sid, s, {"volume_m3": _sum_or_none(vols)}))
        for name in ("grids", "details", "groups"):
            self.rows[name] = [(i, e, {}) for i, e in d[name].items()]
        self.rows["storeys"] = self.storey_rows()
        for n, q in enumerate(self.quantities, 1):
            self.rows["quantities"].append((f"{q['entity_id']}/{n}", None, q))

    def path_row(self, pid):
        pts = self.points[pid]
        p = self.b.data["paths"][pid]
        row = {"length_m": _length(pts), "plan_length_m": _plan_length(pts),
               "segment_count": len(p.get("segments") or ()), "closed": int(bool(p.get("closed"))), **_bbox(pts)}
        for key, q in (("start", pts[0] if pts else None), ("end", pts[-1] if pts else None)):
            for k, v in zip("xyz", q or (None, None, None)):
                row[f"{key}_{k}"] = v
        return row

    def element_row(self, eid, e, openings):
        row = {"storey_id": self.storey_of(eid, e), "opening_count": len(openings)}
        profile = self.b.data["profiles"].get(e.get("profile_id"))
        row["profile_description"] = (profile or {}).get("description")
        raw = self.points.get(e.get("path_id"))
        if not raw or len(raw) < 2:
            self.notes.append(f"{eid}: path {e.get('path_id')} not found or has no length; no quantities")
            return row
        if profile is None:
            self.notes.append(f"{eid}: profile {e.get('profile_id')} not found; no quantities")
            return row
        info = self.pinfo[e["profile_id"]]
        pts = offset_points(raw, e.get("start_offset"), e.get("end_offset"))
        L = _length(pts)
        # the height: the profile's, or the sloping top (and an attached underside) where a plane applies
        height, top_max = info.height, info.height
        if info.wall_like and (e.get("top") or e.get("top_attach")):
            if e.get("top_attach"):
                from .top_attach import resolve   # late: it reads path_points from this module
                e = resolve(e, self.root, warn=lambda m: self.notes.append(m))
            planes = wall_top.planes(e.get("top"), raw[0], raw[-1])
            if planes:
                height, top_max = self._mean_height(planes, pts, info.height)
        width = info.width
        row.update({"length_m": L, "height_m": height, "width_m": width, "face_area_m2": L * height})
        # hosted openings: width x height clipped to the wall
        cuts = []
        for oid, o in openings:
            w, h = o.get("width_m"), o.get("height_m")
            if not (_num(w) and w > 0 and _num(h) and h > 0 and _num(o.get("path_position"))):
                self.notes.append(f"{oid}: no width, height or position; not deducted from {eid}")
                continue
            opath = self.points.get(o.get("path_id")) or raw
            if not o["path_position"] < _length(opath):
                self.notes.append(f"{oid}: starts past the end of its path; not deducted from {eid}")
                continue
            sill = o.get("sill_height_m") if _num(o.get("sill_height_m")) else 0.0
            cuts.append((w, sill, sill + h))
        opening_area = sum(w * max(0.0, min(y1, height) - max(y0, 0.0)) for w, y0, y1 in cuts)
        row.update({"opening_area_m2": opening_area, "net_face_area_m2": L * height - opening_area})
        # quantities per layer
        qrows = []
        for layer, kind, poly in info.sections(height):
            vol = _area(poly) * L - sum(w * _area(_clip_y(poly, y0, y1)) for w, y0, y1 in cuts)
            qrows.append(self.add_quantity(eid, "elements", row["storey_id"], e.get("ifc_type"), layer.get("layer"),
                                           layer.get("name"), layer.get("function"), layer.get("material_id"),
                                           max(0.0, vol)))
        row.update(self.totals(qrows))
        # bounding box: the path offset to the section's faces, from its foot to its highest top
        left, right = info.origin_x - info.x_min, info.x_max - info.origin_x
        corners = []
        for a, b in zip(pts, pts[1:]):
            ux, uy = sp._unit(b[0] - a[0], b[1] - a[1])
            for p in (a, b):
                for off in (left, -right):
                    corners.append((p[0] - uy * off, p[1] + ux * off, p[2]))
        bb = _bbox(corners)
        bb["min_z"] += info.y_min
        bb["max_z"] = max(p[2] for p in pts) + (top_max if info.wall_like else info.y_max)
        row.update(bb)
        return row

    def _mean_height(self, planes, pts, profile_height):
        """The mean height of the top above the path, weighted by length, and the highest, sampled along it."""
        total = weight = 0.0
        best = -math.inf

        def h_at(x, y, z):
            top = wall_top.top_z(planes, x, y)
            return max(0.0, top - z) if top < math.inf else profile_height

        for a, b in zip(pts, pts[1:]):
            L = math.dist(a, b)
            if L <= EPS:
                continue
            n = max(1, math.ceil(L / SAMPLE_STEP))
            for i in range(n):
                t = (i + 0.5) / n
                total += h_at(*(a[k] + (b[k] - a[k]) * t for k in range(3))) * L / n
                weight += L / n
            best = max(best, h_at(*a), h_at(*b))
        if weight <= EPS:
            return profile_height, profile_height
        return total / weight, max(best, total / weight)

    def slab_row(self, sid, s, openings):
        row = {"storey_id": self.storey_of(sid, s), "opening_count": len(openings)}
        path = self.b.data["paths"].get(s.get("boundary_path_id"))
        poly = sp.path_polyline((path or {}).get("segments"), True)
        if len(poly) > 1 and math.dist(poly[0], poly[-1]) <= EPS:
            poly = poly[:-1]
        if len(poly) < 3:
            self.notes.append(f"{sid}: boundary path {s.get('boundary_path_id')} not found or encloses no area; "
                              "no quantities")
            return row
        gross = _area(poly)
        holes = 0.0
        for oid, o in openings:
            opath = self.b.data["paths"].get(o.get("boundary_path_id"))
            opoly = sp.path_polyline((opath or {}).get("segments"), True)
            if len(opoly) < 3:
                self.notes.append(f"{oid}: boundary path not found or encloses no area; not deducted from {sid}")
                continue
            holes += _area(opoly[:-1] if math.dist(opoly[0], opoly[-1]) <= EPS else opoly)
        holes = min(gross, holes)
        area = gross - holes
        thickness = s.get("thickness_m") if _num(s.get("thickness_m")) else None
        row.update({"area_m2": area, "gross_area_m2": gross, "opening_area_m2": holes,
                    "perimeter_m": sp._perimeter(poly)})
        top = s.get("elevation_m") if _num(s.get("elevation_m")) else 0.0
        bb = _bbox([(x, y, top) for x, y in poly])
        bb["min_z"] = top - (thickness or 0.0)
        sloped, planes = False, []   # a roof slab with edge slopes (#338): thickness_m is vertical, so area x thickness holds
        if has_edge_slopes(s):
            roof = roof_faces(s, path)
            sloped = "faces" in roof
            if sloped:
                bb["max_z"] = top + roof["rise"]
                planes = wall_top.planes(roof_underside({**s, "thickness_m": 0.0}, path)["planes"], None, None)
            else:
                self.notes.append(f"{sid}: edge slopes give no roof ({roof['error']}); measured flat")
        row.update(bb)
        self.slab_info[sid] = (poly, top, thickness or 0.0, planes)
        qrows = []
        profile = self.b.data["profiles"].get(s.get("profile_id")) if s.get("profile_id") else None
        stacked = bool(profile) and profile.get("profile_type") == "slab" and \
            profile.get("alignment") in ("top-face", "bottom-face")
        if s.get("profile_id") and not stacked:
            self.notes.append(f"{sid}: profile {s['profile_id']} is missing or not aligned to a face; counted as a "
                              "plain slab")
        if stacked:
            cursor = 0.0
            for l in profile.get("assembly") or ():
                if not isinstance(l, dict) or l.get("type") == "region":
                    continue
                t = l.get("thickness")
                if not (_num(t) and t > 0):
                    continue
                cursor += t
                qrows.append(self.add_quantity(sid, "slabs", row["storey_id"], s.get("ifc_type"), l.get("layer"),
                                               l.get("name"), l.get("function"), l.get("material_id")
                                               or s.get("material_id"), area * t))
            regions = any(isinstance(l, dict) and l.get("type") == "region" for l in profile.get("assembly") or ())
            if regions and sloped:
                self.notes.append(f"{sid}: the region layers of its profile cannot be laid on a slope; not counted")
            elif regions:
                try:
                    from .slab_profile import slab_region_pieces   # late: it imports IfcOpenShell
                    laid = slab_region_pieces(s, [{"x": x, "y": y} for x, y in poly], profile)
                except (KeyError, TypeError, ValueError) as exc:
                    self.notes.append(f"{sid}: region pieces not laid ({exc}); not counted")
                    laid = {"pieces": [], "warnings": []}
                self.notes.extend(laid["warnings"])
                by_layer = {}
                for piece in laid["pieces"]:
                    length = math.hypot(piece["end"]["x"] - piece["start"]["x"], piece["end"]["y"] - piece["start"]["y"])
                    vol = _area([(v["x"], v["y"]) for v in piece["section"]]) * length
                    by_layer[piece["layer"]] = by_layer.get(piece["layer"], 0.0) + vol
                asm = profile.get("assembly")
                for idx, vol in by_layer.items():
                    l = asm[idx]
                    qrows.append(self.add_quantity(sid, "slabs", row["storey_id"], s.get("ifc_type"), l.get("layer"),
                                                   l.get("name"), l.get("function"),
                                                   l.get("material_id") or s.get("material_id"), vol))
                if by_layer and openings:
                    self.notes.append(f"{sid}: region pieces are counted whole; its openings are not taken out of them")
        elif thickness:
            qrows.append(self.add_quantity(sid, "slabs", row["storey_id"], s.get("ifc_type"), None, None,
                                           s.get("function"), s.get("material_id"), area * thickness))
        else:
            self.notes.append(f"{sid}: no thickness_m; no volume")
        row.update(self.totals(qrows))
        return row

    def opening_row(self, oid, o):
        d = self.b.data
        host = o.get("host_element_id")
        host_type = "element" if host in d["elements"] else "slab" if host in d["slabs"] else None
        host_ent = d["elements"].get(host) or d["slabs"].get(host) or {}
        storey = self.storey_of(host, host_ent) if host_type else None
        row = {"host_id": host, "host_type": host_type, "storey_id": storey or self.storey_of(oid, o)}
        if o.get("boundary_path_id"):
            opath = d["paths"].get(o["boundary_path_id"])
            poly = sp.path_polyline((opath or {}).get("segments"), True)
            if len(poly) > 1 and math.dist(poly[0], poly[-1]) <= EPS:
                poly = poly[:-1]
            if len(poly) >= 3:
                row["area_m2"] = _area(poly)
                row["x"] = sum(p[0] for p in poly) / len(poly)
                row["y"] = sum(p[1] for p in poly) / len(poly)
                _, top, thickness, planes = self.slab_info.get(host, (None, 0.0, 0.0, []))
                # the slab's top at the outline's corners: a roof slab's (#338) varies, a flat one's does not
                tops = [z if z < math.inf else top for z in (wall_top.top_z(planes, x, y) for x, y in poly)]
                bb = _bbox([(x, y, z) for (x, y), z in zip(poly, tops)])
                bb["min_z"] -= thickness
                row["z"] = bb["min_z"]
                row.update(bb)
            return row
        w, h = o.get("width_m"), o.get("height_m")
        if _num(w) and _num(h):
            row["area_m2"] = w * h
        pts = self.points.get(o.get("path_id")) or self.points.get(host_ent.get("path_id"))
        pos = o.get("path_position")
        if pts and _num(pos):
            sill = o.get("sill_height_m") if _num(o.get("sill_height_m")) else 0.0
            p, _ = point_at(pts, pos)
            row.update({"x": p[0], "y": p[1], "z": p[2] + sill})
            if _num(w) and _num(h):
                info = self.pinfo.get(host_ent.get("profile_id"))
                left, right = (info.origin_x - info.x_min, info.x_max - info.origin_x) if info else (0.0, 0.0)
                corners = []
                for s in (pos, pos + w):
                    q, (ux, uy) = point_at(pts, s)
                    for off in (left, -right):
                        corners.append((q[0] - uy * off, q[1] + ux * off, q[2]))
                bb = _bbox(corners)
                bb["min_z"], bb["max_z"] = p[2] + sill, p[2] + sill + h
                row.update(bb)
        return row

    def _symbol_quantities(self, eid, table, ent, symbol, overrides, count):
        qrows = []
        for i, part in enumerate(symbol_parts(symbol, overrides)):
            v = part_volume(part)
            if v is None:
                self.notes.append(f"{eid}: part {part.get('name') or i + 1} is a {part.get('shape')}, not counted")
                continue
            qrows.append(self.add_quantity(eid, table, self.storey_of(eid, ent), ent.get("ifc_type") or
                                           symbol.get("ifc_type"), i + 1, part.get("name"), None,
                                           part.get("material_id"), v * count))
        return self.totals(qrows)

    def object_row(self, oid, o):
        row = {"storey_id": self.storey_of(oid, o)}
        arr = o.get("array") or {}
        n = lambda v: v if isinstance(v, int) and not isinstance(v, bool) and v > 0 else 1
        row["count"] = n(arr.get("count_along")) * n(arr.get("count_up"))
        pts = self.points.get(o.get("path_id"))
        if isinstance(o.get("position"), dict):   # a free-standing object (#316): its position, z absolute
            row.update({k: o["position"].get(k) if _num(o["position"].get(k)) else None for k in "xyz"})
        elif pts and _num(o.get("path_position")):
            p, _ = point_at(pts, o["path_position"])
            base = o.get("base_height_m") if _num(o.get("base_height_m")) else 0.0
            row.update({"x": p[0], "y": p[1], "z": p[2] + base})
        symbol = self.b.data["symbols"].get(o.get("symbol_id"))
        if symbol is None:
            self.notes.append(f"{oid}: symbol {o.get('symbol_id')} not found; no quantities")
        else:
            row.update(self._symbol_quantities(oid, "objects", o, symbol, o.get("parameter_overrides"), row["count"]))
        return row

    def array_row(self, aid, a):
        pts = self.points.get(a.get("path_id"))
        length = _length(pts) if pts else None
        row = {"path_length_m": length, "count": array_count(a, length) if length is not None else None}
        symbol = self.b.data["symbols"].get(a.get("source_id"))
        if symbol is None:
            self.notes.append(f"{aid}: source {a.get('source_id')} is not a symbol in the bundle; no quantities")
        elif row["count"]:
            row.update(self._symbol_quantities(aid, "arrays", a, symbol, {}, row["count"]))
        return row

    def space_rows(self):
        if not self.b.data["spaces"]:
            return []
        try:
            derived = sp.derive_bundle_spaces(self.root)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            self.notes.append(f"space boundaries not derived ({exc})")
            derived = {}
        out = []
        for sid, s in self.b.data["spaces"].items():
            r = derived.get(sid) or {}
            net, h = r.get("net_area_m2"), r.get("height_m")
            out.append((sid, s, {"status": r.get("status"), "net_area_m2": net, "gross_area_m2": r.get("gross_area_m2"),
                                 "net_perimeter_m": r.get("net_perimeter_m"), "height_m": h,
                                 "volume_m3": net * h if net is not None and h is not None else None}))
        return out

    def storey_rows(self):
        nodes = {}

        def walk(node):
            if isinstance(node, dict):
                if node.get("type") == "Storey" and isinstance(node.get("id"), str):
                    nodes.setdefault(node["id"], node)
                for c in node.get("children") or ():
                    walk(c)

        walk(self.b.model.get("hierarchy"))
        counts = {}
        for table in ("elements", "slabs", "objects", "openings"):
            for _, _, r in self.rows[table]:
                key = (r.get("storey_id"), table)
                counts[key] = counts.get(key, 0) + 1
        for _, s, _ in self.rows["spaces"]:
            key = (s.get("storey_id"), "spaces")
            counts[key] = counts.get(key, 0) + 1
        out = []
        for sid in self.levels:
            node = nodes.get(sid) or self.b.data["groups"].get(sid) or {}
            out.append((sid, node, {
                "name": node.get("name") or node.get("description"), "description": node.get("description"),
                "elevation_m": self.levels[sid], "height_m": sp.storey_height(self.levels, sid),
                "source": "hierarchy" if sid in nodes else "group",
                **{f"{t[:-1]}_count": counts.get((sid, t), 0)
                   for t in ("elements", "slabs", "objects", "openings", "spaces")}}))
        return out


# ── the database ────────────────────────────────────────────────────────────

def _q(name):
    return '"' + str(name).replace('"', '""') + '"'


def _type_of(values):
    vals = [v for v in values if v is not None]
    if not vals:
        return None
    if all(isinstance(v, int) for v in vals):
        return I
    if all(isinstance(v, (int, float)) for v in vals):
        return R
    if all(isinstance(v, str) for v in vals):
        return T
    return A


def _create_table(con, name, rows):
    derived = DERIVED[name]
    dnames = {n.lower() for n, _ in derived}
    flat_rows = []
    order, canon = [], {}   # flattened column order; lower-case name -> the first spelling seen
    for eid, ent, d in rows:
        flat = flatten(ent) if isinstance(ent, dict) else {}
        merged = {}
        for k, v in flat.items():
            low = k.lower()
            if low in ("id", "json") or low in dnames:
                continue
            if low not in canon:
                canon[low] = k
                order.append(k)
            merged.setdefault(canon[low], v)
        flat_rows.append((eid, ent, merged, d))
    cols = [("id", T)]
    for k in order:
        t = _type_of(r[2].get(k) for r in flat_rows)
        cols.append((k, t or T))
    cols += derived
    cols.append(("json", T))
    decl = ", ".join(f"{_q(c)} {'' if t == A else t}".rstrip() for c, t in cols)
    con.execute(f"CREATE TABLE {_q(name)} ({decl})")
    _insert(con, name, cols, flat_rows, order)
    return cols


def _insert(con, name, cols, flat_rows, order=()):
    sql = f"INSERT INTO {_q(name)} VALUES ({', '.join('?' * len(cols))})"
    data = []
    for eid, ent, flat, d in flat_rows:
        vals = [eid]
        vals += [flat.get(k) for k in order]
        for c, _ in DERIVED[name]:
            v = d.get(c)
            vals.append(None if isinstance(v, float) and not math.isfinite(v) else v)
        vals.append(json.dumps(ent if ent is not None else d, ensure_ascii=False))
        data.append(vals)
    con.executemany(sql, data)


def _open(path):
    """The bundle as a folder: itself, or an archive unpacked for the length of a `with`."""
    if path.is_dir():
        return nullcontext(path)
    from .archive import open_bundle
    return open_bundle(path)


def _build(bundle_dir):
    from .archive import ArchiveError
    notes = [GROSS_NOTE]
    path = Path(bundle_dir)
    if not path.exists():
        raise QueryError(f"{bundle_dir} does not exist")
    con = sqlite3.connect(":memory:")
    try:
        with _open(path) as folder:
            builder = _Builder(Path(folder), notes)
            builder.build()
    except ArchiveError as exc:
        raise QueryError(f"cannot read {bundle_dir}: {exc}")
    schema = {}
    for name in DERIVED:
        schema[name] = _create_table(con, name, builder.rows[name])
    con.commit()
    return con, builder, schema


# ── net figures ─────────────────────────────────────────────────────────────

class _NetUnavailable(Exception):
    """Why the viewer's quantities could not be worked out."""


def _viewer_quantities(bundle_dir):
    """The document viewer/scripts/quantities.mjs prints for a bundle (OEBF_NODE names the node to use)."""
    node = os.environ.get("OEBF_NODE") or shutil.which("node")
    script = VIEWER_DIR / "scripts" / "quantities.mjs"
    if not script.is_file():
        raise _NetUnavailable(f"{script} not found (they need the OEBF repository, not only the Python package)")
    if not node:
        raise _NetUnavailable("node is not on PATH; install Node.js 20 or later")
    try:
        with _open(Path(bundle_dir)) as folder:
            run = subprocess.run([node, str(script), str(Path(folder).resolve())], capture_output=True, text=True,
                                 encoding="utf-8", timeout=NET_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise _NetUnavailable(f"node took longer than {NET_TIMEOUT} s")
    except OSError as exc:
        raise _NetUnavailable(f"node could not be run ({exc})")
    if run.returncode:
        lines = [l.strip() for l in run.stderr.splitlines() if l.strip()]
        why = next((l for l in lines if "Error" in l), lines[-1] if lines else f"exit code {run.returncode}")
        if "ERR_MODULE_NOT_FOUND" in run.stderr:
            why += f"; run 'npm install' in {VIEWER_DIR}"
        raise _NetUnavailable(why)
    try:
        return json.loads(run.stdout)
    except json.JSONDecodeError:
        raise _NetUnavailable("the viewer's quantities gave no readable result")


def _fill_net(con, bundle_dir, builder, schema):
    """Work out the net figures and write them into net_quantities and the net_* columns."""
    notes = builder.notes
    try:
        doc = _viewer_quantities(bundle_dir)
    except _NetUnavailable as exc:
        notes.append(f"Net figures not available, so net_* columns are NULL and net_quantities is empty: {exc}")
        return
    notes.append(NET_NOTE)
    notes.extend(f"net: {n}" for n in doc["notes"])
    notes.extend(f"net: {k['id']}: {k['reason']}" for k in doc["skipped"])
    rows, by_entity = builder.net_rows(doc["parts"]), {}
    for row in rows:
        by_entity.setdefault((row["entity_table"], row["entity_id"]), []).append(row)
    _insert(con, "net_quantities", schema["net_quantities"],
            [(f"{r['entity_id']}/{n}", None, {}, r) for n, r in enumerate(rows, 1)])
    sets = ", ".join(f"{c} = ?" for c, _ in NET)
    for (table, eid), qrows in by_entity.items():
        t = builder.totals(qrows)
        con.execute(f"UPDATE {_q(table)} SET {sets} WHERE id = ?", [*(t[c] for c, _ in QTY), eid])
    for sid, a in doc["slabAreas"].items():
        con.execute("UPDATE slabs SET net_area_m2 = ? WHERE id = ?", (a["netAreaM2"], sid))
    con.commit()


def _reads_net(con, sql):
    """Whether a statement reads a net figure: SQLite names each table and column as it compiles the statement, so a
    `SELECT *` counts and a mention in a string does not."""
    found = []

    def watch(action, arg1, arg2, dbname, source):
        if action == sqlite3.SQLITE_READ and (arg1 == "net_quantities" or (arg1 in NET_TABLES and arg2.startswith("net_")
                                                                         and arg2 != "net_face_area_m2")):
            found.append(arg2)
        return _authorise(action, arg1, arg2, dbname, source)

    con.set_authorizer(watch)
    try:
        con.execute("EXPLAIN " + sql.lstrip("; \t\r\n")).close()
    except sqlite3.Error:
        pass   # running the statement itself reports it
    finally:
        con.set_authorizer(None)
    return bool(found)


def build_database(bundle_dir, net=False):
    """The bundle as an in-memory SQLite database (one table per entity type) and the notes made reading it. The net
    figures are worked out, through node, only with `net`; else they are NULL."""
    con, builder, schema = _build(bundle_dir)
    if net:
        _fill_net(con, bundle_dir, builder, schema)
    return con, builder.notes


_ALLOWED = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, sqlite3.SQLITE_RECURSIVE}
_READ_PRAGMAS = {"table_info", "table_xinfo", "table_list", "index_list", "function_list"}


def _authorise(action, arg1, arg2, dbname, source):
    if action in _ALLOWED:
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_PRAGMA and str(arg1).lower() in _READ_PRAGMAS and arg2 is None:
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


def _clean(v):
    if isinstance(v, float) and not math.isfinite(v):
        return None
    if isinstance(v, bytes):
        return v.hex()
    return v


def run_query(bundle_dir, sql, limit=None):
    """Run one read-only SQL statement on the bundle's database.

    {"columns": [...], "rows": [[...], ...], "row_count": n, "notes": [...]}; row_count is the number of rows the
    statement gave, rows at most `limit` of them (a note says so when they are cut). Raises QueryError."""
    if not isinstance(sql, str) or not sql.strip().rstrip(";").strip():
        raise QueryError("no SQL statement given")
    con, builder, schema = _build(bundle_dir)
    notes = builder.notes
    try:
        if _reads_net(con, sql):
            _fill_net(con, bundle_dir, builder, schema)
        con.execute("PRAGMA query_only = ON")
        con.set_authorizer(_authorise)
        try:
            cur = con.execute(sql)
            rows = cur.fetchall()
        except sqlite3.ProgrammingError as exc:
            if "one statement" in str(exc):
                raise QueryError("only one SQL statement may be run at a time")
            raise QueryError(str(exc))
        except sqlite3.DatabaseError as exc:
            msg = str(exc)
            if "not authorized" in msg or "readonly" in msg or "read-only" in msg:
                msg += " (only read-only SELECT statements may be run)"
            raise QueryError(msg)
        columns = [c[0] for c in cur.description] if cur.description else []
    finally:
        con.close()
    total = len(rows)
    if limit is not None and total > limit:
        rows = rows[:limit]
        notes.append(f"showing {limit} of {total} rows")
    return {"columns": columns, "rows": [[_clean(v) for v in r] for r in rows], "row_count": total, "notes": notes}


def describe(bundle_dir):
    """The tables of the bundle's database: {"tables": {name: {"description", "columns": [[name, type], ...]}},
    "notes": [...]}."""
    con, builder, schema = _build(bundle_dir)
    con.close()
    tables = {name: {"description": DESCRIPTIONS[name], "columns": [[c, t] for c, t in cols]}
              for name, cols in schema.items()}
    return {"tables": tables, "notes": builder.notes}
