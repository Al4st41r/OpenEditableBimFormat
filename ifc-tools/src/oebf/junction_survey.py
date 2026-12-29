"""Survey the junctions of a bundle and assign details by junction type (#129).

Pure functions. The rules are pinned by ``fixtures/junction-survey/`` and
mirrored by ``viewer/src/detail/junctionSurvey.js``; keep the two identical.
"""
import copy
import json
import math
from pathlib import Path

from .roof_slopes import has_edge_slopes, roof_faces

TOL = 0.05
STACK_GAP = 0.6
BUILDUP_GAP = 0.001
DEFAULT_HEIGHT = 2.7
WALL_TYPES = ("IfcWall", "IfcWallStandardCase")
_KINDS = {
    "IfcWall": "wall", "IfcWallStandardCase": "wall", "IfcSlab": "slab",
    "IfcBeam": "beam", "IfcColumn": "column", "IfcRoof": "roof",
}
_DESCRIPTIONS = {
    "L": "L corner", "T": "T junction", "X": "crossing", "I": "straight joint",
    "S": "stacked junction", "ON": "wall on slab", "UNDER": "slab on wall", "EDGE": "slab edge at wall",
}
_SECTION = ("S", "ON", "UNDER", "EDGE")
_ORDERED = ("T", "S", "ON", "UNDER", "EDGE")


def _round_half_up(x):
    """JS Math.round: halves go towards positive infinity."""
    return math.floor(x + 0.5)


def _round5(x):
    return int(_round_half_up(x / 5) * 5)


def _round6(x):
    r = _round_half_up(x * 1e6) / 1e6
    return 0 if r == 0 else r


def _kind(el):
    return _KINDS.get((el or {}).get("ifc_type"), "other")


def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _is_upright(el):
    """A wall or column with at least two path points."""
    return bool(el) and _kind(el) in ("wall", "column") and len(el.get("points") or []) >= 2


def _is_wall(el):
    return _is_upright(el) and _kind(el) == "wall"


def _boundary(el):
    """Boundary points of a slab-like element (closing duplicate dropped), or None when it is not a candidate."""
    if not el or _kind(el) not in ("slab", "roof") or not _is_number(el.get("thickness_m")):
        return None
    pts = list(el.get("points") or [])
    if len(pts) >= 2 and pts[0]["x"] == pts[-1]["x"] and pts[0]["y"] == pts[-1]["y"]:
        pts.pop()
    return pts if len(pts) >= 3 else None


def _base(el):
    return min(p["z"] for p in el["points"])


def _height(el, profiles):
    h = (profiles.get(el.get("profile_id")) or {}).get("height")
    return h if _is_number(h) and h > 0 else DEFAULT_HEIGHT


def _top(el, profiles):
    return _base(el) + _height(el, profiles)


def _slab_top(el):
    e = el.get("elevation_m")
    return e if _is_number(e) else 0


def _slab_bottom(el):
    return _slab_top(el) - el["thickness_m"]


def _faces(el):
    """The roof faces of a slab's boundary, or None when it is flat or its slopes give no roof (README "Pitched slabs")."""
    if not has_edge_slopes(el):
        return None
    pts = _boundary(el)
    segs = [{"type": "line", "start": p, "end": pts[(i + 1) % len(pts)]} for i, p in enumerate(pts)]
    return roof_faces(el, {"segments": segs}).get("faces")


def _face_gradient(poly):
    """How steeply a face rises along x and y, from Newell's normal (roofSlopes.faceGradient)."""
    o, nx, ny, nz = poly[0], 0.0, 0.0, 0.0
    for i, p in enumerate(poly):
        q = poly[(i + 1) % len(poly)]
        nx += (p["y"] - q["y"]) * (p["rise"] + q["rise"])
        ny += (p["rise"] - q["rise"]) * (p["x"] + q["x"] - 2 * o["x"])
        nz += (p["x"] - q["x"]) * (p["y"] + q["y"] - 2 * o["y"])
    return -nx / nz, -ny / nz


def _rise_at(faces, x, y):
    """The roof's height above the eaves at (x, y): the plane of the face nearest in plan, at (x, y) held to that face."""
    if not faces:
        return 0
    best = None
    for face in faces:
        poly = face["poly"]
        qx, qy, d = x, y, 0.0
        if not _inside(poly, x, y):
            d = math.inf
            for i, a in enumerate(poly):
                cx, cy = _nearest_on_segment(x, y, a, poly[(i + 1) % len(poly)])
                dc = math.hypot(x - cx, y - cy)
                if dc < d:
                    qx, qy, d = cx, cy, dc
        if best and d >= best[0] - 1e-9:
            continue
        gx, gy = _face_gradient(poly)
        best = (d, poly[0]["rise"] + gx * (qx - poly[0]["x"]) + gy * (qy - poly[0]["y"]))
    return best[1]


def _buildups(elements):
    """Floor build-ups (#345): the slab-like candidates that share a boundary path and effective slopes (#371) and stack
    without a gap.

    Each is {"id": lowest layer id, "layers": slabs, highest top first}.
    """
    by_path, stacks = {}, []
    for el in elements:
        if _boundary(el) is None:
            continue
        path = el.get("boundary_path_id")
        if path:
            # a flat slab and a pitched one on one boundary are not one build-up
            slopes = tuple(el["edge_slopes_deg"]) if _faces(el) else None
            by_path.setdefault((path, slopes), []).append(el)
        else:
            stacks.append([el])
    for slabs in by_path.values():
        low = None
        for el in sorted(slabs, key=lambda e: (-_slab_top(e), e["id"])):
            if low is not None and low - _slab_top(el) <= BUILDUP_GAP:
                stacks[-1].append(el)
                low = min(low, _slab_bottom(el))
            else:
                stacks.append([el])
                low = _slab_bottom(el)
    return [{"id": min(e["id"] for e in layers), "layers": layers} for layers in stacks]


def _as_buildup(x):
    """x as a build-up: a build-up itself, a slab as one layer, else None."""
    if x and "layers" in x:
        return x
    return {"id": x["id"], "layers": [x]} if _boundary(x) is not None else None


def _length(el):
    pts = el["points"]
    return sum(math.hypot(pts[i + 1]["x"] - pts[i]["x"], pts[i + 1]["y"] - pts[i]["y"]) for i in range(len(pts) - 1))


def _half_width(el, profiles):
    w = (profiles.get(el.get("profile_id")) or {}).get("width")
    return w / 2 if _is_number(w) else 0


def _unit(ax, ay, bx, by):
    d = math.hypot(bx - ax, by - ay)
    return (0.0, 0.0) if d == 0 else ((bx - ax) / d, (by - ay) / d)


def _acute(d1, d2):
    dot = abs(d1[0] * d2[0] + d1[1] * d2[1])
    return math.degrees(math.acos(min(1.0, dot)))


def _end_info(el, at_start):
    """(end point, outward unit direction, end segment direction) for one end."""
    pts = el["points"]
    if at_start:
        p, q = pts[0], pts[1]
    else:
        p, q = pts[-1], pts[-2]
    return p, _unit(p["x"], p["y"], q["x"], q["y"])


def _longer(a, b):
    return [a["id"]] if _length(a) >= _length(b) else [b["id"]]


def _result(topology, elements, priority, point, angle):
    return {"topology": topology, "elements": elements, "priority": priority,
            "point": {"x": _round6(point[0]), "y": _round6(point[1]), "z": _round6(point[2])},
            "angle_deg": angle}


def _classify_plan(a, b, profiles):
    """Plan junction (L, T, X, I) of two walls at the same level, or None."""
    tol = TOL + max(_half_width(a, profiles), _half_width(b, profiles))
    z = _base(a)

    # End to end
    best = None
    for sa in (True, False):
        for sb in (True, False):
            pa, _ = _end_info(a, sa)
            pb, _ = _end_info(b, sb)
            d = math.hypot(pa["x"] - pb["x"], pa["y"] - pb["y"])
            if best is None or d < best[0]:
                best = (d, sa, sb)
    if best[0] <= tol:
        _, sa, sb = best
        pa, da = _end_info(a, sa)
        pb, db = _end_info(b, sb)
        dot = max(-1.0, min(1.0, da[0] * db[0] + da[1] * db[1]))
        theta = math.degrees(math.acos(dot))
        cross = da[0] * db[1] - da[1] * db[0]
        if abs(cross) < 1e-9:
            pt = ((pa["x"] + pb["x"]) / 2, (pa["y"] + pb["y"]) / 2)
        else:
            t = ((pb["x"] - pa["x"]) * db[1] - (pb["y"] - pa["y"]) * db[0]) / cross
            pt = (pa["x"] + t * da[0], pa["y"] + t * da[1])
        return _result("I" if theta >= 175 else "L", [a["id"], b["id"]], _longer(a, b),
                       (pt[0], pt[1], z), _round5(theta))

    # End on segment (T)
    for branch, through in ((b, a), (a, b)):
        for at_start in (True, False):
            p, _ = _end_info(branch, at_start)
            bpts = branch["points"]
            bseg = (bpts[0], bpts[1]) if at_start else (bpts[-2], bpts[-1])
            tpts = through["points"]
            for i in range(len(tpts) - 1):
                s, e = tpts[i], tpts[i + 1]
                sx, sy = e["x"] - s["x"], e["y"] - s["y"]
                l2 = sx * sx + sy * sy
                if l2 == 0:
                    continue
                t = ((p["x"] - s["x"]) * sx + (p["y"] - s["y"]) * sy) / l2
                if t < 0 or t > 1:
                    continue
                qx, qy = s["x"] + t * sx, s["y"] + t * sy
                if (math.hypot(qx - s["x"], qy - s["y"]) > tol and math.hypot(qx - e["x"], qy - e["y"]) > tol
                        and math.hypot(qx - p["x"], qy - p["y"]) <= tol):
                    angle = _acute(_unit(s["x"], s["y"], e["x"], e["y"]),
                                   _unit(bseg[0]["x"], bseg[0]["y"], bseg[1]["x"], bseg[1]["y"]))
                    return _result("T", [through["id"], branch["id"]], [through["id"]],
                                   (qx, qy, _base(through)), _round5(angle))

    # Crossing (X)
    ap, bp = a["points"], b["points"]
    for i in range(len(ap) - 1):
        for j in range(len(bp) - 1):
            p, r = ap[i], (ap[i + 1]["x"] - ap[i]["x"], ap[i + 1]["y"] - ap[i]["y"])
            q, s = bp[j], (bp[j + 1]["x"] - bp[j]["x"], bp[j + 1]["y"] - bp[j]["y"])
            den = r[0] * s[1] - r[1] * s[0]
            if abs(den) < 1e-12:
                continue
            t = ((q["x"] - p["x"]) * s[1] - (q["y"] - p["y"]) * s[0]) / den
            u = ((q["x"] - p["x"]) * r[1] - (q["y"] - p["y"]) * r[0]) / den
            if 0 < t < 1 and 0 < u < 1:
                angle = _acute(_unit(0, 0, *r), _unit(0, 0, *s))
                return _result("X", [a["id"], b["id"]], _longer(a, b),
                               (p["x"] + t * r[0], p["y"] + t * r[1], z), _round5(angle))
    return None


def _seg_dir(p, q):
    return _unit(p["x"], p["y"], q["x"], q["y"])


def _shared_run(p0, p1, q0, q1, tol):
    """The run's point (x, y) when segment u = (p0, p1) and v = (q0, q1) share a run, else None."""
    length = math.hypot(p1["x"] - p0["x"], p1["y"] - p0["y"])
    vlen = math.hypot(q1["x"] - q0["x"], q1["y"] - q0["y"])
    if length == 0 or vlen == 0:
        return None
    d = _seg_dir(p0, p1)
    if _acute(d, _seg_dir(q0, q1)) > 5:
        return None
    tq0 = (q0["x"] - p0["x"]) * d[0] + (q0["y"] - p0["y"]) * d[1]
    tq1 = (q1["x"] - p0["x"]) * d[0] + (q1["y"] - p0["y"]) * d[1]
    lo = max(0, min(tq0, tq1))
    hi = min(length, max(tq0, tq1))
    if not hi - lo > TOL:
        return None
    mid = (lo + hi) / 2
    mx, my = p0["x"] + d[0] * mid, p0["y"] + d[1] * mid
    v = _seg_dir(q0, q1)   # the same arithmetic as the JS twin: cross of the unit direction
    dist = abs(v[0] * (my - q0["y"]) - v[1] * (mx - q0["x"]))
    return (mx, my) if dist <= tol else None


def _inside(boundary, x, y):
    """Even-odd rule."""
    inside = False
    j = len(boundary) - 1
    for i in range(len(boundary)):
        xi, yi, xj, yj = boundary[i]["x"], boundary[i]["y"], boundary[j]["x"], boundary[j]["y"]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def _nearest_on_segment(x, y, p, q):
    sx, sy = q["x"] - p["x"], q["y"] - p["y"]
    l2 = sx * sx + sy * sy
    t = 0 if l2 == 0 else max(0, min(1, ((x - p["x"]) * sx + (y - p["y"]) * sy) / l2))
    return p["x"] + t * sx, p["y"] + t * sy


def _dist_to_segment(x, y, p, q):
    nx, ny = _nearest_on_segment(x, y, p, q)
    return math.hypot(x - nx, y - ny)


def _coverage(wall, boundary, tol):
    """(covered length, covered samples (x, y, length) in path order) of a wall over a slab boundary."""
    pts = wall["points"]
    total, samples = 0.0, []
    for k in range(len(pts) - 1):
        p, q = pts[k], pts[k + 1]
        seg = math.hypot(q["x"] - p["x"], q["y"] - p["y"])
        n = max(1, math.ceil(seg / 0.1))
        for i in range(n):
            t = (i + 0.5) / n
            x, y = p["x"] + (q["x"] - p["x"]) * t, p["y"] + (q["y"] - p["y"]) * t
            covered = _inside(boundary, x, y) or any(
                _dist_to_segment(x, y, boundary[e], boundary[(e + 1) % len(boundary)]) <= tol
                for e in range(len(boundary)))
            if covered:
                total += seg / n
                samples.append((x, y, seg / n))
    return total, samples


def _classify_stacked(a, b, profiles):
    lower, upper = (b, a) if _base(b) < _base(a) else (a, b)
    gap = _base(upper) - _top(lower, profiles)
    if gap < -TOL or gap > STACK_GAP:
        return None
    tol = TOL + max(_half_width(lower, profiles), _half_width(upper, profiles))
    lp, up = lower["points"], upper["points"]
    for i in range(len(lp) - 1):
        for j in range(len(up) - 1):
            m = _shared_run(lp[i], lp[i + 1], up[j], up[j + 1], tol)
            if m:
                return _result("S", [lower["id"], upper["id"]], [lower["id"]],
                               (m[0], m[1], _top(lower, profiles)), None)
    return None


def _classify_wall_slab(wall, buildup, profiles):
    """(section junction, named layer) of a wall and a floor or roof build-up, or None."""
    tol = TOL + _half_width(wall, profiles)
    layers = buildup["layers"]
    boundary = _boundary(layers[0])
    faces = _faces(layers[0])
    ids = [wall["id"]] + [e["id"] for e in layers]
    wbase, wtop = _base(wall), _top(wall, profiles)
    stop, sbot = _slab_top(layers[0]), min(_slab_bottom(e) for e in layers)
    over = None

    def covered():
        nonlocal over
        if over is None:
            over = _coverage(wall, boundary, tol)
        return over

    def middle():
        samples = covered()[1]
        return samples[len(samples) // 2] if samples else None

    def rise(p):
        return _rise_at(faces, p[0], p[1]) if faces else 0

    def meets(level, face, other):
        """The middle covered sample where `level` meets the bearing face (at `face` on the eaves) and is no nearer to
        the build-up's other face, when such samples are over TOL long and at least half the covered length (#371)."""
        def fits(r):
            d = abs(level - face - r)
            return d <= TOL and d <= abs(level - other - r)

        if not faces and not fits(0):   # flat: every sample alike
            return None
        length, samples = covered()
        met = [p for p in samples if fits(rise(p))] if faces else samples
        met_length = sum(p[2] for p in met)
        if length > TOL and met_length > TOL and met_length >= length / 2 - 1e-9:
            return met[len(met) // 2]
        return None

    # the bearing layer is chosen at the middle covered sample
    mid_rise = rise(middle()) if faces and middle() else 0
    # min and max return the first in layer order on a tie
    on = min(layers, key=lambda e: abs(wbase - mid_rise - _slab_top(e)))
    m = meets(wbase, _slab_top(on), sbot)
    if m:
        return _result("ON", ids, [on["id"]], (m[0], m[1], _slab_top(on) + rise(m)), None), on
    # a wall whose top is attached to a layer of a pitched build-up is under it, whatever its height
    attached = next((e for e in layers if e["id"] == wall.get("top_attach")), None) if faces else None
    under = attached or min(layers, key=lambda e: abs(wtop - mid_rise - _slab_bottom(e)))
    if attached:
        m = middle() if covered()[0] > TOL else None
    else:
        m = meets(wtop, _slab_bottom(under), stop)
    if m:
        return _result("UNDER", ids, [under["id"]], (m[0], m[1], _slab_bottom(under) + rise(m)), None), under
    # EDGE: the heights are compared at the run's point, so a later run may qualify on a pitch
    pts = wall["points"]
    for i in range(len(pts) - 1):
        for e in range(len(boundary)):
            m = _shared_run(pts[i], pts[i + 1], boundary[e], boundary[(e + 1) % len(boundary)], tol)
            if not m:
                continue
            r = rise(m)
            if sbot + r <= wtop + TOL and stop + r >= wbase - TOL:
                main = max(layers, key=lambda s: s["thickness_m"])
                return _result("EDGE", ids, [wall["id"]], (m[0], m[1], stop + r), None), main
    return None


def _classify(a, b, profiles):
    """(junction, named layer or None) of two candidates, or None."""
    if _is_upright(a) and _is_upright(b):
        overlap = min(_top(a, profiles), _top(b, profiles)) - max(_base(a), _base(b))
        smaller = min(_height(a, profiles), _height(b, profiles))
        if overlap >= smaller / 2:
            cls = _classify_plan(a, b, profiles) if _is_wall(a) and _is_wall(b) else None
        else:
            cls = _classify_stacked(a, b, profiles)
        return (cls, None) if cls else None
    for wall, slab in ((a, b), (b, a)):
        buildup = _as_buildup(slab)
        if _is_wall(wall) and buildup:
            return _classify_wall_slab(wall, buildup, profiles)
    return None


def classify_pair(a, b, profiles):
    """Classify how a and b meet, or return None. Applies every rule except the existing-junction skip."""
    found = _classify(a, b, profiles)
    return found[0] if found else None


def _classify_ids(ids, elements_by_id, profiles):
    """_classify for a junction's first two elements; a slab stands for its build-up among the listed slabs."""
    if len(ids) < 2:
        return None
    listed = [elements_by_id[i] for i in ids if elements_by_id.get(i)]
    buildups = _buildups(listed)

    def candidate(i):
        return next((u for u in buildups if any(e["id"] == i for e in u["layers"])), elements_by_id.get(i))

    return _classify(candidate(ids[0]), candidate(ids[1]), profiles)


def classify_junction(ids, elements_by_id, profiles):
    """Classify the junction listing these element ids, or return None."""
    found = _classify_ids(ids, elements_by_id, profiles)
    return found[0] if found else None


def _angle_text(angle):
    return "-" if angle is None else str(int(angle))


def junction_key(junction, elements_by_id, profiles):
    """The type key ``topology:kinds:profiles:angle`` of an existing or detected junction."""
    ids = list(junction.get("elements") or [])
    els = [elements_by_id.get(i) for i in ids]
    kinds = "+".join(sorted(_kind(e) for e in els))
    found = _classify_ids(ids, elements_by_id, profiles)
    if found:
        cls, named = found
        topology, angle = cls["topology"], cls["angle_deg"]
        order = [elements_by_id[i] for i in cls["elements"]]
        if named:
            order = [order[0], named]
    else:
        topology, angle, order = "?", None, els[:2]
    pids = [(e or {}).get("profile_id") or "-" for e in order]
    while len(pids) < 2:
        pids.append("-")
    profile_text = ">".join(pids) if topology in _ORDERED else "+".join(sorted(pids))
    return f"{topology}:{kinds}:{profile_text}:{_angle_text(angle)}"


def _parse_key(key):
    topology, kinds, profiles, angle = key.split(":")
    sep = ">" if topology in _ORDERED else "+"
    return topology, [k for k in kinds.split("+") if k], profiles.split(sep), None if angle == "-" else int(angle)


def detect_junctions(elements, profiles, junctions):
    """Find the plan and section junctions that no existing junction covers."""
    candidates = sorted([e for e in elements if _is_upright(e)] + _buildups(elements), key=lambda c: c["id"])
    by_id = {e["id"]: e for e in elements}
    used = {j.get("id") for j in junctions}
    covered = [set(j.get("elements") or []) for j in junctions]
    counters, found = {}, []
    for i, a in enumerate(candidates):
        for b in candidates[i + 1:]:
            if "layers" in a and "layers" in b:
                continue
            # A build-up is covered when a junction lists the wall and any of its layers
            ia, ib = ({e["id"] for e in c.get("layers", [c])} for c in (a, b))
            if any(ia & c and ib & c for c in covered):
                continue
            pair = _classify(a, b, profiles)
            if not pair:
                continue
            cls, named = pair
            top = cls["topology"]
            n = counters.get(top, 0)
            while True:
                n += 1
                jid = f"junction-{top.lower()}-{n}"
                if jid not in used:
                    break
            counters[top] = n
            used.add(jid)
            second = cls["elements"][1]
            if named and len(cls["elements"]) > 2:
                second = f"{named['id']} in a build-up of {len(cls['elements']) - 1} slabs"
            entity = {
                "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json", "id": jid, "type": "Junction",
                "description": (f"Detected {_DESCRIPTIONS[top]} between {cls['elements'][0]} and {second}"
                                + (" (section detail)" if top in _SECTION else "")),
                "elements": cls["elements"], "rule": "butt", "priority": cls["priority"], "trim_method": "none",
            }
            found.append({
                "id": jid, "topology": top, "elements": cls["elements"], "priority": cls["priority"],
                "point": cls["point"], "angle_deg": cls["angle_deg"],
                "key": junction_key(entity, by_id, profiles), "entity": entity,
            })
    return found


def _plane(topology):
    if topology in _SECTION:
        return "section"
    return "plan" if topology in ("L", "T", "X", "I") else None


def survey_junctions(junctions, elements, profiles):
    """Group junctions by type key; most junctions first, then by key."""
    by_id = {e["id"]: e for e in elements}
    groups = {}
    for j in junctions:
        key = junction_key(j, by_id, profiles)
        g = groups.get(key)
        if g is None:
            topology, kinds, profs, angle = _parse_key(key)
            g = groups[key] = {"key": key, "topology": topology, "plane": _plane(topology), "kinds": sorted(kinds), "profiles": profs,
                               "angle_deg": angle, "junction_ids": [], "with_detail": 0, "detail_ids": set()}
        g["junction_ids"].append(j["id"])
        if j.get("detail_id"):
            g["with_detail"] += 1
            g["detail_ids"].add(j["detail_id"])
    out = []
    for g in groups.values():
        g["junction_ids"].sort()
        g["detail_ids"] = sorted(g["detail_ids"])
        out.append(g)
    out.sort(key=lambda g: (-len(g["junction_ids"]), g["key"]))
    return out


def type_label(group):
    """A short human description of a group."""
    top, profs, angle = group["topology"], group["profiles"], group.get("angle_deg")
    p1 = profs[0] if profs else "-"
    p2 = profs[1] if len(profs) > 1 else "-"
    tail = f", {angle}°" if angle is not None else ""
    if top == "T":
        return f"T junction: {p1} (through) and {p2}{tail}"
    names = {"L": "L corner", "I": "Straight joint", "X": "Crossing"}
    if top in names:
        return f"{names[top]}: {p1} and {p2}{tail}"
    if top == "S":
        return f"Stacked (section): {p2} on {p1}"
    section = {"ON": ("Wall on slab (section)", "on"), "UNDER": ("Slab on wall (section)", "under"),
               "EDGE": ("Slab edge at wall (section)", "and")}
    if top in section:
        text, word = section[top]
        text = f"{text}: {p1}"
        return text if p2 == "-" else f"{text} {word} {p2}"
    kinds = group.get("kinds") or []
    if not kinds:
        return "Unclassified: no elements"
    named = [p for p in profs if p != "-"]
    return f"Unclassified: {' + '.join(kinds)}" + (f" ({', '.join(named)})" if named else "")


def assign_detail(junctions, group, detail_id, overwrite=False):
    """Copies of the group's junctions that take ``detail_id`` (only those without a detail unless ``overwrite``)."""
    ids = set(group["junction_ids"])
    changed = []
    for j in junctions:
        if j["id"] not in ids:
            continue
        if j.get("detail_id") and not overwrite:
            continue
        if j.get("detail_id") == detail_id:
            continue
        c = copy.deepcopy(j)
        c["detail_id"] = detail_id
        changed.append(c)
    return changed


def _read(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _polyline(root, path_id):
    pts = []
    pf = root / "paths" / f"{path_id}.json"
    if path_id and pf.is_file():
        segs = _read(pf).get("segments") or []
        if segs and segs[0].get("start"):
            pts = [segs[0]["start"]] + [s["end"] for s in segs if s.get("end")]
    return [{"x": p["x"], "y": p["y"], "z": p.get("z", 0)} for p in pts]


def _load_profile(root, profiles, pid):
    if pid and pid not in profiles:
        pfile = root / "profiles" / f"{pid}.json"
        data = _read(pfile) if pfile.is_file() else {}
        profiles[pid] = {"width": data.get("width"), "height": data.get("height_limit_m")}


def _roof_fields(root, slab):
    """The slab's edge slopes (#371), left out when its boundary path has a segment that is not a line: it is drawn flat."""
    if not has_edge_slopes(slab):
        return {}
    pf = root / "paths" / f"{slab.get('boundary_path_id')}.json"
    segs = (_read(pf).get("segments") or []) if pf.is_file() else []
    if any(s.get("type") != "line" for s in segs):
        return {}
    return {"edge_slopes_deg": slab["edge_slopes_deg"]}


def load_bundle_inputs(bundle_dir):
    """Read (elements, profiles, junctions) from a bundle folder. Slabs are returned as elements."""
    root = Path(bundle_dir)
    model = _read(root / "model.json")
    profiles, elements, junctions = {}, [], []
    for eid in model.get("elements", []):
        f = root / "elements" / f"{eid}.json"
        if not f.is_file():
            continue
        e = _read(f)
        pid = e.get("profile_id")
        _load_profile(root, profiles, pid)
        elements.append({"id": eid, "ifc_type": e.get("ifc_type"), "profile_id": pid,
                         "points": _polyline(root, e.get("path_id")),
                         **({"top_attach": e["top_attach"]} if e.get("top_attach") else {})})
    for sid in model.get("slabs", []):
        f = root / "slabs" / f"{sid}.json"
        if not f.is_file():
            continue
        e = _read(f)
        pid = e.get("profile_id")
        _load_profile(root, profiles, pid)
        elements.append({"id": sid, "ifc_type": e.get("ifc_type") or "IfcSlab", "profile_id": pid,
                         "points": _polyline(root, e.get("boundary_path_id")),
                         "boundary_path_id": e.get("boundary_path_id"),
                         "elevation_m": e.get("elevation_m", 0), "thickness_m": e.get("thickness_m"),
                         **_roof_fields(root, e)})
    for jid in model.get("junctions", []):
        f = root / "junctions" / f"{jid}.json"
        if f.is_file():
            junctions.append(_read(f))
    return elements, profiles, junctions
