"""Survey the junctions of a bundle and assign details by junction type (#129).

Pure functions. The rules are pinned by ``fixtures/junction-survey/`` and
mirrored by ``viewer/src/detail/junctionSurvey.js``; keep the two identical.
"""
import copy
import json
import math
from pathlib import Path

TOL = 0.05
WALL_TYPES = ("IfcWall", "IfcWallStandardCase")
_KINDS = {
    "IfcWall": "wall", "IfcWallStandardCase": "wall", "IfcSlab": "slab",
    "IfcBeam": "beam", "IfcColumn": "column", "IfcRoof": "roof",
}
_DESCRIPTIONS = {"L": "L corner", "T": "T junction", "X": "crossing", "I": "straight joint"}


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


def _is_wall(el):
    return bool(el) and el.get("ifc_type") in WALL_TYPES and len(el.get("points") or []) >= 2


def _base(el):
    return min(p["z"] for p in el["points"])


def _length(el):
    pts = el["points"]
    return sum(math.hypot(pts[i + 1]["x"] - pts[i]["x"], pts[i + 1]["y"] - pts[i]["y"]) for i in range(len(pts) - 1))


def _half_width(el, profiles):
    w = (profiles.get(el.get("profile_id")) or {}).get("width")
    return w / 2 if isinstance(w, (int, float)) else 0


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


def classify_pair(a, b, profiles):
    """Classify how walls a and b meet, or return None. Applies every rule except the existing-junction skip."""
    if not (_is_wall(a) and _is_wall(b)):
        return None
    if abs(_base(a) - _base(b)) > TOL:
        return None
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


def _angle_text(angle):
    return "-" if angle is None else str(int(angle))


def junction_key(junction, elements_by_id, profiles):
    """The type key ``topology:kinds:profiles:angle`` of an existing or detected junction."""
    ids = list(junction.get("elements") or [])
    els = [elements_by_id.get(i) for i in ids]
    kinds = "+".join(sorted(_kind(e) for e in els))
    first = els[:2]
    cls = None
    if len(first) == 2:
        cls = classify_pair(first[0], first[1], profiles)
    if cls:
        topology, angle = cls["topology"], cls["angle_deg"]
        order = [elements_by_id[i] for i in cls["elements"]]
    else:
        topology, angle, order = "?", None, first
    pids = [(e or {}).get("profile_id") or "-" for e in order]
    while len(pids) < 2 and topology != "T":
        pids.append("-")
    profile_text = ">".join(pids) if topology == "T" else "+".join(sorted(pids))
    return f"{topology}:{kinds}:{profile_text}:{_angle_text(angle)}"


def _parse_key(key):
    topology, kinds, profiles, angle = key.split(":")
    sep = ">" if topology == "T" else "+"
    return topology, kinds.split("+"), profiles.split(sep), None if angle == "-" else int(angle)


def detect_junctions(elements, profiles, junctions):
    """Find the wall-to-wall junctions that no existing junction covers."""
    walls = sorted((e for e in elements if _is_wall(e)), key=lambda e: e["id"])
    used = {j.get("id") for j in junctions}
    covered = [set(j.get("elements") or []) for j in junctions]
    counters, found = {}, []
    for i, a in enumerate(walls):
        for b in walls[i + 1:]:
            if any(a["id"] in c and b["id"] in c for c in covered):
                continue
            cls = classify_pair(a, b, profiles)
            if not cls:
                continue
            top = cls["topology"]
            n = counters.get(top, 0)
            while True:
                n += 1
                jid = f"junction-{top.lower()}-{n}"
                if jid not in used:
                    break
            counters[top] = n
            used.add(jid)
            entity = {
                "$schema": "oebf://schema/0.1/junction", "id": jid, "type": "Junction",
                "description": f"Detected {_DESCRIPTIONS[top]} between {cls['elements'][0]} and {cls['elements'][1]}",
                "elements": cls["elements"], "rule": "butt", "priority": cls["priority"], "trim_method": "none",
            }
            by_id = {e["id"]: e for e in (a, b)}
            found.append({
                "id": jid, "topology": top, "elements": cls["elements"], "priority": cls["priority"],
                "point": cls["point"], "angle_deg": cls["angle_deg"],
                "key": junction_key(entity, by_id, profiles), "entity": entity,
            })
    return found


def survey_junctions(junctions, elements, profiles):
    """Group junctions by type key; most junctions first, then by key."""
    by_id = {e["id"]: e for e in elements}
    groups = {}
    for j in junctions:
        key = junction_key(j, by_id, profiles)
        g = groups.get(key)
        if g is None:
            topology, kinds, profs, angle = _parse_key(key)
            g = groups[key] = {"key": key, "topology": topology, "kinds": sorted(kinds), "profiles": profs,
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
    tail = f", {angle}°" if angle is not None else ""
    if top == "T":
        return f"T junction: {profs[0]} (through) and {profs[1]}{tail}"
    names = {"L": "L corner", "I": "Straight joint", "X": "Crossing"}
    if top in names:
        return f"{names[top]}: {' and '.join(profs)}{tail}"
    return "Unclassified"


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


def load_bundle_inputs(bundle_dir):
    """Read (elements, profiles, junctions) from a bundle folder."""
    root = Path(bundle_dir)
    model = _read(root / "model.json")
    profiles, elements, junctions = {}, [], []
    for eid in model.get("elements", []):
        f = root / "elements" / f"{eid}.json"
        if not f.is_file():
            continue
        e = _read(f)
        pts = []
        pf = root / "paths" / f"{e.get('path_id')}.json"
        if e.get("path_id") and pf.is_file():
            segs = _read(pf).get("segments") or []
            if segs and segs[0].get("start"):
                pts = [segs[0]["start"]] + [s["end"] for s in segs if s.get("end")]
        pts = [{"x": p["x"], "y": p["y"], "z": p.get("z", 0)} for p in pts]
        pid = e.get("profile_id")
        if pid and pid not in profiles:
            pfile = root / "profiles" / f"{pid}.json"
            profiles[pid] = {"width": _read(pfile).get("width") if pfile.is_file() else None}
        elements.append({"id": eid, "ifc_type": e.get("ifc_type"), "profile_id": pid, "points": pts})
    for jid in model.get("junctions", []):
        f = root / "junctions" / f"{jid}.json"
        if f.is_file():
            junctions.append(_read(f))
    return elements, profiles, junctions
