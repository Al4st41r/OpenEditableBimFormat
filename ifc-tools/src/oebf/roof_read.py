"""roof_read.py — tilted solids read back as a roof slab with edge slopes (#371), the reverse of roof_slopes.py.

The exporters write a pitched slab as one solid per roof face (and per band of a stacked profile), drawn in the tilted
plane of the face and extruded straight down. The answer is exact or there is none: the roof worked out from the result
by roof_faces must reproduce the solids. Pure Python: world metres in, no IFC.

A port of viewer/src/geometry/roofRead.js (the reference), with the same tolerances.
"""

import math

from .roof_slopes import roof_faces

SNAP = 1e-3     # metres: within this two points (or levels) are one
FIT = 5e-3      # metres: how near the recomputed roof must be to the solids
UP = 1e-6       # a run within this of vertical, and a normal within it of level
EDGE_ON = 1e-3  # a normal nearer level than this is a vertical face


def _r4(v):
    return math.floor(v * 1e4 + 0.5) / 1e4 + 0.0


def _dist(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _area2(pts):
    o = pts[0]
    return sum((p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]) for p, q in zip(pts, pts[1:] + pts[:1]))


def _newell(pts):
    """Newell's normal of a 3D polygon."""
    n, o = [0.0, 0.0, 0.0], pts[0]
    for p, q in zip(pts, pts[1:] + pts[:1]):
        for k in range(3):
            u, v = (k + 1) % 3, (k + 2) % 3
            n[k] += (p[u] - q[u]) * (p[v] + q[v] - 2 * o[v])
    return n


def runs_vertically(run) -> bool:
    """Whether a solid's extrusion runs straight up or down."""
    return abs(run[2]) > UP and math.hypot(run[0], run[1]) <= UP * abs(run[2])


def is_tilted(normal) -> bool:
    """Whether a plane of this normal is tilted: neither level nor vertical."""
    z = abs(normal[2]) / (math.hypot(*normal) or 1.0)
    return EDGE_ON < z < 1 - UP


def _face_of(solid):
    """{top (anticlockwise in plan), thickness} of a solid drawn in a tilted plane and extruded vertically, else
    None."""
    base, run = solid["base"], solid["run"]
    if not base or len(base) < 3 or not runs_vertically(run):
        return None
    top = [tuple(p) for p in base] if run[2] < 0 else [tuple(p[k] + run[k] for k in range(3)) for p in base]
    top = [p for i, p in enumerate(top) if _dist(p, top[i - 1]) > SNAP]
    if len(top) < 3 or not is_tilted(_newell(top)):
        return None
    twice = _area2(top)
    if abs(twice) < SNAP * SNAP:
        return None
    return {"top": top[::-1] if twice < 0 else top, "thickness": abs(run[2])}


def _heights_on(like, face):
    """The height of `face` above each vertex of `like` when the two have one plan polygon, else None."""
    if len(like["top"]) != len(face["top"]):
        return None
    match = [next((q for q in face["top"] if _dist(p, q) <= SNAP), None) for p in like["top"]]
    if any(q is None for q in match) or any(all(_dist(p, q) > SNAP for p in like["top"]) for q in face["top"]):
        return None
    return [q[2] for q in match]


def _merge_bands(faces):
    """The bands of each roof face made one solid: same plan polygon, each standing on the next; None when there is a
    gap."""
    groups = []
    for face in faces:
        for group in groups:
            z = _heights_on(group[0][0], face)
            if z:
                group.append((face, z))
                break
        else:
            groups.append([(face, [p[2] for p in face["top"]])])
    out = []
    for group in groups:
        group.sort(key=lambda g: -sum(g[1]))
        for (up, above), (_, below) in zip(group, group[1:]):
            if any(abs(a - up["thickness"] - b) > SNAP for a, b in zip(above, below)):
                return None
        first, last = group[0][0], group[-1][0]
        under = _heights_on(first, last)
        out.append({"top": first["top"], "thickness": first["top"][0][2] - (under[0] - last["thickness"])})
    return out


def _plane(top):
    """A face's plane: (its gradient, its height at a plan point), from Newell's normal."""
    o = top[0]
    nx, ny, nz = _newell(top)
    g = (-nx / nz, -ny / nz)
    return g, lambda p: o[2] + g[0] * (p[0] - o[0]) + g[1] * (p[1] - o[1])


def _outline_of(faces):
    """The faces' union as one loop: (points [(x, y)], the face index of each edge), or None."""
    points = []

    def snap(p):
        for i, q in enumerate(points):
            if _dist(p, q) <= SNAP:
                return i
        points.append((p[0], p[1]))
        return len(points) - 1

    rings = []
    for f in faces:
        ids = [snap(p) for p in f["top"]]
        rings.append([v for i, v in enumerate(ids) if v != ids[i - 1]])
    edges = {}   # (a, b) -> face
    for face, ring in enumerate(rings):
        for a, b in zip(ring, ring[1:] + ring[:1]):
            p, q = points[a], points[b]
            length = _dist(p, q)
            ux, uy = (q[0] - p[0]) / length, (q[1] - p[1]) / length
            # split at the other faces' corners lying on it (a T-junction)
            inner = []
            for v, r in enumerate(points):
                t = (r[0] - p[0]) * ux + (r[1] - p[1]) * uy
                if v not in (a, b) and abs((r[1] - p[1]) * ux - (r[0] - p[0]) * uy) <= SNAP and 0 < t < length:
                    inner.append((t, v))
            stops = [a, *(v for _, v in sorted(inner)), b]
            for c, d in zip(stops, stops[1:]):
                if (d, c) in edges:
                    del edges[(d, c)]
                elif (c, d) in edges:
                    return None
                else:
                    edges[(c, d)] = face
    nxt = {}
    for (a, b), face in edges.items():
        if a in nxt:
            return None
        nxt[a] = (b, face)
    if len(nxt) < 3:
        return None
    start = next(iter(nxt))
    loop, of, v = [], [], start
    while True:
        step = nxt.get(v)
        if step is None or len(loop) >= len(nxt):
            return None
        loop.append(points[v])
        of.append(step[1])
        v = step[0]
        if v == start:
            break
    return (loop, of) if len(loop) == len(nxt) else None


def _holds(poly, p, tol):
    """Whether plan point `p` is inside the polygon or within `tol` of its edge."""
    inside = False
    for a, b in zip(poly, poly[1:] + poly[:1]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy or 1.0)))
        if math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) <= tol:
            return True
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < a[0] + (p[1] - a[1]) * dx / dy:
            inside = not inside
    return inside


def _samples(top):
    return [s for a, b in zip(top, top[1:] + top[:1]) for s in (a, tuple((u + v) / 2 for u, v in zip(a, b)))]


def _reproduces(slab, outline, faces) -> bool:
    """Whether the roof of `slab` on `outline` has the same top as the read faces."""
    roof = roof_faces(slab, {"segments": [
        {"type": "line", "start": {"x": a[0], "y": a[1], "z": 0.0}, "end": {"x": b[0], "y": b[1], "z": 0.0}}
        for a, b in zip(outline, outline[1:] + outline[:1])]})
    if "error" in roof:
        return False
    made = [[(p["x"], p["y"], slab["elevation_m"] + p["rise"]) for p in f["poly"]] for f in roof["faces"]]

    def on(these, those):
        planes = [(top, _plane(top)[1]) for top in those]
        return all(any(_holds(top, p, FIT) and abs(at(p) - p[2]) <= FIT for top, at in planes)
                   for each in these for p in _samples(each))

    read = [f["top"] for f in faces]
    return on(read, made) and on(made, read)


def _merge_in_line(points, slopes):
    """Neighbouring edges in one straight line made one, when both are gables or both eaves of one slope."""
    i = 0
    while i < len(points) and len(points) > 3:
        a, p, b = points[i - 1], points[i], points[(i + 1) % len(points)]
        before, after = slopes[i - 1], slopes[i]
        same = after is None if before is None else after is not None and abs(before - after) <= 1e-3
        length = _dist(a, b)
        straight = (length > SNAP and abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / length <= SNAP
                    and (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1]) > 0)
        if same and straight:
            del points[i], slopes[i]
            i = 0
        else:
            i += 1


def read_roof(solids):
    """The roof slab whose body is `solids`: [{"base": [(x, y, z)] (the drawn polygon, world metres), "run": (x, y, z)
    (the whole extrusion)}]. Returns {"outline": [(x, y)], "edge_slopes_deg", "thickness", "elevation" (the top at the
    eaves)}, or None when a roof with edge slopes does not reproduce them exactly."""
    each = [_face_of(s) for s in solids]
    if not each or any(f is None for f in each):
        return None
    faces = _merge_bands(each)
    if not faces or any(abs(f["thickness"] - faces[0]["thickness"]) > SNAP for f in faces):
        return None
    got = _outline_of(faces)
    if got is None:
        return None
    points, of = got
    planes = [_plane(f["top"]) for f in faces]
    eaves = min(p[2] for f in faces for p in f["top"])
    slopes = []
    for i, (a, b) in enumerate(zip(points, points[1:] + points[:1])):
        g, at = planes[of[i]]
        slope = None
        if abs(at(a) - eaves) <= FIT and abs(at(b) - eaves) <= FIT:
            length, steep = _dist(a, b), math.hypot(*g)
            dx, dy = (b[0] - a[0]) / length, (b[1] - a[1]) / length
            # rising inwards (to the left of an anticlockwise edge), square to it
            if g[1] * dx - g[0] * dy > 0 and abs(g[0] * dx + g[1] * dy) <= 1e-3 * steep:
                deg = math.degrees(math.atan(steep))
                near = math.floor(deg * 1e3 + 0.5) / 1e3
                slope = near if abs(deg - near) <= 5e-5 else _r4(deg)
        slopes.append(slope)
    if all(s is None for s in slopes):
        return None
    _merge_in_line(points, slopes)
    result = {"outline": [(_r4(p[0]), _r4(p[1])) for p in points], "edge_slopes_deg": slopes,
              "thickness": _r4(faces[0]["thickness"]), "elevation": _r4(eaves)}
    slab = {"edge_slopes_deg": slopes, "thickness_m": result["thickness"], "elevation_m": result["elevation"]}
    return result if _reproduces(slab, result["outline"], faces) else None
