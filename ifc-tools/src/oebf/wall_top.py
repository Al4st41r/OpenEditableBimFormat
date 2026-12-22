"""Sloping wall tops (#187): an element's optional `top`, as viewer/src/geometry/wallTop.js reads it.

`top` is one plane or a list of planes; the wall's top is the lowest of them at each point in plan, and it sets the
wall's height. A plane is either {"type": "plane", "height_at_start_m", "height_at_end_m"} (heights above the path's
first and last points, the plane running straight between them and level at right angles to the line joining them in
plan; on a path with no horizontal run, a post, it is level at the start height, #288) or {"type": "plane", "point":
{x, y, z}, "normal": {x, y, z}} in model coordinates.

Either form may carry a `boundary` (#222): a plan polygon [{x, y}, ...] in model coordinates, at least three points.
The plane then applies only inside it (an IfcPolygonalBoundedHalfSpace with a vertical prism). The top at a point is
the lowest of the planes that apply there. A bounded plane sets the top inside its boundary, raising the wall as well
as lowering it, as an unbounded one does (#253); where no plane applies (outside every boundary, with no unbounded
plane) the wall keeps its profile height. An IFC clip cannot take the complement of a polygon, so an exporter holds the
parts of a raised wall outside every boundary at the profile height with bounded clips (profile_height_caps), which
run along each leg's slope (#257).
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


ON_EDGE_M = 1e-5   # metres within which a point on the edge of a boundary counts as inside it, as wallTop.js


def on_polygon_edge(poly, x, y):
    """Whether (x, y) lies on an edge of a plan polygon, so that planes that share an edge leave no gap between them
    (#338)."""
    for (ax, ay), (bx, by) in zip(poly[-1:] + poly[:-1], poly):
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = min(1.0, max(0.0, ((x - ax) * dx + (y - ay) * dy) / l2)) if l2 > 0 else 0.0
        if math.hypot(ax + dx * t - x, ay + dy * t - y) < ON_EDGE_M:
            return True
    return False


def applies(plane, x, y):
    """Whether a plane applies at (x, y): everywhere, or inside its boundary or on the edge of it."""
    bound = boundary_of(plane)
    return bound is None or inside_polygon(bound, x, y) or on_polygon_edge(bound, x, y)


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


def _peaks(plane_list, a, u, length, reach):
    """The plan points of a leg's strip (from `a` along the unit direction `u`, `reach` either side) where the lowest
    of several planes can peak between samples: where the lines along which two planes meet cross each other or the
    strip's sides (#338: a ridge or the top of a hip)."""
    (ux, uy), (nx, ny) = u, (-u[1], u[0])
    lines = [(0.0, 1.0, -reach), (0.0, 1.0, reach), (1.0, 0.0, 0.0), (1.0, 0.0, length)]   # c0 s + c1 o = c2
    sides = len(lines)
    heights = []   # each plane as z = g0 s + g1 o + z0, s along the leg and o across it
    for p in plane_list:
        gx, gy = -p[1][0] / p[1][2], -p[1][1] / p[1][2]
        heights.append((gx * ux + gy * uy, gx * nx + gy * ny, plane_z(p, a[0], a[1])))
    corners = [(s, o) for s in (0.0, length) for o in (-reach, reach)]
    for i, p in enumerate(heights):
        for q in heights[i + 1:]:
            line = (p[0] - q[0], p[1] - q[1], q[2] - p[2])
            at = [line[0] * s + line[1] * o - line[2] for s, o in corners]
            if min(at) <= 0 <= max(at) and math.hypot(*line[:2]) > 1e-9 and line not in lines:
                lines.append(line)
    out = []
    for i, (a0, a1, a2) in enumerate(lines):
        for b0, b1, b2 in lines[max(i + 1, sides):]:
            det = a0 * b1 - a1 * b0
            if abs(det) < 1e-12:
                continue
            s, o = (a2 * b1 - a1 * b2) / det, (a0 * b2 - a2 * b0) / det
            if -1e-9 <= s <= length + 1e-9 and -reach - 1e-9 <= o <= reach + 1e-9:
                out.append((s, a[0] + ux * s + nx * o, a[1] + uy * s + ny * o))
    return out


def max_above(plane_list, points, reach, step=0.05):
    """The highest the top rises above a polyline of (x, y, z) points, sampled every `step` metres along it and `reach`
    either side in plan, and where planes meet between the samples: a height that the wall's body must reach before it
    is clipped to the top (too tall is harmless). Bounded planes count where they apply (#253); a point that no plane covers is passed over: -inf when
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
        if len(plane_list) > 1 and length > 1e-12:
            for s, x, y in _peaks(plane_list, a, (dx / length, dy / length), length, reach):
                top = top_z(plane_list, x, y)
                if top < math.inf:
                    best = max(best, top - a[2] - (b[2] - a[2]) * s / length)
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


def _clip_half(poly, f):
    """The part of a convex plan polygon [(x, y)] where f(x, y) >= 0, f linear (Sutherland-Hodgman)."""
    out = []
    for p, q in zip(poly, poly[1:] + poly[:1]):
        fp, fq = f(*p), f(*q)
        if fp >= 0:
            out.append(p)
        if (fp >= 0) != (fq >= 0):
            u = fp / (fp - fq)
            out.append((p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u))
    return out


def _area(poly):
    return sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(poly, poly[1:] + poly[:1])) / 2


def _convex_ccw(poly):
    """The polygon counter-clockwise if it is convex, else None."""
    pts = poly if _area(poly) >= 0 else poly[::-1]
    n = len(pts)
    for i in range(n):
        (ax, ay), (bx, by), (cx, cy) = pts[i - 1], pts[i], pts[(i + 1) % n]
        if (bx - ax) * (cy - by) - (by - ay) * (cx - bx) < -1e-12:
            return None
    return pts


_CAP_AREA = 1e-9   # m²: less than this is a shared edge, not an overlap


def _minus_convex(poly, bound):
    """A convex polygon less a convex ccw one, as convex pieces (the part outside each edge in turn)."""
    inside = lambda a, b: (lambda x, y: (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]))
    edges = list(zip(bound, bound[1:] + bound[:1]))
    common = poly
    for a, b in edges:
        common = _clip_half(common, inside(a, b)) if len(common) >= 3 else []
    if len(common) < 3 or abs(_area(common)) < _CAP_AREA:
        return [poly]
    out, rest = [], poly
    for a, b in edges:
        f = inside(a, b)
        piece = _clip_half(rest, lambda x, y: -f(x, y))
        if len(piece) >= 3 and abs(_area(piece)) >= _CAP_AREA:
            out.append(piece)
        rest = _clip_half(rest, f)
        if len(rest) < 3:
            break
    return out


def _cross3(a, b, c):
    """Twice the signed area of the triangle a, b, c: positive when counter-clockwise."""
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _tidy(poly):
    """A polygon's points without repeats and without points on a straight run between their neighbours."""
    scale = max(1e-9, *(max(abs(x), abs(y)) for x, y in poly))
    eps = 1e-12 * scale * scale
    n = len(poly)
    pts = [p for i, p in enumerate(poly)
           if abs(p[0] - poly[(i + 1) % n][0]) > 1e-12 * scale or abs(p[1] - poly[(i + 1) % n][1]) > 1e-12 * scale]
    changed = True
    while changed and len(pts) > 3:
        changed = False
        for i in range(len(pts)):
            if abs(_cross3(pts[i - 1], pts[i], pts[(i + 1) % len(pts)])) <= eps:
                del pts[i]
                changed = True
                break
    return pts


def _in_triangle(p, a, b, c, strict, eps):
    """Whether p lies in the counter-clockwise triangle a, b, c; `strict` leaves out its edges."""
    d = (_cross3(a, b, p), _cross3(b, c, p), _cross3(c, a, p))
    return all(v > eps for v in d) if strict else all(v >= -eps for v in d)


def _convex_parts(poly):
    """A simple plan polygon [(x, y), ...] as counter-clockwise convex polygons that tile it, as `convexParts` in
    viewer/src/detail-axo/detailAxo.js: ear clipping into triangles, then a diagonal is removed wherever the two parts
    either side of it make a convex polygon (Hertel-Mehlhorn). A convex polygon comes back whole. None when it cannot
    be split (it crosses itself)."""
    pts = [(float(x), float(y)) for x, y in poly]
    pts = _tidy(pts if _area(pts) >= 0 else pts[::-1])
    if len(pts) < 3:
        return None
    if _convex_ccw(pts) is not None:
        return [pts]
    scale = max(1e-9, *(max(abs(x), abs(y)) for x, y in pts))
    eps = 1e-12 * scale * scale
    idx = list(range(len(pts)))
    tris = []
    while len(idx) > 3:
        cut = -1
        for strict in (False, True):   # first an ear with no vertex even on its edges; then one with none inside
            for k in range(len(idx)):
                ia, ib, ic = idx[k - 1], idx[k], idx[(k + 1) % len(idx)]
                a, b, c = pts[ia], pts[ib], pts[ic]
                if not _cross3(a, b, c) > eps:
                    continue   # reflex or flat: not an ear
                if any(j not in (ia, ib, ic) and pts[j] != a and pts[j] != c
                       and _in_triangle(pts[j], a, b, c, strict, eps) for j in idx):
                    continue
                cut = k
                break
            if cut >= 0:
                break
        if cut < 0:
            return None
        tris.append([idx[cut - 1], idx[cut], idx[(cut + 1) % len(idx)]])
        del idx[cut]
    tris.append(list(idx))

    def convex_ids(ids):
        sub = [pts[i] for i in ids]
        return _convex_ccw(sub) is not None and _area(sub) > 0

    parts = tris
    merged = True
    while merged:
        merged = False
        for i in range(len(parts)):
            for j in range(i + 1, len(parts)):
                P, Q = parts[i], parts[j]
                for a in range(len(P)):
                    u, v = P[a], P[(a + 1) % len(P)]
                    b = next((k for k, x in enumerate(Q) if x == v and Q[(k + 1) % len(Q)] == u), -1)
                    if b < 0:
                        continue
                    join = [P[(a + 1 + k) % len(P)] for k in range(len(P))]
                    join += [Q[(b + k) % len(Q)] for k in range(2, len(Q))]
                    if not convex_ids(join):
                        continue
                    parts = [q for k, q in enumerate(parts) if k not in (i, j)] + [join]
                    merged = True
                    break
                if merged:
                    break
            if merged:
                break
    return [[pts[i] for i in ids] for ids in parts]


def profile_height_caps(plane_list, points, profile_height, reach):
    """For an exporter (#253), as viewer/src/geometry/wallTop.js profileHeightCaps: where bounded planes raise a wall
    above its profile height and no unbounded plane covers the rest, bounded planes (point, normal, boundary) at the
    profile height above the path over the parts of it outside every boundary. One per leg of the path (an arc's chord)
    and stretch of it outside the boundaries (#257): its plane runs `profile_height` above the leg, along the leg's
    slope (level on a level leg), and its plan polygon is a strip `reach` either side of the leg, ending on the
    boundary edge's line where the stretch meets a boundary (no further than ten times `reach` along the leg), on the
    mitre line at a corner (so the strips of two legs meet without overlapping, at a closed path's closing corner too;
    only an exact U-turn is ended square, and a strip is run on far enough past a sharp corner to reach the mitre
    line) and running on `reach` past an open path's end. A boundary that still overlaps a strip (one starting within
    `reach` of a corner, or crossing the strip's side) is taken out of it, which may split it in several; a non-convex
    boundary is split into convex parts (_convex_parts) and cut out, a self-crossing one is not. [] when there is an unbounded plane or no
    bounded one."""
    if not plane_list or any(boundary_of(p) is None for p in plane_list) or len(points) < 2:
        return []
    covered = lambda x, y: any(applies(p, x, y) for p in plane_list)
    legs = []
    for a, b in zip(points, points[1:]):
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        if length > 1e-9:
            legs.append((a, b, length, ((b[0] - a[0]) / length, (b[1] - a[1]) / length)))
    if not legs:
        return []
    closed = len(legs) >= 3 and math.hypot(legs[0][0][0] - legs[-1][1][0], legs[0][0][1] - legs[-1][1][1]) < 1e-9
    bounds = [_convex_parts(boundary_of(p)) for p in plane_list]

    def corner(k0, k1):
        """The mitre line (point, direction) at the vertex between legs k0 and k1 and the scale 2 / (mitre length),
        or None for an exact U-turn."""
        (_, v, _, d0), (_, _, _, d1) = legs[k0], legs[k1]
        mx, my = -d0[1] - d1[1], d0[0] + d1[0]
        ml = math.hypot(mx, my)
        if ml < 1e-9:
            return None
        return ((v[0], v[1]), (mx / ml, my / ml)), 2 / ml

    caps = []
    for k, (a, b, length, (ux, uy)) in enumerate(legs):
        cuts = sorted((c for p in plane_list for c in _edge_crossings(a, b, boundary_of(p))), key=lambda c: c[0])
        stops = [(0.0, None), *cuts, (1.0, None)]
        for (t0, e0), (t1, e1) in zip(stops, stops[1:]):
            if t1 - t0 < 1e-9:
                continue
            tm = (t0 + t1) / 2
            mid = (a[0] + (b[0] - a[0]) * tm, a[1] + (b[1] - a[1]) * tm)
            if covered(*mid):
                continue
            s0, s1 = t0 * length, t1 * length
            along = lambda x, y: (x - a[0]) * ux + (y - a[1]) * uy
            nx, ny = -uy, ux
            ends = {}   # per end: (stop, edge, sign, other leg, mitre line or None, extension)
            for t, edge, sign, other in ((t0, e0, -1, k - 1), (t1, e1, 1, k + 1)):
                line, ext = None, 10 * reach
                if edge is None and (0 <= other < len(legs) or closed):
                    got = corner(*((other % len(legs), k) if sign < 0 else (k, other % len(legs))))
                    if got is not None:
                        line, scale = got
                        ext = max(10 * reach, reach * (scale + 1))
                ends[sign] = (t, edge, line, ext)
            lo, hi = s0 - ends[-1][3], s1 + ends[1][3]
            poly = [(a[0] + ux * s + nx * o, a[1] + uy * s + ny * o) for s, o in ((lo, -reach), (hi, -reach), (hi, reach), (lo, reach))]

            def keep(f):   # the side of a line that the stretch's middle is on
                return f if f(*mid) >= 0 else (lambda x, y: -f(x, y))

            for sign, other in ((-1, k - 1), (1, k + 1)):
                t, edge, line, _ = ends[sign]
                s = t * length
                square = lambda x, y, s=s, sign=sign: sign * (s - along(x, y))
                if edge is not None:
                    (px, py), (qx, qy) = edge
                    if abs((qx - px) * nx + (qy - py) * ny) > 1e-12:
                        poly = _clip_half(poly, keep(lambda x, y: (qx - px) * (y - py) - (qy - py) * (x - px)))
                    else:
                        poly = _clip_half(poly, square)
                    continue
                if 0 <= other < len(legs) or closed:
                    if line is not None:
                        (vx, vy), (mx, my) = line
                        poly = _clip_half(poly, keep(lambda x, y: mx * (y - vy) - my * (x - vx)))
                    else:
                        poly = _clip_half(poly, square)
                else:   # an open path's end: run on past it
                    poly = _clip_half(poly, lambda x, y, s=s, sign=sign: sign * (s + sign * reach - along(x, y)))
            if len(poly) < 3:
                continue
            pieces = [poly]
            for bound in bounds:
                for part in bound or []:
                    pieces = [q for piece in pieces for q in _minus_convex(piece, part)]
            gradient = (b[2] - a[2]) / length
            n = (-gradient * ux, -gradient * uy, 1.0)
            norm = math.hypot(*n)
            for piece in pieces:
                caps.append(((a[0], a[1], a[2] + profile_height), tuple(v / norm + 0.0 for v in n), piece))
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
