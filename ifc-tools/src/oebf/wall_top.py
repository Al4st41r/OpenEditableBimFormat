"""Sloping wall tops (#187): an element's optional `top`, as viewer/src/geometry/wallTop.js reads it.

`top` is one plane or a list of planes; the wall's top is the lowest of them at each point in plan, and it sets the
wall's height. A plane is either {"type": "plane", "height_at_start_m", "height_at_end_m"} (heights above the path's
first and last points, the plane running straight between them and level at right angles to the line joining them in
plan) or {"type": "plane", "point": {x, y, z}, "normal": {x, y, z}} in model coordinates.

Either form may carry a `boundary` (#222): a plan polygon [{x, y}, ...] in model coordinates, at least three points.
The plane then applies only inside it (an IfcPolygonalBoundedHalfSpace with a vertical prism). The top at a point is
the lowest of the planes that apply there; a point no plane covers is not cut. A bounded plane only cuts the wall down
(max_above leaves it out), so where only bounded planes apply the wall keeps its profile height.
"""

import math


def _boundary(t):
    """A plane's boundary as [(x, y), ...], or None for none (or fewer than three points)."""
    pts = [(float(p["x"]), float(p["y"])) for p in t.get("boundary") or []
           if isinstance(p, dict) and isinstance(p.get("x"), (int, float)) and isinstance(p.get("y"), (int, float))]
    return pts if len(pts) >= 3 else None


def inside_polygon(poly, x, y):
    """Whether (x, y) lies inside a plan polygon [(x, y), ...] (even-odd; a point on an edge may fall either way)."""
    hit = False
    for (ax, ay), (bx, by) in zip(poly[-1:] + poly[:-1], poly):
        if (ay > y) != (by > y) and x < ax + (bx - ax) * (y - ay) / (by - ay):
            hit = not hit
    return hit


def boundary_of(plane):
    """The plane's plan boundary [(x, y), ...], or None when it applies everywhere."""
    return plane[2] if len(plane) > 2 else None


def applies(plane, x, y):
    bound = boundary_of(plane)
    return bound is None or inside_polygon(bound, x, y)


def planes(top, first, last):
    """The top as [(point, normal, boundary)] (point and normal 3-tuples in model coordinates, the normal unit and
    pointing up; boundary a plan polygon [(x, y), ...] or None). `first` and `last` are the path's first and last
    points as (x, y, z). Vertical planes are left out."""
    if not top:
        return []
    out = []
    for t in top if isinstance(top, list) else [top]:
        if not isinstance(t, dict):
            continue
        if "point" in t and "normal" in t:
            n = [float(t["normal"].get(k, 0.0)) for k in "xyz"]
            length = math.hypot(*n)
            if length < 1e-12:
                continue
            n = [v / length for v in n]
            if n[2] < 0:
                n = [-v for v in n]
            if n[2] < 1e-6:
                continue
            out.append((tuple(float(t["point"].get(k, 0.0)) for k in "xyz"), tuple(n), _boundary(t)))
            continue
        h0, h1 = t.get("height_at_start_m"), t.get("height_at_end_m")
        if not isinstance(h0, (int, float)) or not isinstance(h1, (int, float)):
            continue
        dx, dy = last[0] - first[0], last[1] - first[1]
        length = math.hypot(dx, dy)
        z0, z1 = first[2] + h0, last[2] + h1
        if length < 1e-9:
            if abs(z0 - z1) < 1e-9:
                out.append(((first[0], first[1], z0), (0.0, 0.0, 1.0), _boundary(t)))
            continue
        slope = (z1 - z0) / length
        n = (-slope * dx / length, -slope * dy / length, 1.0)
        k = math.hypot(*n)
        out.append(((first[0], first[1], z0), tuple(v / k for v in n), _boundary(t)))
    return out


def plane_z(plane, x, y):
    (px, py, pz), (nx, ny, nz) = plane[0], plane[1]
    return pz - (nx * (x - px) + ny * (y - py)) / nz


def top_z(plane_list, x, y):
    """The top at (x, y): the lowest of the planes that apply there (inf when none does: the wall is not cut)."""
    return min((plane_z(p, x, y) for p in plane_list if applies(p, x, y)), default=math.inf)


def max_above(plane_list, points, reach, step=0.05):
    """The highest the top rises above a polyline of (x, y, z) points, sampled every `step` metres along it and `reach`
    either side in plan: a height that the wall's body must reach before it is clipped to the top (too tall is
    harmless). Bounded planes only cut down (#222), so only the unbounded ones count: -inf when there are none, and
    the wall then keeps its profile height."""
    plane_list = [p for p in plane_list if boundary_of(p) is None]
    if not plane_list:
        return -math.inf
    best = -math.inf
    for a, b in zip(points, points[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        bx, by = (dy / length, -dx / length) if length > 1e-12 else (0.0, 0.0)
        n = max(1, math.ceil(length / step))
        for i in range(n + 1):
            t = i / n
            x, y, z = a[0] + dx * t, a[1] + dy * t, a[2] + (b[2] - a[2]) * t
            for s in (-reach, 0.0, reach):
                best = max(best, top_z(plane_list, x + bx * s, y + by * s) - z)
    return best


def to_json(plane_list, first, last, straight):
    """The element's `top` for planes read from an IFC: the start/end form for a plane level across a straight wall
    (its normal's plan part along the wall), else point and normal. One plane gives an object, several a list. A
    plane given as (point, normal, boundary) keeps its plan boundary (#222)."""
    dx, dy = last[0] - first[0], last[1] - first[1]
    length = math.hypot(dx, dy)
    out = []
    for plane in plane_list:
        (px, py, pz), (nx, ny, nz) = plane[0], plane[1]
        along = straight and length > 1e-9 and abs(nx * dy - ny * dx) / length < 1e-6
        if along:
            item = {"type": "plane",
                    "height_at_start_m": round(plane_z(plane, first[0], first[1]) - first[2], 6),
                    "height_at_end_m": round(plane_z(plane, last[0], last[1]) - last[2], 6)}
        else:
            item = {"type": "plane",
                    "point": {"x": round(px, 6), "y": round(py, 6), "z": round(pz, 6)},
                    "normal": {"x": round(nx, 6), "y": round(ny, 6), "z": round(nz, 6)}}
        bound = boundary_of(plane)
        if bound is not None and len(bound) >= 3:   # a bounded clip (#222)
            item["boundary"] = [{"x": round(float(x), 6) + 0.0, "y": round(float(y), 6) + 0.0} for x, y in bound]
        out.append(item)
    return out[0] if len(out) == 1 else out
