"""Measure an opening or hosted object again along another path (#388).

A wall of a later IFC file that has the GlobalId of one in the bundle is dropped, but a new opening, door or window on
it is kept, and its distance along the later file's version of the wall means nothing on the kept path when the two
start at different points or run in opposite directions. The browser importer follows the same rules; the cases of
fixtures/geo/merge-remeasure.json are shared with it.
"""
import math

from .query import path_points
from .rules import _num, _path_readable

ARC_CHORDS = 32        # as the viewer's parsePath
MIN_PLAN_RUN = 1e-9
BEYOND_M = 0.001


def _polyline(path):
    """The path as a 3D polyline, None when it cannot be measured along (in plan)."""
    if not _path_readable(path):
        return None
    pts = path_points(path, ARC_CHORDS)
    if len(pts) < 2 or all(math.dist(a[:2], b[:2]) <= MIN_PLAN_RUN for a, b in zip(pts, pts[1:])):
        return None
    return pts


def _point_at(pts, s):
    """The point `s` along the polyline, on the first or last segment run on when `s` is outside it."""
    run = 0.0
    for i, (a, b) in enumerate(zip(pts, pts[1:])):
        length = math.dist(a, b)
        if s <= run + length or i == len(pts) - 2:
            t = (s - run) / length
            return tuple(p + t * (q - p) for p, q in zip(a, b))
        run += length


def _nearest(pts, closed, point):
    """(distance along, z) of the place on the polyline nearest to `point` in plan."""
    best, run = None, 0.0
    for i, (a, b) in enumerate(zip(pts, pts[1:])):
        length = math.dist(a, b)
        dx, dy = b[0] - a[0], b[1] - a[1]
        plan = math.hypot(dx, dy)
        if plan > MIN_PLAN_RUN:
            px, py = point[0] - a[0], point[1] - a[1]
            t = (px * dx + py * dy) / (plan * plan)
            score = abs(px * dy - py * dx) / plan + max(0.0, -t, t - 1) * plan
            if best is None or score < best[0] - MIN_PLAN_RUN:   # the first on a tie
                if closed or i > 0:
                    t = max(t, 0.0)
                if closed or i < len(pts) - 2:
                    t = min(t, 1.0)
                best = (score, run + t * length, a[2] + t * (b[2] - a[2]))
        run += length
    return best[1], best[2]


def _round(value) -> float:
    return round(value, 4) + 0.0   # no negative zero


def remeasure(folder, doc, from_path, to_path):
    """`doc` (an entity of `folder`, "openings" or "objects") whose `path_position` is along `from_path`, measured
    along `to_path` instead, its heights keeping their world level. Returns (new doc, beyond), `beyond` when it lies
    past an end of `to_path`, or None when it cannot be measured. Nothing passed in is changed."""
    source, target = _polyline(from_path), _polyline(to_path)
    opening = folder == "openings"
    position, width = doc.get("path_position"), doc.get("width_m") if opening else 0.0
    if source is None or target is None or not _num(position) or not _num(width):
        return None
    if source == target:
        return dict(doc), False
    half = width / 2
    point = _point_at(source, position + half)
    at, z = _nearest(target, bool(to_path.get("closed")), point)
    start = at - half
    length = sum(math.dist(a, b) for a, b in zip(target, target[1:]))
    out = {**doc, "path_position": _round(start)}
    key = "sill_height_m" if opening else "base_height_m"
    if opening or key in doc:
        height = doc.get(key, 0.0)
        if not _num(height):
            return None
        out[key] = _round(max(0.0, height + point[2] - z))
    return out, start < -BEYOND_M or start + width > length + BEYOND_M
