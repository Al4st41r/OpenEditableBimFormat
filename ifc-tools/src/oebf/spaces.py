"""spaces.py — the boundary and floor areas of a Space, derived from the walls of its storey (#302).

A Space stores only a seed point. Its net boundary is the smallest face of the plan of wall faces that contains the
seed; its gross boundary the same, traced on the wall paths. Nothing derived here is stored in the bundle.

The algorithm is the one in docs/plans/2026-12-15-spaces.md and is implemented identically in JavaScript
(viewer/src/spaces/); both are checked against fixtures/spaces/space-boundary-cases.json.

Pure Python (no numpy, no IfcOpenShell), so `oebf validate` can use it cheaply.

    derive_space_boundary(walls, seed, tol=0.01) -> result dict
    SpacePlan(walls, tol=0.01).derive(seed)       -> result dict (graphs built once, for many seeds)
    space_walls(model, elements, paths, profiles, groups, storey_id) -> walls on a storey
    bundle_space_walls(oebf_dir, model, storey_id) -> the same, read from a bundle folder
    derive_bundle_spaces(oebf_dir) -> {space id: {"space": ..., "storey_id": ..., **result}}
    seed_inside(ring) -> a point inside a footprint (IFC import)
"""

import json
import math
from pathlib import Path

TOL = 0.01                  # metres
EPS = 1e-9
ARC_STEP = math.radians(5)  # at most 5 degrees per chord
BEZIER_STEPS = 32           # as viewer/src/loader/loadPath.js sampleBezier
SPLINE_STEPS = 16           # per span, as sampleSpline (Catmull-Rom through the points)
DEFAULT_STOREY_HEIGHT = 2.7

WALL_TYPES = ("IfcWall",)          # prefix: IfcWall, IfcWallStandardCase, IfcWallElementedCase
CURTAIN_WALL = "IfcCurtainWall"


# ── wall paths in plan ──────────────────────────────────────────────────────

def _xy(p):
    return (float(p["x"]), float(p["y"]))


def _circle(a, m, b):
    """(centre, radius) of the circle through three plan points, or None when they are in line."""
    d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]))
    if abs(d) < 1e-12:
        return None
    a2, m2, b2 = a[0] ** 2 + a[1] ** 2, m[0] ** 2 + m[1] ** 2, b[0] ** 2 + b[1] ** 2
    cx = (a2 * (m[1] - b[1]) + m2 * (b[1] - a[1]) + b2 * (a[1] - m[1])) / d
    cy = (a2 * (b[0] - m[0]) + m2 * (a[0] - b[0]) + b2 * (m[0] - a[0])) / d
    return (cx, cy), math.hypot(a[0] - cx, a[1] - cy)


def _arc_chords(a, m, b, chords=None):
    """The points of an arc through a, m, b, split into chords of at most 5 degrees, or into `chords` (a and b
    included)."""
    circ = _circle(a, m, b)
    if circ is None:
        return [a, b]
    (cx, cy), r = circ
    ccw = (m[0] - a[0]) * (b[1] - a[1]) - (m[1] - a[1]) * (b[0] - a[0]) > 0
    a0 = math.atan2(a[1] - cy, a[0] - cx)
    a1 = math.atan2(b[1] - cy, b[0] - cx)
    sweep = (a1 - a0) % (2 * math.pi) if ccw else -((a0 - a1) % (2 * math.pi))
    n = chords or max(1, math.ceil(abs(sweep) / ARC_STEP - 1e-9))
    pts = [a]
    for i in range(1, n):
        t = a0 + sweep * i / n
        pts.append((cx + r * math.cos(t), cy + r * math.sin(t)))
    pts.append(b)
    return pts


def _spline_chords(points):
    """A Catmull-Rom spline through the points (the ends repeat their neighbour), SPLINE_STEPS chords per span."""
    P = points
    if len(P) < 2:
        return list(P)
    out = [P[0]]
    for i in range(len(P) - 1):
        p0, p1, p2, p3 = P[max(i - 1, 0)], P[i], P[i + 1], P[min(i + 2, len(P) - 1)]
        for k in range(1, SPLINE_STEPS + 1):
            t = k / SPLINE_STEPS
            t2, t3 = t * t, t * t * t
            f = lambda a, b, c, d: 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
            out.append((f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])))
    return out


def _bezier_chords(a, c1, c2, b):
    pts = []
    for i in range(BEZIER_STEPS + 1):
        t = i / BEZIER_STEPS
        u = 1 - t
        pts.append(tuple(u ** 3 * a[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t ** 3 * b[k] for k in (0, 1)))
    return pts


def path_polyline(segments, closed=False):
    """A path's segments as a plan polyline [(x, y)]: lines as they are, arcs as chords of at most 5 degrees,
    Béziers as 32 chords, splines as Catmull-Rom curves through their points (16 chords a span), as the viewer
    draws them. Repeated points are dropped. A closed path ends at its first point."""
    pts = []
    for seg in segments or ():
        kind = seg.get("type")
        if kind == "arc" and seg.get("mid"):
            run = _arc_chords(_xy(seg["start"]), _xy(seg["mid"]), _xy(seg["end"]))
        elif kind == "bezier" and seg.get("cp1") and seg.get("cp2"):
            run = _bezier_chords(_xy(seg["start"]), _xy(seg["cp1"]), _xy(seg["cp2"]), _xy(seg["end"]))
        elif kind == "spline" and seg.get("points"):
            run = _spline_chords([_xy(p) for p in seg["points"]])
        elif kind == "line":
            run = [_xy(seg["start"]), _xy(seg["end"])]
        else:
            continue
        for p in run:
            if not pts or math.dist(p, pts[-1]) > EPS:
                pts.append(p)
    if closed and len(pts) >= 3:
        if math.dist(pts[0], pts[-1]) > EPS:
            pts.append(pts[0])
        else:
            pts[-1] = pts[0]
    return pts


def _unit(dx, dy):
    n = math.hypot(dx, dy)
    return (dx / n, dy / n) if n > 1e-12 else (1.0, 0.0)


def _offset_polyline(pts, d, closed):
    """The polyline offset by d to its left (negative: right), mitred at each vertex (and at the closing vertex of a
    closed polyline, whose first and last points are the same). Where two chords are in line (or turn straight back)
    the vertex is offset along the next chord's normal."""
    if d == 0:
        return list(pts)
    base = pts[:-1] if closed else pts
    n = len(base)
    count = n if closed else n - 1
    norms = []   # (nx, ny, tx, ty)
    for i in range(count):
        a, b = base[i], base[(i + 1) % n]
        L = math.dist(a, b)
        tx, ty = (b[0] - a[0]) / L, (b[1] - a[1]) / L
        norms.append((-ty, tx, tx, ty))
    out = []
    for i in range(n):
        v = base[i]
        prev = norms[(i - 1) % count] if closed else (norms[i - 1] if i > 0 else None)
        nxt = norms[i % count] if closed else (norms[i] if i < count else None)
        if prev is None or nxt is None:
            nn = prev or nxt
            out.append((v[0] + nn[0] * d, v[1] + nn[1] * d))
            continue
        cross = prev[2] * nxt[3] - prev[3] * nxt[2]
        if abs(cross) < 1e-9:
            out.append((v[0] + nxt[0] * d, v[1] + nxt[1] * d))
            continue
        px, py = v[0] + prev[0] * d, v[1] + prev[1] * d
        qx, qy = v[0] + nxt[0] * d, v[1] + nxt[1] * d
        t = ((qx - px) * nxt[3] - (qy - py) * nxt[2]) / cross
        out.append((px + prev[2] * t, py + prev[3] * t))
    if closed:
        out.append(out[0])
    return out


def _extend(pts, e):
    """An open polyline lengthened by e at both ends along its end chords."""
    if e <= 0 or len(pts) < 2:
        return list(pts)
    t0 = _unit(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])
    t1 = _unit(pts[-1][0] - pts[-2][0], pts[-1][1] - pts[-2][1])
    return ([(pts[0][0] - e * t0[0], pts[0][1] - e * t0[1])] + list(pts[1:-1])
            + [(pts[-1][0] + e * t1[0], pts[-1][1] + e * t1[1])])


def _segments_of(pts):
    return [(a, b) for a, b in zip(pts, pts[1:]) if math.dist(a, b) > 1e-12]


# ── planar faces ─────────────────────────────────────────────────────────────

def _split_params(segs, tol):
    """For each segment, the parameters (0 and 1 included) where it is split: where it crosses or touches another,
    and where the end of another lies on it or within tol of it (T junctions and collinear overlaps). A sweep along
    x with a bounding-box test (boxes padded by tol) keeps this near linear for a plan of walls."""
    params = [[0.0, 1.0] for _ in segs]
    boxes = [(min(a[0], b[0]) - tol, min(a[1], b[1]) - tol, max(a[0], b[0]) + tol, max(a[1], b[1]) + tol) for a, b in segs]
    order = sorted(range(len(segs)), key=lambda i: boxes[i][0])

    def onto(p, s0, s1, len2, out):
        t = ((p[0] - s0[0]) * (s1[0] - s0[0]) + (p[1] - s0[1]) * (s1[1] - s0[1])) / len2
        if 0 < t < 1 and math.hypot(p[0] - (s0[0] + t * (s1[0] - s0[0])), p[1] - (s0[1] + t * (s1[1] - s0[1]))) < tol:
            out.append(t)

    for oi, i in enumerate(order):
        bi = boxes[i]
        a, b = segs[i]
        rx, ry = b[0] - a[0], b[1] - a[1]
        rr = rx * rx + ry * ry
        for j in order[oi + 1:]:
            bj = boxes[j]
            if bj[0] > bi[2]:
                break
            if bj[1] > bi[3] or bi[1] > bj[3]:
                continue
            c, d = segs[j]
            sx, sy = d[0] - c[0], d[1] - c[1]
            ss = sx * sx + sy * sy
            den = rx * sy - ry * sx
            if abs(den) > 1e-12 * math.sqrt(rr * ss):
                qx, qy = c[0] - a[0], c[1] - a[1]
                t = (qx * sy - qy * sx) / den
                u = (qx * ry - qy * rx) / den
                if -EPS <= t <= 1 + EPS and -EPS <= u <= 1 + EPS:
                    params[i].append(min(1.0, max(0.0, t)))
                    params[j].append(min(1.0, max(0.0, u)))
            onto(c, a, b, rr, params[i])
            onto(d, a, b, rr, params[i])
            onto(a, c, d, ss, params[j])
            onto(b, c, d, ss, params[j])
    return params


class _Vertices:
    """Points merged when closer than tol (a hash grid of cell tol): a point takes the first vertex within tol."""

    def __init__(self, tol):
        self.tol = tol
        self.pts = []
        self.grid = {}

    def index(self, x, y):
        tol = self.tol
        cx, cy = math.floor(x / tol), math.floor(y / tol)
        for gx in (cx - 1, cx, cx + 1):
            for gy in (cy - 1, cy, cy + 1):
                for k in self.grid.get((gx, gy), ()):
                    q = self.pts[k]
                    if math.hypot(q[0] - x, q[1] - y) < tol:
                        return k
        self.pts.append((x, y))
        self.grid.setdefault((cx, cy), []).append(len(self.pts) - 1)
        return len(self.pts) - 1


def _signed_area(poly):
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1])) / 2


def _perimeter(poly):
    return sum(math.dist(a, b) for a, b in zip(poly, poly[1:] + poly[:1]))


def point_in_polygon(p, poly) -> bool:
    """Whether a plan point (x, y) lies inside a polygon [(x, y)] (even-odd rule)."""
    x, y = p
    inside = False
    for (ax, ay), (bx, by) in zip(poly, poly[-1:] + poly[:-1]):
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    return inside


def _drop_collinear(poly):
    """The polygon without the vertices that lie on the straight line between their neighbours."""
    out = list(poly)
    changed = True
    while changed and len(out) > 3:
        changed = False
        i = 0
        while i < len(out) and len(out) > 3:
            a, b, c = out[i - 1], out[i], out[(i + 1) % len(out)]
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if abs(cross) / (math.dist(a, c) or 1) < 1e-7:
                del out[i]
                changed = True
            else:
                i += 1
    return out


def planar_faces(segs, tol=TOL):
    """The bounded faces of the plan the segments [((x, y), (x, y))] draw, as [(area, polygon)]: each crossing splits,
    vertices closer than tol merge (crossings first, so an end extended by tol merges into a crossing near it rather
    than moving it), dangling edges are pruned, faces are traced with half-edges and the anticlockwise ones kept."""
    segs = [s for s in segs if math.dist(*s) > EPS]
    params = _split_params(segs, tol)
    verts = _Vertices(tol)
    ids = []
    for (a, b), ts in zip(segs, params):
        row = []
        for t in sorted(set(ts)):
            row.append([t, verts.index(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])) if 0 < t < 1 else None])
        ids.append(row)
    for (a, b), row in zip(segs, ids):
        for e in row:
            if e[1] is None:
                e[1] = verts.index(*(a if e[0] == 0 else b))
    adj = {}
    for row in ids:
        for (_, u), (_, v) in zip(row, row[1:]):
            if u != v:
                adj.setdefault(u, set()).add(v)
                adj.setdefault(v, set()).add(u)
    # prune dangling edges repeatedly
    stack = [k for k, ns in adj.items() if len(ns) <= 1]
    while stack:
        k = stack.pop()
        ns = adj.pop(k, None)
        if ns is None:
            continue
        for m in ns:
            adj[m].discard(k)
            if len(adj[m]) <= 1:
                stack.append(m)
    P = verts.pts
    order = {k: sorted(ns, key=lambda n: math.atan2(P[n][1] - P[k][1], P[n][0] - P[k][0])) for k, ns in adj.items()}
    pos = {(k, n): i for k, ns in order.items() for i, n in enumerate(ns)}
    used = set()
    faces = []
    for k, ns in order.items():
        for n in ns:
            if (k, n) in used:
                continue
            ring, u, v = [], k, n
            while (u, v) not in used:
                used.add((u, v))
                ring.append(u)
                around = order[v]
                u, v = v, around[(pos[(v, u)] - 1) % len(around)]   # the edge that follows v->u clockwise
            poly = [P[i] for i in ring]
            area = _signed_area(poly)
            if area > EPS:
                faces.append((area, poly))
    return faces


def _pick(faces, seed):
    """The smallest face (area, polygon) that contains the seed, or None."""
    best = None
    for area, poly in faces:
        if (best is None or area < best[0]) and point_in_polygon(seed, poly):
            best = (area, poly)
    return best


def seed_inside(ring):
    """A plan point (x, y) inside a footprint ring [(x, y)], for a Space read from IFC: the area centroid when it lies
    inside, else the middle of the widest horizontal chord through the footprint (scan lines half-way between the
    distinct heights of its corners, and at a quarter and three quarters). None for a ring with no area."""
    ring = [(float(x), float(y)) for x, y in ring]
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring.pop()
    a = _signed_area(ring)
    if len(ring) < 3 or abs(a) < EPS:
        return None
    cx = sum((p[0] + q[0]) * (p[0] * q[1] - q[0] * p[1]) for p, q in zip(ring, ring[1:] + ring[:1])) / (6 * a)
    cy = sum((p[1] + q[1]) * (p[0] * q[1] - q[0] * p[1]) for p, q in zip(ring, ring[1:] + ring[:1])) / (6 * a)
    if point_in_polygon((cx, cy), ring):
        return (cx, cy)
    ys = sorted({p[1] for p in ring})
    best = None
    for y0, y1 in zip(ys, ys[1:]):
        for f in (0.5, 0.25, 0.75):
            y = y0 + f * (y1 - y0)
            xs = sorted((ax + (y - ay) * (bx - ax) / (by - ay))
                        for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]) if (ay > y) != (by > y))
            for x0, x1 in zip(xs[::2], xs[1::2]):
                if best is None or x1 - x0 > best[0]:
                    best = (x1 - x0, ((x0 + x1) / 2, y))
    return best[1] if best else None


MAX_SCAN_LEVELS = 100   # seed_in_triangles: scan at most this many bands between corner heights


def in_triangles(point, triangles) -> bool:
    """Whether a plan point is in the union of plan triangles [((x, y), (x, y), (x, y))], clear of its outline by
    1 mm (tested at the point and 1 mm off each diagonal, so a point on an edge two triangles share is in)."""
    def covered(x, y):
        for (ax, ay), (bx, by), (cx, cy) in triangles:
            d = ((bx - ax) * (y - ay) - (by - ay) * (x - ax), (cx - bx) * (y - by) - (cy - by) * (x - bx),
                 (ax - cx) * (y - cy) - (ay - cy) * (x - cx))
            if min(d) >= -1e-12 or max(d) <= 1e-12:
                return True
        return False
    x, y = point
    return all(covered(x + dx, y + dy) for dx, dy in ((0, 0), (1e-3, 1e-3), (-1e-3, 1e-3), (1e-3, -1e-3), (-1e-3, -1e-3)))


def seed_in_triangles(triangles):
    """A plan point inside the union of plan triangles: the middle of the widest horizontal chord through it (scan
    lines as seed_inside's). It depends on the union only, not on how it is cut into triangles, so both importers
    agree; of equal chords the lowest, then the leftmost. None without one."""
    ys = sorted({round(p[1], 6) for t in triangles for p in t})
    step = max(1, math.ceil((len(ys) - 1) / MAX_SCAN_LEVELS))
    best = None
    for k in range(0, len(ys) - 1, step):
        y0, y1 = ys[k], ys[k + 1]
        if y1 - y0 < 1e-5:
            continue
        for f in (0.5, 0.25, 0.75):
            y = y0 + f * (y1 - y0)
            spans = []
            for t in triangles:
                xs = [ax + (y - ay) * (bx - ax) / (by - ay)
                      for (ax, ay), (bx, by) in zip(t, (t[1], t[2], t[0])) if (ay > y) != (by > y)]
                if len(xs) == 2:
                    spans.append((min(xs), max(xs)))
            spans.sort()
            merged = []
            for lo, hi in spans:
                if merged and lo <= merged[-1][1] + 1e-6:
                    merged[-1][1] = max(merged[-1][1], hi)
                else:
                    merged.append([lo, hi])
            for lo, hi in merged:
                if best is None or hi - lo > best[0] + 1e-6:
                    best = (hi - lo, ((lo + hi) / 2, y))
    return best[1] if best else None


# ── derivation ──────────────────────────────────────────────────────────────

class SpacePlan:
    """The net and gross plans of a set of walls, built once; `derive(seed)` gives a space's boundary.

    `walls` are dicts {segments, closed, left_m, right_m}, as in fixtures/spaces/space-boundary-cases.json: a plan
    path and the distances from it to the wall's left face and right face (left looking along the path)."""

    def __init__(self, walls, tol=TOL):
        self.tol = tol
        self.walls = []
        for w in walls or ():
            pts = path_polyline(w.get("segments"), bool(w.get("closed")))
            if len(pts) < 2:
                continue
            closed = len(pts) >= 4 and math.dist(pts[0], pts[-1]) <= EPS
            self.walls.append((pts, closed, max(0.0, float(w.get("left_m") or 0.0)), max(0.0, float(w.get("right_m") or 0.0))))
        self._net = None
        self._gross = None

    def _net_faces(self):
        if self._net is None:
            segs = []
            for pts, closed, left, right in self.walls:
                lf, rf = _offset_polyline(pts, left, closed), _offset_polyline(pts, -right, closed)
                if closed:
                    segs += _segments_of(lf) + _segments_of(rf)
                else:
                    # faces before caps, as in the JavaScript: the order decides which vertex a near point merges into
                    segs += _segments_of(_extend(lf, self.tol)) + _segments_of(_extend(rf, self.tol))
                    segs += _segments_of([lf[0], rf[0]]) + _segments_of([lf[-1], rf[-1]])
            self._net = planar_faces(segs, self.tol)
        return self._net

    def _gross_faces(self):
        if self._gross is None:
            reach = max((max(l, r) for _, _, l, r in self.walls), default=0.0)
            segs = []
            for pts, closed, _, _ in self.walls:
                segs += _segments_of(pts if closed else _extend(pts, self.tol + reach))
            self._gross = planar_faces(segs, self.tol)
        return self._gross

    def seed_in_wall(self, seed):
        sx, sy = seed
        for pts, _, left, right in self.walls:
            reach = max(left, right)
            for a, b in zip(pts, pts[1:]):
                if (sx < min(a[0], b[0]) - reach or sx > max(a[0], b[0]) + reach
                        or sy < min(a[1], b[1]) - reach or sy > max(a[1], b[1]) + reach):
                    continue
                L = math.dist(a, b)
                if L < 1e-12:
                    continue
                tx, ty = (b[0] - a[0]) / L, (b[1] - a[1]) / L
                along = (sx - a[0]) * tx + (sy - a[1]) * ty
                across = -(sx - a[0]) * ty + (sy - a[1]) * tx
                if 0 <= along <= L and -right < across < left:
                    return True
        return False

    def derive(self, seed):
        seed = (float(seed["x"]), float(seed["y"])) if isinstance(seed, dict) else (float(seed[0]), float(seed[1]))
        if self.seed_in_wall(seed):
            return {"status": "seed-in-wall"}
        net = _pick(self._net_faces(), seed)
        if net is None:
            return {"status": "not-enclosed"}
        gross = _pick(self._gross_faces(), seed)
        return {
            "status": "ok",
            "boundary": [{"x": x, "y": y} for x, y in _drop_collinear(net[1])],
            "net_area_m2": net[0],
            "net_perimeter_m": _perimeter(net[1]),
            "gross_boundary": [{"x": x, "y": y} for x, y in _drop_collinear(gross[1])] if gross else None,
            "gross_area_m2": gross[0] if gross else None,
        }


def derive_space_boundary(walls, seed, tol=TOL):
    """The boundary of the space round `seed` ({x, y} or (x, y)) from `walls` (see SpacePlan).

    {status: 'ok', boundary: [{x, y}] (net, anticlockwise), net_area_m2, net_perimeter_m, gross_boundary: [...] | None,
    gross_area_m2: float | None}, or {status: 'not-enclosed' | 'seed-in-wall'}."""
    return SpacePlan(walls, tol).derive(seed)


# ── walls of a bundle ───────────────────────────────────────────────────────

def is_bounding_wall(element) -> bool:
    t = str(element.get("ifc_type") or "")
    return t.startswith(WALL_TYPES) or t == CURTAIN_WALL


def face_offsets(profile):
    """(left_m, right_m): from the path to the wall's left face and right face. The width is the sum of the band
    layer thicknesses, else the profile width; the left face is origin.x to the left (default half the width)."""
    bands = [l for l in profile.get("assembly") or () if l.get("type") != "region" and isinstance(l.get("thickness"), (int, float))]
    width = sum(l["thickness"] for l in bands) if bands else profile.get("width")
    width = float(width) if isinstance(width, (int, float)) and width > 0 else 0.0
    ox = (profile.get("origin") or {}).get("x")
    ox = float(ox) if isinstance(ox, (int, float)) else width / 2
    return ox, width - ox


def storey_members(model) -> dict:
    """{entity id: storey id} from the children of each Storey in the model.json hierarchy."""
    out = {}

    def walk(node, storey_id=None):
        if isinstance(node, dict):
            sid = node.get("id") if node.get("type") == "Storey" else storey_id
            for child in node.get("children", []) or ():
                walk(child, sid)
        elif isinstance(node, str) and storey_id:
            out.setdefault(node, storey_id)

    walk(model.get("hierarchy"))
    return out


def storey_levels(model, groups) -> dict:
    """{storey id: elevation (or None)} for Storeys in the hierarchy and storey Groups."""
    out = {}

    def walk(node):
        if isinstance(node, dict):
            if node.get("type") == "Storey" and "id" in node:
                e = node.get("elevation")
                out[node["id"]] = float(e) if isinstance(e, (int, float)) else None
            for child in node.get("children", []) or ():
                walk(child)

    walk(model.get("hierarchy"))
    for gid, g in (groups or {}).items():
        if isinstance(g, dict) and g.get("ifc_type") == "IfcBuildingStorey" and gid not in out:
            e = g.get("z_m", g.get("elevation_m"))
            out[gid] = float(e) if isinstance(e, (int, float)) else None
    return out


def storey_height(levels: dict, storey_id) -> float:
    """The next storey's elevation above this one minus this one's, else 2.7 m."""
    z = levels.get(storey_id)
    if z is None:
        return DEFAULT_STOREY_HEIGHT
    above = [e for e in levels.values() if e is not None and e > z + 1e-6]
    return min(above) - z if above else DEFAULT_STOREY_HEIGHT


def space_walls(model, elements, paths, profiles, groups, storey_id):
    """The walls bounding spaces on a storey, as SpacePlan wall dicts (with the element id as id): the elements whose
    ifc_type starts with IfcWall or is IfcCurtainWall, whose parent_group_id is the storey or which the storey lists
    in its children (hierarchy or storey group). Elements with no path or profile are left out."""
    members = storey_members(model)
    group = (groups or {}).get(storey_id) or {}
    listed = set(group.get("children") or ())
    out = []
    for eid, e in elements.items():
        if not isinstance(e, dict) or not is_bounding_wall(e):
            continue
        if not (e.get("parent_group_id") == storey_id or members.get(eid) == storey_id or eid in listed):
            continue
        path, profile = paths.get(e.get("path_id")), profiles.get(e.get("profile_id"))
        if not isinstance(path, dict) or not isinstance(profile, dict):
            continue
        left, right = face_offsets(profile)
        out.append({"id": eid, "segments": path.get("segments") or [], "closed": bool(path.get("closed")),
                    "left_m": left, "right_m": right})
    return out


def _read_folder(oebf_dir: Path, folder: str, ids=None) -> dict:
    out = {}
    d = Path(oebf_dir) / folder
    if not d.is_dir():
        return out
    files = [d / f"{i}.json" for i in ids] if ids is not None else sorted(d.glob("*.json"))
    for f in files:
        try:
            out[f.stem] = json.loads(f.read_text())
        except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
            continue
    return out


class BundleWalls:
    """The elements, paths, profiles and groups of a bundle, read once, with a SpacePlan per storey."""

    def __init__(self, oebf_dir, model=None):
        self.dir = Path(oebf_dir)
        self.model = model if model is not None else json.loads((self.dir / "model.json").read_text())
        self.elements = _read_folder(self.dir, "elements")
        self.paths = _read_folder(self.dir, "paths")
        self.profiles = _read_folder(self.dir, "profiles")
        self.groups = _read_folder(self.dir, "groups")
        self.levels = storey_levels(self.model, self.groups)
        self._plans = {}

    def walls(self, storey_id):
        return space_walls(self.model, self.elements, self.paths, self.profiles, self.groups, storey_id)

    def plan(self, storey_id) -> SpacePlan:
        if storey_id not in self._plans:
            self._plans[storey_id] = SpacePlan(self.walls(storey_id))
        return self._plans[storey_id]


def bundle_space_walls(oebf_dir, model, storey_id):
    """space_walls() for a bundle folder."""
    return BundleWalls(oebf_dir, model).walls(storey_id)


def derive_bundle_spaces(oebf_dir) -> dict:
    """{space id: {"space": the entity, "storey_id": ..., "height_m": storey height, **derive result}} for every space
    model.json lists that can be read, in the order listed."""
    bw = BundleWalls(oebf_dir)
    spaces = _read_folder(bw.dir, "spaces", [i for i in bw.model.get("spaces", []) or () if isinstance(i, str)])
    out = {}
    for sid, space in spaces.items():
        if not isinstance(space, dict) or not isinstance(space.get("seed"), dict):
            continue
        storey_id = space.get("storey_id")
        try:
            result = bw.plan(storey_id).derive(space["seed"])
        except (KeyError, TypeError, ValueError):
            continue
        out[sid] = {"space": space, "storey_id": storey_id, "height_m": storey_height(bw.levels, storey_id), **result}
    return out
