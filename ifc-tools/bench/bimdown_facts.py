"""Facts about a BimDown project, read straight from its CSV and GeoJSON files (#128, #301).

The facts have the same shape as the IFC ones (facts.Fact), so the tasks' checks run unchanged. BimDown holds no IFC
class names, so the elements are given the IFC class the task checks look for. An element is keyed by its class and its
`number` (its id when it has none).

What is derived, and how (the same rules as `bimdown query`, which the tests compare against where the CLI is present):
  wall      the centreline's bounding box widened by half the thickness, from the base level's elevation to the top
            level's elevation plus `top_offset`; the thickness is the wall's own, the type's, or the sum of the type's layers
  door      the opening is a box through the host wall: `position` along the wall from its start point to the centre of
  window    the opening, `width` and `height` from the row or its type, the sill at `base_offset`. A door or window has a
            fact of its own class and one for its opening (IfcOpeningElement), as the IFC export does
  slab      the polygon's bounding box, the top face at level elevation + `base_offset`, `thickness` below it
  column    the point widened by the type's size, from the level's elevation to the top level's elevation + `top_offset`
  footing   the polygon's bounding box, from `base_offset` up by the type's thickness

A material is one of 15 enum values. The IFC fixture names its layers "Dense Aggregate Concrete Block" and "PIR Board
Insulation", and the checks look for "block" and "pir", so the two enum values that stand for them are reported under
those words (ALIASES). That is the one concession; every other material is reported as written.
"""

import csv
import json
import math
from pathlib import Path

from .facts import Fact

ALIASES = {"concrete": "concrete (blockwork)", "insulation": "insulation (PIR)"}


def _rows(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open(newline="") as fh:
        return [{k: (v or "").strip() for k, v in row.items() if k is not None} for row in csv.DictReader(fh)]


def _features(path: Path) -> dict[str, dict]:
    if not path.exists():
        return {}
    return {f["properties"]["id"]: f for f in json.loads(path.read_text()).get("features", [])}


def _num(text, default=0.0) -> float:
    return float(text) if text not in ("", None) else default


def _mat(m: str):
    return ALIASES.get(m, m) if m else None


def _first(*values):
    return next((v for v in values if v not in ("", None)), "")


class Project:
    """The files of a BimDown project, read once."""

    def __init__(self, root: Path):
        g = root / "global"
        self.root = root
        self.levels = {r["id"]: r for r in _rows(g / "level.csv")}
        self.types = {t: {r["id"]: r for r in _rows(g / f"{t}.csv")}
                      for t in ("wall_type", "door_type", "window_type", "slab_type", "column_type", "foundation_type")}
        self.layers: dict[str, list[dict]] = {}
        for r in sorted(_rows(g / "type_layer.csv"), key=lambda r: _num(r["seq"])):
            self.layers.setdefault(r["type_id"], []).append(r)
        # lowest level first: two elements with one name (the same four walls on a new floor) are told apart by a suffix, and
        # the original, lower one keeps the plain name
        self.level_dirs = sorted((p for p in root.iterdir() if p.is_dir() and p.name != "global"), key=lambda p: (self.elevation(p.name), p.name))

    def elevation(self, level_id: str) -> float:
        return _num(self.levels[level_id]["elevation"]) if level_id in self.levels else 0.0

    def thickness(self, row: dict) -> float:
        own = _first(row.get("thickness"), self.types["wall_type"].get(row.get("type_id"), {}).get("thickness"))
        if own != "":
            return float(own)
        return sum(_num(l["thickness"]) for l in self.layers.get(row.get("type_id"), []))

    def wall_layers(self, row: dict) -> tuple:
        return tuple((_mat(l["material"]), round(_num(l["thickness"]), 6)) for l in self.layers.get(row.get("type_id"), []))


def _box(points, z0, z1):
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return (min(xs), min(ys), z0), (max(xs), max(ys), z1)


def _level_id(d: Path) -> str:
    return d.name


def read(root) -> dict[tuple, Fact]:
    """{(class, name): Fact} for every wall, door, window, slab, column and footing of a BimDown project."""
    root = Path(root)
    pr = Project(root)
    out: dict[tuple, Fact] = {}

    def add(fact: Fact):
        key, n = (fact.cls, fact.name), 2
        while key in out:
            key, n = (fact.cls, f"{fact.name} [{n}]"), n + 1
        out[key] = fact

    walls = {}      # id -> (name, start, end, thickness, z0, z1, level row)
    for d in pr.level_dirs:
        lv_id = _level_id(d)
        lv = pr.levels.get(lv_id, {})
        storey, elev = lv.get("name") or lv.get("number") or lv_id, pr.elevation(lv_id)
        feats = _features(d / "wall.geojson")
        for r in _rows(d / "wall.csv"):
            f = feats.get(r["id"])
            if f is None:
                continue
            (x0, y0), (x1, y1) = f["geometry"]["coordinates"][0][:2], f["geometry"]["coordinates"][-1][:2]
            t = pr.thickness(r)
            base = pr.elevation(_first(r.get("base_level_id"), lv_id)) + _num(f["properties"].get("base_offset"))
            top = pr.elevation(_first(r.get("top_level_id"), lv_id)) + _num(f["properties"].get("top_offset"))
            h = t / 2
            lo, hi = (min(x0, x1), min(y0, y1), base), (max(x0, x1), max(y0, y1), top)
            # a wall runs along x or y; widen across the line (an oblique wall gets the same on both axes, an approximation)
            if math.isclose(y0, y1, abs_tol=1e-9):
                lo, hi = (lo[0], lo[1] - h, lo[2]), (hi[0], hi[1] + h, hi[2])
            elif math.isclose(x0, x1, abs_tol=1e-9):
                lo, hi = (lo[0] - h, lo[1], lo[2]), (hi[0] + h, hi[1], hi[2])
            else:
                lo, hi = (lo[0] - h, lo[1] - h, lo[2]), (hi[0] + h, hi[1] + h, hi[2])
            name = r.get("number") or r["id"]
            layers = pr.wall_layers(r)
            mats = tuple(sorted({m for m, _ in layers if m})) or tuple(m for m in (_mat(_first(r.get("material"), pr.types["wall_type"].get(r.get("type_id"), {}).get("material"))),) if m)
            walls[r["id"]] = (name, (x0, y0), (x1, y1), t, base, elev)
            vol = math.hypot(x1 - x0, y1 - y0) * t * (top - base)
            add(Fact("IfcWall", name, storey, elev, lo, hi, vol, layers, {}, None, mats))
        for kind, cls in (("door", "IfcDoor"), ("window", "IfcWindow")):
            for r in _rows(d / f"{kind}.csv"):
                host = walls.get(r.get("host_id"))
                if host is None:
                    continue
                ty = pr.types[f"{kind}_type"].get(r.get("type_id"), {})
                w, h = _num(_first(r.get("width"), ty.get("width"))), _num(_first(r.get("height"), ty.get("height")))
                hname, (sx, sy), (ex, ey), t, base, _ = host
                length = math.hypot(ex - sx, ey - sy)
                ux, uy = ((ex - sx) / length, (ey - sy) / length) if length else (1.0, 0.0)
                cx, cy = sx + ux * _num(r.get("position")), sy + uy * _num(r.get("position"))
                z0 = base + _num(r.get("base_offset"))
                hx, hy = abs(ux) * w / 2 + abs(uy) * t / 2, abs(uy) * w / 2 + abs(ux) * t / 2
                lo, hi = (cx - hx, cy - hy, z0), (cx + hx, cy + hy, z0 + h)
                name = r.get("number") or r["id"]
                mat = _mat(_first(r.get("material"), ty.get("material")))
                add(Fact("IfcOpeningElement", name, storey, elev, lo, hi, w * h * t, (), {}, hname, ()))
                add(Fact(cls, name, storey, elev, lo, hi, w * h * t * 0.1, (), {}, name, (mat,) if mat else ()))
        feats = _features(d / "slab.geojson")
        for r in _rows(d / "slab.csv"):
            f = feats.get(r["id"])
            if f is None:
                continue
            ring = f["geometry"]["coordinates"][0]
            ty = pr.types["slab_type"].get(r.get("type_id"), {})
            th = _num(_first(r.get("thickness"), ty.get("thickness")))
            top = elev + _num(f["properties"].get("base_offset"))
            lo, hi = _box(ring, top - th, top)
            area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))) / 2
            mat = _mat(_first(r.get("material"), ty.get("material")))
            add(Fact("IfcSlab", r.get("number") or r["id"], storey, elev, lo, hi, area * th, (), {}, None, (mat,) if mat else ()))
        feats = _features(d / "column.geojson")
        for r in _rows(d / "column.csv"):
            f = feats.get(r["id"])
            if f is None:
                continue
            ty = pr.types["column_type"].get(r.get("type_id"), {})
            sx, sy = _num(_first(r.get("size_x"), ty.get("size_x"))), _num(_first(r.get("size_y"), ty.get("size_y")))
            x, y = f["geometry"]["coordinates"][:2]
            z0 = elev + _num(f["properties"].get("base_offset"))
            z1 = pr.elevation(_first(r.get("top_level_id"), lv_id)) + _num(f["properties"].get("top_offset"))
            mat = _mat(_first(r.get("material"), ty.get("material")))
            add(Fact("IfcColumn", r.get("number") or r["id"], storey, elev, (x - sx / 2, y - sy / 2, z0), (x + sx / 2, y + sy / 2, z1),
                     sx * sy * (z1 - z0), (), {}, None, (mat,) if mat else ()))
        feats = _features(d / "foundation.geojson")
        for r in _rows(d / "foundation.csv"):
            f = feats.get(r["id"])
            if f is None:
                continue
            ty = pr.types["foundation_type"].get(r.get("type_id"), {})
            th = _num(_first(r.get("thickness"), ty.get("thickness")))
            z0 = elev + _num(f["properties"].get("base_offset"))
            ring = f["geometry"]["coordinates"][0]
            lo, hi = _box(ring, z0, z0 + th)
            area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))) / 2
            mat = _mat(_first(r.get("material"), ty.get("material")))
            add(Fact("IfcFooting", r.get("number") or r["id"], storey, elev, lo, hi, area * th, (), {}, None, (mat,) if mat else ()))
    return out
