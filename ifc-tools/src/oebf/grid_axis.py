"""Where two grid axes meet (#389). Python twin of intersectAxes, axesProblem and isDrawable in
viewer/src/grid/gridAxis.js: the same rules, tolerances and messages; cases shared in fixtures/grid/axis-intersections.json.

'y' runs north-south at x = offset_m, 'x' east-west at y = offset_m; 'radial' is a line from `origin` at `angle_deg`
(anticlockwise from +X); 'arc' is a circle about `origin` of radius `radius_m`; `origin` is (0, 0) when absent.
Straight axes meet as endless lines, a radial axis included; against an arc a radial axis is a ray."""
import math

_PARALLEL = 1e-6       # sine of the angle between two axes
_SAME_POINT_M = 1e-6


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _finite(value) -> bool:
    return _number(value) and math.isfinite(value)


def _origin(axis) -> tuple:
    origin = axis.get("origin")
    origin = origin if isinstance(origin, dict) else {}
    return tuple(0 if origin.get(k) is None else origin[k] for k in ("x", "y"))


def is_drawable(axis) -> bool:
    """Can the axis be drawn and used: a known direction with the numbers it needs."""
    if not isinstance(axis, dict):
        return False
    direction = axis.get("direction")
    if direction in ("x", "y"):
        return _finite(axis.get("offset_m"))
    if direction == "radial":
        return _finite(axis.get("angle_deg")) and all(map(_finite, _origin(axis)))
    radius = axis.get("radius_m")
    return direction == "arc" and _number(radius) and radius > 0 and all(map(_finite, _origin(axis)))


def _line(axis) -> tuple:
    """A straight axis as (point, unit direction) in plan."""
    direction = axis["direction"]
    if direction == "y":
        return (axis["offset_m"], 0), (0, 1)
    if direction == "x":
        return (0, axis["offset_m"]), (1, 0)
    t = axis["angle_deg"] * math.pi / 180
    return _origin(axis), (math.cos(t), math.sin(t))


def _cross(a, b) -> float:
    return a[0] * b[1] - a[1] * b[0]


def _arc_crossings(axis, arc) -> list:
    """Distances along a straight axis at which it meets an arc: none, one or two. A radial axis is a ray here."""
    (p, d), o = _line(axis), _origin(arc)
    w = (p[0] - o[0], p[1] - o[1])
    mid = -(w[0] * d[0] + w[1] * d[1])
    off = _cross(d, w)                             # signed distance of the arc's centre from the line
    radius = arc["radius_m"]
    gap = radius - abs(off)
    if gap < -_SAME_POINT_M:
        return []
    half = math.sqrt(max(0, radius * radius - off * off))
    ts = [mid] if gap <= _SAME_POINT_M else [mid - half, mid + half]
    return [t for t in ts if t >= -_SAME_POINT_M] if axis["direction"] == "radial" else ts


def _tidy(value) -> float:
    return math.floor(value * 1e9 + 0.5) / 1e9 + 0.0


def intersect_axes(a: dict, b: dict) -> tuple:
    """The plan point (x, y) where two axes of a grid meet. Raises ValueError when they do not meet, or meet at more
    than one point."""
    for axis in (a, b):
        if not is_drawable(axis):
            found = axis if isinstance(axis, dict) else {}
            raise ValueError(f'Axis "{found.get("id", "undefined")}" ({found.get("direction", "undefined")}) '
                             "is not a usable grid axis")
    names = f'Axes "{a.get("id", "undefined")}" and "{b.get("id", "undefined")}"'
    if a["direction"] == "arc" and b["direction"] == "arc":
        raise ValueError(f"{names} are both arcs; a point needs a straight or radial axis")
    line, other = (b, a) if a["direction"] == "arc" else (a, b)
    p, d = _line(line)
    if other["direction"] == "arc":
        ts = _arc_crossings(line, other)
    else:
        q, e = _line(other)
        c = _cross(d, e)
        if abs(c) < _PARALLEL:
            raise ValueError(f"{names} are parallel and do not intersect")
        ts = [_cross((q[0] - p[0], q[1] - p[1]), e) / c]
    if not ts:
        raise ValueError(f"{names} do not intersect")
    if len(ts) > 1:
        raise ValueError(f"{names} meet at two points, so they do not name one place")
    return _tidy(p[0] + ts[0] * d[0]), _tidy(p[1] + ts[0] * d[1])


def axes_problem(a: dict, b: dict) -> str | None:
    """Why two axes do not name one place, or None when they do."""
    try:
        intersect_axes(a, b)
    except ValueError as err:
        return str(err)
    return None
