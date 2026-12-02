"""Sloping wall tops (#187): an element's optional `top`, as viewer/src/geometry/wallTop.js reads it.

`top` is one plane or a list of planes; the wall's top is the lowest of them at each point in plan, and it sets the
wall's height. A plane is either {"type": "plane", "height_at_start_m", "height_at_end_m"} (heights above the path's
first and last points, the plane running straight between them and level at right angles to the line joining them in
plan) or {"type": "plane", "point": {x, y, z}, "normal": {x, y, z}} in model coordinates.

Either form may carry a `boundary` (#222): a plan polygon [{x, y}, ...] in model coordinates, at least three points.
The plane then applies only inside it (an IfcPolygonalBoundedHalfSpace with a vertical prism). The top at a point is
the lowest of the planes that apply there. A bounded plane sets the top inside its boundary, raising the wall as well
as lowering it, as an unbounded one does (#253); where no plane applies (outside every boundary, with no unbounded
plane) the wall keeps its profile height. An IFC clip cannot take the complement of a polygon, so an exporter holds the
parts of a raised wall outside every boundary at the profile height with level bounded clips (profile_height_caps).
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
    harmless). Bounded planes count where they apply (#253); a point that no plane covers is passed over: -inf when
    none is covered, and the wall then keeps its profile height."""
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
                top = top_z(plane_list, x + bx * s, y + by * s)
                if top < math.inf:
                    best = max(best, top - z)
    return best


def _edge_crossings(a, b, poly):
    """[(t, edge)] for each place the plan segment a-b crosses an edge of a polygon, t in (0, 1)."""
    out = []
    dx, dy = b[0] - a[0], b[1] - a[1]
    for (px, py), (qx, qy) in zip(poly[-1:] + poly[:-1], poly):
        ex, ey = qx - px, qy - py
        den = dx * ey - dy * ex
        if abs(den) < 1e-15:
            continue
        t = ((px - a[0]) * ey - (py - a[1]) * ex) / den
        s = ((px - a[0]) * dy - (py - a[1]) * dx) / den
        if 0 < t < 1 and 0 <= s <= 1:
            out.append((t, ((px, py), (qx, qy))))
    return out


def profile_height_caps(plane_list, points, profile_height, reach):
    """For an exporter (#253), as viewer/src/geometry/wallTop.js profileHeightCaps: where bounded planes raise a wall
    above its profile height and no unbounded plane covers the rest, level bounded planes (point, (0, 0, 1), boundary)
    at the profile height over the parts of the path outside every boundary. One per run of the path outside them, its
    plan polygon a strip `reach` either side of the path, ending on the boundary edge where the run meets one and
    running on `reach` past a path end; corners mitred (no mitre longer than ten times `reach`). Level at the profile
    height above the lowest point of the run. [] when there is an unbounded plane or no bounded one."""
    if not plane_list or any(boundary_of(p) is None for p in plane_list) or len(points) < 2:
        return []
    covered = lambda x, y: any(applies(p, x, y) for p in plane_list)
    legs = []
    for a, b in zip(points, points[1:]):
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        if length > 1e-9:
            legs.append((a, b, ((b[0] - a[0]) / length, (b[1] - a[1]) / length)))
    runs, start = [], None   # runs: [((leg, t, edge), (leg, t, edge))]
    for k, (a, b, _) in enumerate(legs):
        cuts = sorted((c for p in plane_list for c in _edge_crossings(a, b, boundary_of(p))), key=lambda c: c[0])
        stops = [(0.0, None), *cuts, (1.0, None)]
        for (t0, e0), (t1, _e1) in zip(stops, stops[1:]):
            if t1 - t0 < 1e-9:
                continue
            tm = (t0 + t1) / 2
            out = not covered(a[0] + (b[0] - a[0]) * tm, a[1] + (b[1] - a[1]) * tm)
            if out and start is None:
                start = (k, t0, e0)
            elif not out and start is not None:
                runs.append((start, (k, t0, e0)))
                start = None
    if start is not None:
        runs.append((start, (len(legs) - 1, 1.0, None)))

    def at(k, t):
        a, b, _ = legs[k]
        return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t

    def z_at(k, t):
        a, b, _ = legs[k]
        return a[2] + (b[2] - a[2]) * t

    def end_point(stop, o, sign):
        k, t, edge = stop
        a, _, (ux, uy) = legs[k]
        nx, ny = -uy, ux
        cx, cy = at(k, t)
        if edge is not None:
            (px, py), (qx, qy) = edge
            den = (qx - px) * nx + (qy - py) * ny
            if abs(den) > 1e-12:
                u = (o - ((px - a[0]) * nx + (py - a[1]) * ny)) / den
                x, y = px + (qx - px) * u, py + (qy - py) * u
                if abs((x - cx) * ux + (y - cy) * uy) <= 10 * reach:
                    return x, y
            return cx + nx * o, cy + ny * o
        return cx + nx * o + ux * reach * sign, cy + ny * o + uy * reach * sign

    def mitre(k, o):
        (_, _, d0), (v, _, d1) = legs[k - 1], legs[k]
        n0, n1 = (-d0[1], d0[0]), (-d1[1], d1[0])
        mx, my = n0[0] + n1[0], n0[1] + n1[1]
        ml = math.hypot(mx, my)
        cos = ml / 2
        if ml < 1e-9 or 1 / cos > 10:
            return [(v[0] + n0[0] * o, v[1] + n0[1] * o), (v[0] + n1[0] * o, v[1] + n1[1] * o)]
        return [(v[0] + mx / ml * o / cos, v[1] + my / ml * o / cos)]

    caps = []
    for first, last in runs:
        def side(o):
            pts = [end_point(first, o, -1)]
            for k in range(first[0] + 1, last[0] + 1):
                pts.extend(mitre(k, o))
            pts.append(end_point(last, o, 1))
            return pts
        z = min([z_at(first[0], first[1]), z_at(last[0], last[1])] + [legs[k][0][2] for k in range(first[0] + 1, last[0] + 1)])
        sx, sy = at(first[0], first[1])
        caps.append(((sx, sy, z + profile_height), (0.0, 0.0, 1.0), side(reach) + side(-reach)[::-1]))
    return caps


TOP_DECIMALS = 9   # #253: enough to strip floating-point noise; 6 lost a shallow slope's precision over a long wall



def _r(v):
    """A top value as written to JSON: TOP_DECIMALS decimals, and no negative zero."""
    return round(float(v), TOP_DECIMALS) + 0.0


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
                    "height_at_start_m": _r(plane_z(plane, first[0], first[1]) - first[2]),
                    "height_at_end_m": _r(plane_z(plane, last[0], last[1]) - last[2])}
        else:
            item = {"type": "plane",
                    "point": {"x": _r(px), "y": _r(py), "z": _r(pz)},
                    "normal": {"x": _r(nx), "y": _r(ny), "z": _r(nz)}}
        bound = boundary_of(plane)
        if bound is not None and len(bound) >= 3:   # a bounded clip (#222)
            item["boundary"] = [{"x": _r(x), "y": _r(y)} for x, y in bound]
        out.append(item)
    return out[0] if len(out) == 1 else out
