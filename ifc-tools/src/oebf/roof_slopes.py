"""roof_slopes.py — a roof slab with one slope per edge of its outline (#338).

A Slab's optional `edge_slopes_deg` lists one value per segment of its boundary path, in path order: the slope of the
roof plane that rises inwards from that edge, in degrees from level, or None for a gable (a vertical end, no plane).
`elevation_m` is then the top face at the outline (the eaves line) and `thickness_m` is measured vertically, so the
underside is the top face lowered by `thickness_m` and both have the same ridges, hips and valleys in plan.

The plan of the faces is the weighted straight skeleton of the outline: the outline shrinks as a level cut through the
roof rises, each edge moving in at the cotangent of its slope (a gable stays where it is), and each edge sweeps out its
face. Outlines are small, so every event is found by trying every pair.

Not supported, and reported as an error rather than drawn wrongly, as the faces would not meet:
  - neighbouring edges in one straight line with different slopes
  - a gable next to a sloping edge at a re-entrant corner

A port of viewer/src/geometry/roofSlopes.js (the reference), names in snake_case; fixtures/roof-slopes/cases.json is
tested against both. Pure Python: query.py and validate.py read it without IfcOpenShell.
"""

import math

EPS = 1e-7        # metres: points closer than this are one point
PARALLEL = 1e-9   # sine of the angle under which two edges are parallel

# How far, in metres, the roof planes of a re-entrant outline run on past it, so a wall on the outline is covered.
ROOF_REACH_M = 1.0


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1])


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1]


def _cross(a, b):
    return a[0] * b[1] - a[1] * b[0]


def _area2(pts, origin=(0.0, 0.0)):
    """Twice the signed area of a plan polygon, worked out from `origin`."""
    pts = [_sub(p, origin) for p in pts]
    return sum(_cross(p, q) for p, q in zip(pts, pts[1:] + pts[:1]))


def _r9(v):
    return round(v * 1e9) / 1e9 + 0.0


class _RoofError(Exception):
    pass


def has_edge_slopes(slab) -> bool:
    """Whether a slab gives slopes by edge."""
    return isinstance((slab or {}).get("edge_slopes_deg"), list)


def _is_slope(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v < 90


def _read_edges(slab, path_data):
    """The outline's edges, counter-clockwise: {a, b, d (unit direction), n (inward normal), index, tan (0 for a
    gable)}."""
    segments = (path_data or {}).get("segments") or []
    slopes = slab["edge_slopes_deg"]
    if any(s.get("type") != "line" for s in segments):
        raise _RoofError("its boundary has a segment that is not a line")
    if len(segments) < 3:
        raise _RoofError("its boundary has fewer than three edges")
    if len(slopes) != len(segments):
        raise _RoofError(f"edge_slopes_deg has {len(slopes)} values for {len(segments)} boundary edges")
    if any(v is not None and not _is_slope(v) for v in slopes):
        raise _RoofError("a slope is neither null nor between 0 and 90 degrees")
    if all(v is None for v in slopes):
        raise _RoofError("no edge has a slope")
    pts = [(float(s["start"]["x"]), float(s["start"]["y"])) for s in segments]
    items = [{"a": a, "b": b, "index": i, "tan": 0.0 if slope is None else math.tan(math.radians(slope))}
             for i, (a, b, slope) in enumerate(zip(pts, pts[1:] + pts[:1], slopes))]
    if _area2(pts) < 0:
        items = [{**e, "a": e["b"], "b": e["a"]} for e in reversed(items)]
    if any(math.dist(e["a"], e["b"]) < EPS for e in items):
        raise _RoofError("its boundary has an edge with no length")
    items = [_with_direction(e) for e in items]
    if not _is_simple(items):
        raise _RoofError("its boundary crosses itself")
    return items


def _with_direction(e):
    length = math.dist(e["a"], e["b"])
    d = ((e["b"][0] - e["a"][0]) / length, (e["b"][1] - e["a"][1]) / length)
    return {**e, "d": d, "n": (-d[1], d[0])}


def _is_simple(edges):
    """Whether no two edges that are not neighbours touch."""
    n = len(edges)

    def side(e, p):
        s = _cross(e["d"], _sub(p, e["a"]))
        return 0 if abs(s) < EPS else math.copysign(1, s)

    def on(e, p):
        return side(e, p) == 0 and _dot(_sub(p, e["a"]), e["d"]) > -EPS and _dot(_sub(p, e["b"]), e["d"]) < EPS

    for i in range(n):
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            e, f = edges[i], edges[j]
            if side(e, f["a"]) * side(e, f["b"]) < 0 and side(f, e["a"]) * side(f, e["b"]) < 0:
                return False
            if on(e, f["a"]) or on(e, f["b"]) or on(f, e["a"]) or on(f, e["b"]):
                return False
    return True


def _speed(e):
    """Metres an edge moves inwards per metre of height."""
    return 1 / e["tan"] if e["tan"] else 0.0


# ── the shrinking outline ────────────────────────────────────────────────────
# A loop is a list of (edge, p, piece): `p` is where the edge starts now, and it ends at the next one's `p`. A piece is
# the plan area an edge (or one part of an edge that has been split) sweeps: the paths of its two ends, and the parts
# it was split into.

def _new_piece():
    return {"start": [], "end": [], "parts": None}


def _end_of(loop, i):
    return loop[(i + 1) % len(loop)][1]


def _corner_velocity(e, f):
    """The velocity in plan, per metre of height, of the corner between edges e and f."""
    k, se, sf = _cross(e["d"], f["d"]), _speed(e), _speed(f)
    if abs(k) < PARALLEL:
        if _dot(e["d"], f["d"]) < 0:
            raise _RoofError("its faces could not be worked out")
        if abs(se - sf) > 1e-9:
            raise _RoofError("two edges in one straight line have different slopes")
        return (e["n"][0] * se, e["n"][1] * se)
    if k < 0 and (se == 0) != (sf == 0):
        raise _RoofError("a gable meets a sloping edge at a re-entrant corner")
    return ((se * f["n"][1] - sf * e["n"][1]) / k, (sf * e["n"][0] - se * f["n"][0]) / k)


def _next_event(loop, vel):
    """The rise to the next event of a loop: an edge shrinks to nothing, or a re-entrant corner runs into an edge."""
    n = len(loop)
    best = math.inf
    for i in range(n):
        edge, p, _ = loop[i]
        shrink = -_dot(_sub(vel[(i + 1) % n], vel[i]), edge["d"])
        if shrink > 1e-12:
            best = min(best, math.dist(p, _end_of(loop, i)) / shrink)
    for i in range(n):
        prev = (i + n - 1) % n
        if _cross(loop[prev][0]["d"], loop[i][0]["d"]) > -PARALLEL:
            continue
        c, v = loop[i][1], vel[i]
        for j in range(n):
            if j in (i, prev):
                continue
            edge, p, _ = loop[j]
            gap, close = _dot(_sub(c, p), edge["n"]), _speed(edge) - _dot(v, edge["n"])
            if gap < -EPS or not close > 1e-12:
                continue
            t = max(0.0, gap) / close
            if t >= best:
                continue
            q, w = _end_of(loop, j), vel[(j + 1) % n]
            at = (c[0] + v[0] * t, c[1] + v[1] * t)
            a = (p[0] + vel[j][0] * t, p[1] + vel[j][1] * t)
            b = (q[0] + w[0] * t, q[1] + w[1] * t)
            if _dot(_sub(at, a), edge["d"]) > -EPS and _dot(_sub(at, b), edge["d"]) < EPS:
                best = t
    return best


def _settle(loop):
    """A loop just after an event, as the loops it leaves: edges with no length go, and it is split where it touches
    itself."""
    items = loop
    while True:
        kept = [it for i, it in enumerate(items) if math.dist(it[1], _end_of(items, i)) >= EPS]
        if len(kept) == len(items):
            break
        items = kept
        if not items:
            return []
    n = len(items)
    pts = [it[1] for it in items]
    around = sum(math.dist(p, q) for p, q in zip(pts, pts[1:] + pts[:1]))
    twice = _area2(pts, pts[0])
    if n < 3 or abs(twice) < 4 * EPS * around:
        return []
    if twice < 0:
        raise _RoofError("its faces could not be worked out")
    for i in range(n):
        for j in range(i + 2, n):
            if math.dist(pts[i], pts[j]) >= EPS or (i == 0 and j == n - 1):
                continue
            return [*_settle(items[i:j]), *_settle(items[j:] + items[:i])]
    for i in range(n):
        for j in range(n):
            if j == i or j == (i + n - 1) % n:
                continue
            edge, p, piece = items[j]
            q, c = _end_of(items, j), pts[i]
            if (abs(_dot(_sub(c, p), edge["n"])) >= EPS or _dot(_sub(c, p), edge["d"]) < EPS
                    or _dot(_sub(c, q), edge["d"]) > -EPS):
                continue
            one, two = _new_piece(), _new_piece()
            piece["parts"] = (one, two)
            one["start"].append(p)
            one["end"].append(c)
            two["start"].append(c)
            two["end"].append(q)
            return _settle([*items[:j], (edge, p, one), (edge, c, two), *items[j + 1:]])
    return [items]


def _piece_outline(piece):
    """The outline of a piece: up the path of its end, over its parts, and back down the path of its start."""
    over = [*_piece_outline(piece["parts"][1]), *_piece_outline(piece["parts"][0])] if piece["parts"] else []
    return [*piece["end"], *over, *reversed(piece["start"])]


def _tidy(poly):
    """A polygon without repeated points and points on a straight run."""
    pts = poly
    while True:
        kept = []
        for i, p in enumerate(pts):
            o, q = kept[-1] if kept else pts[-1], pts[(i + 1) % len(pts)]
            length = math.dist(o, q)
            if math.dist(o, p) < EPS or (length > EPS and abs(_cross(_sub(q, o), _sub(p, o))) / length < EPS
                                         and _dot(_sub(p, o), _sub(q, p)) > 0):
                continue
            kept.append(p)
        if len(kept) == len(pts) or len(kept) < 3:
            return kept
        pts = kept


def _skeleton_faces(edges):
    """The plan polygon of each sloping edge's face, as [(edge, poly)]; raises a _RoofError when there is no answer."""
    loop = [(edge, edge["a"], _new_piece()) for edge in edges]
    roots = [(edge, piece) for edge, _, piece in loop]

    def record(items):
        for i, (_, p, piece) in enumerate(items):
            piece["start"].append(p)
            piece["end"].append(_end_of(items, i))

    record(loop)
    stack, steps = [loop], 0
    while stack:
        if steps > 50 * len(edges):
            raise _RoofError("its faces could not be worked out")
        steps += 1
        now = stack.pop()
        vel = [_corner_velocity(now[i - 1][0], it[0]) for i, it in enumerate(now)]
        t = _next_event(now, vel)
        if not math.isfinite(t):
            raise _RoofError("its slopes do not close the roof")
        moved = [(edge, (p[0] + v[0] * t, p[1] + v[1] * t), piece) for (edge, p, piece), v in zip(now, vel)]
        record(moved)
        stack.extend(_settle(moved))
    faces = [(edge, _tidy(_piece_outline(piece))) for edge, piece in roots if edge["tan"]]
    faces = [f for f in faces if len(f[1]) >= 3]
    origin = edges[0]["a"]
    whole = _area2([e["a"] for e in edges], origin)
    if abs(sum(_area2(poly, origin) for _, poly in faces) - whole) > 1e-5 * whole:
        raise _RoofError("its faces could not be worked out")
    return faces


# ── what the rest of the code uses ───────────────────────────────────────────

def roof_faces(slab, path_data):
    """The faces of a roof slab with edge slopes: {"faces": [{index, tan, poly: [{x, y, rise}]}], "rise"}, or
    {"error"}. `index` is the boundary segment the face rises from; `poly` is its plan outline, counter-clockwise, each
    point with its height above `elevation_m` on the top face; `rise` is the height of the highest ridge."""
    try:
        faces = [{"index": edge["index"], "tan": edge["tan"],
                  "poly": [{"x": p[0], "y": p[1], "rise": max(0.0, _dot(_sub(p, edge["a"]), edge["n"]) * edge["tan"])}
                           for p in poly]}
                 for edge, poly in _skeleton_faces(_read_edges(slab, path_data))]
    except _RoofError as exc:
        return {"error": str(exc)}
    return {"faces": faces, "rise": max(p["rise"] for f in faces for p in f["poly"])}


def _grow(edges, drop, out):
    """The outline grown so that each sloping edge drops `drop` down its plane and each gable moves out `out`, or
    None."""
    by = [drop * _speed(e) if e["tan"] else out for e in edges]
    corners = []
    for i, f in enumerate(edges):
        e, k = edges[i - 1], _cross(edges[i - 1]["d"], f["d"])
        (ax, ay), (enx, eny), (fnx, fny) = f["a"], e["n"], f["n"]
        if abs(k) < PARALLEL:
            corners.append((ax - fnx * by[i], ay - fny * by[i]))
        else:   # f's start moved onto both shifted lines
            corners.append((ax + (-by[i - 1] * fny + by[i] * eny) / k, ay + (-by[i] * enx + by[i - 1] * fnx) / k))
    grown = [{**e, "a": a, "b": b} for e, a, b in zip(edges, corners, corners[1:] + corners[:1])]
    if any(_dot(_sub(e["b"], e["a"]), e["d"]) < EPS for e in grown):
        return None
    return grown if _is_simple(grown) else None


def roof_underside(slab, path_data):
    """The underside of a roof slab with edge slopes, as planes in the element schema's point-and-normal form:
    {"planes": [...]} or {"error"}.

    On a convex outline the lowest plane is the roof at every point, so the planes have no boundary and run on past the
    outline. On a re-entrant one each plane is bounded by its face, taken ROOF_REACH_M past the outline (less where a
    recess is too narrow for that), so a wall standing on the outline is covered across its whole thickness."""
    try:
        edges = _read_edges(slab, path_data)
        faces = _skeleton_faces(edges)   # also reports an outline that has no answer
    except _RoofError as exc:
        return {"error": str(exc)}
    base = (slab.get("elevation_m") or 0.0) - slab["thickness_m"]
    convex = all(_cross(e["d"], f["d"]) > -PARALLEL for e, f in zip(edges, edges[1:] + edges[:1]))
    if not convex:
        steepest = min(_speed(e) for e in edges if e["tan"])
        out = ROOF_REACH_M
        while out > 0.001:
            grown = _grow(edges, out / steepest, out)
            try:
                if grown:
                    faces = _skeleton_faces(grown)
                    break
            except _RoofError:
                pass
            out /= 2
    planes, seen = [], set()
    by_index = {e["index"]: e for e in edges}
    for edge, poly in faces:
        a = by_index[edge["index"]]["a"]   # of the edge itself, not the grown one
        length = math.hypot(edge["tan"], 1)
        plane = {
            "type": "plane",
            "point": {"x": _r9(a[0]), "y": _r9(a[1]), "z": _r9(base)},
            "normal": {"x": _r9(-edge["tan"] * edge["n"][0] / length), "y": _r9(-edge["tan"] * edge["n"][1] / length),
                       "z": _r9(1 / length)},
        }
        if not convex:
            planes.append({**plane, "boundary": [{"x": _r9(p[0]), "y": _r9(p[1])} for p in poly]})
            continue
        # two edges in one line share a plane
        key = tuple(round(v, 6) + 0.0 for v in (plane["normal"]["x"], plane["normal"]["y"], _dot(a, edge["n"])))
        if key not in seen:
            seen.add(key)
            planes.append(plane)
    return {"planes": planes}
