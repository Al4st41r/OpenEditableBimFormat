"""
rules.py — the second tier of validation: design rules on a bundle that already passes its schemas and
cross-references (#286).

    oebf check path/to/project.oebf          (the same as oebf validate --rules)

Each rule returns Problems in the format of validate.py, with codes catalogued in validation-codes.json under
"tier": "rules". Errors are a model that cannot be built as drawn (an opening wider than its wall); warnings are a
design question for a person (a membrane that stops at a junction). The rules only use answers the code already
computes: path lengths (as ifc_openings.point_along), profile layer functions, detail members and region polygons.

A rule skips any entity whose data it cannot read; the first tier reports those.
"""

import json
import math
from bisect import bisect_left
from pathlib import Path

from . import wall_top
from .top_attach import resolve
from .validate import KIND_BY_IFC, Problem, _pointer
from .wall_top import _area, _clip_half, _convex_parts

TOL = 1e-6              # m: an opening may end this far past its wall's end
OVERLAP_AREA = 1e-8     # m² (0.01 mm²): less than this is a shared edge, not an overlap


def _load_folder(bundle: Path, folder: str) -> dict:
    out = {}
    d = bundle / folder
    if d.is_dir():
        for f in sorted(d.glob("*.json")):
            try:
                doc = json.loads(f.read_text())
            except (json.JSONDecodeError, UnicodeDecodeError):
                continue
            if isinstance(doc, dict):
                out[f.stem] = doc
    return out


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def path_length(path: dict):
    """The length of a path along the straight chord of each segment, as ifc_openings.point_along measures an
    opening's path_position; an arc segment is measured along its arc when it gives a centre or a mid point, with its
    rise (#371). None when a segment cannot be read."""
    total = 0.0
    for seg in path.get("segments", []):
        pts = [seg.get("start"), seg.get("end")] if "start" in seg else [(seg.get("points") or [None])[0], (seg.get("points") or [None])[-1]]
        if not all(isinstance(p, dict) and _num(p.get("x")) and _num(p.get("y")) for p in pts):
            return None
        s, e = pts
        dz = (e.get("z", 0.0) or 0.0) - (s.get("z", 0.0) or 0.0)
        chord = math.sqrt((e["x"] - s["x"]) ** 2 + (e["y"] - s["y"]) ** 2 + dz ** 2)
        mid = seg.get("mid")
        if seg.get("type") == "arc" and isinstance(mid, dict) and _num(mid.get("x")) and _num(mid.get("y")):
            arc = _arc_length(s, mid, e)
            total += math.hypot(arc, dz) if arc else chord
        else:
            total += chord
    return total


def _arc_length(s, m, e):
    """The length of the circular arc through s, m and e in plan; None when the three points are in line."""
    ax, ay, bx, by, cx, cy = s["x"], s["y"], m["x"], m["y"], e["x"], e["y"]
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if abs(d) < 1e-12:
        return None
    ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d
    uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d
    r = math.hypot(ax - ux, ay - uy)
    a0, a1, a2 = (math.atan2(p[1] - uy, p[0] - ux) for p in ((ax, ay), (bx, by), (cx, cy)))
    sweep = (a2 - a0) % (2 * math.pi)
    if (a1 - a0) % (2 * math.pi) > sweep:      # the mid point is on the other side: the arc runs clockwise
        sweep = 2 * math.pi - sweep
    return r * sweep


_SEGMENT_POINTS = {"line": ("start", "end"), "arc": ("start", "mid", "end"), "bezier": ("start", "cp1", "cp2", "end"),
                   "spline": ("points",)}


def _path_readable(path) -> bool:
    """Whether every segment of a path has the points its type needs, as the path schema. The browser port has the same
    function (pathReadable in aiRules.js): a guess at the missing part would move every distance after it (#373)."""
    segments = path.get("segments") if isinstance(path, dict) else None
    if not isinstance(segments, list):
        return False
    for seg in segments:
        kind = seg.get("type") if isinstance(seg, dict) else None
        if not isinstance(kind, str) or kind not in _SEGMENT_POINTS:
            return False
        if kind == "spline":
            points = seg.get("points")
            if not isinstance(points, list) or len(points) < 2:
                return False
        else:
            points = [seg.get(key) for key in _SEGMENT_POINTS[kind]]
        if not all(isinstance(p, dict) and all(_num(p.get(k)) and math.isfinite(p[k]) for k in "xyz") for p in points):
            return False
    return True


# ── openings ────────────────────────────────────────────────────────────────

def check_openings(b, add):
    """An opening must fit along its host wall: no wider than the wall's path, and within it. A slab opening (no wall
    host) is checked by check_slab_openings."""
    for oid, o in b["openings"].items():
        rel = f"openings/{oid}.json"
        host = b["elements"].get(o.get("host_element_id"))
        if host is None:
            continue
        if o.get("path_id") != host.get("path_id"):
            add("opening-path-host", rel, f'path "{o.get("path_id")}" is not the path of host element "{o.get("host_element_id")}" '
                f'("{host.get("path_id")}"), so the opening is placed along a different line from its wall', "/path_id")
        path = b["paths"].get(host.get("path_id"))
        width, pos = o.get("width_m"), o.get("path_position")
        length = path_length(path) if path else None
        if length is None or not _num(width) or not _num(pos):
            continue
        so, eo = _offsets(host)
        end = length - eo
        if width > (length - so - eo) + TOL:
            if so or eo:
                add("opening-too-wide", rel, f"width_m ({width}) is wider than host element "
                    f'"{o["host_element_id"]}", whose path is {round(length, 4)} m long less its start_offset {_trim(so)} '
                    f"and end_offset {_trim(eo)}, so the wall is {_trim(length - so - eo)} m long", "/width_m")
            else:
                add("opening-too-wide", rel, f"width_m ({width}) is wider than host element "
                    f'"{o["host_element_id"]}", whose path is {round(length, 4)} m long', "/width_m")
        elif pos < so - TOL or pos + width > end + TOL:
            if so or eo:
                add("opening-outside-host", rel, f"the opening runs from {round(pos, 4)} to {round(pos + width, 4)} m along the path, "
                    f'but host element "{o["host_element_id"]}" runs from {_trim(so)} to {_trim(end)} m '
                    f"(path length {_trim(length)} m less start_offset {_trim(so)} and end_offset {_trim(eo)})", "/path_position")
            else:
                add("opening-outside-host", rel, f"the opening runs from {round(pos, 4)} to {round(pos + width, 4)} m along the path, "
                    f'but host element "{o["host_element_id"]}" runs from 0 to {round(length, 4)} m', "/path_position")


def _trim(x) -> str:
    """round(x, 4) as text, a whole number without its .0 (a JSON 0.0 and 0 read alike in the browser port)."""
    r = round(x, 4)
    return str(int(r)) if r == int(r) else str(r)


def _offsets(element):
    """An element's start_offset and end_offset (metres removed from each end of its path); 0 when not a number."""
    so, eo = element.get("start_offset"), element.get("end_offset")
    return (so if _num(so) else 0), (eo if _num(eo) else 0)


DEFAULT_WALL_HEIGHT = 2.7   # m: ifc_exporter.WALL_HEIGHT, a wall whose profile gives no height_limit_m


def _wall_opening(b, o):
    """The wall element hosting an opening (None for a slab opening, or a host that is not a wall)."""
    if o.get("boundary_path_id"):
        return None
    host = b["elements"].get(o.get("host_element_id"))
    if host is None or _kind(host) != "wall":
        return None
    return host


def _sill(o):
    """An opening's sill_height_m: 0 when absent, None when present but not a number."""
    sill = o.get("sill_height_m")
    if sill is None:
        return 0
    return sill if _num(sill) else None


def _reader(b):
    """top_attach.resolve's read(rel) over the loaded bundle: KeyError when the entity is missing."""
    def read(rel):
        folder, name = rel.split("/", 1)
        doc = b[folder][name.removesuffix(".json")]
        if folder == "paths" and not _path_readable(doc):
            raise KeyError(rel)
        return doc
    return read


def _along(pts, lengths, s):
    """The point (x, y, z) at distance s along a polyline with cumulative `lengths`, clamped to its ends."""
    s = max(0.0, min(s, lengths[-1]))
    i = min(max(bisect_left(lengths, s), 1), len(pts) - 1)
    t = (s - lengths[i - 1]) / (lengths[i] - lengths[i - 1])
    return tuple(a + (c - a) * t for a, c in zip(pts[i - 1], pts[i]))


def check_opening_heights(b, add):
    """A wall opening's top (sill_height_m + height_m) must not be above the wall's height: the profile's
    height_limit_m (2.7 m when absent or 0). On a wall with a sloping `top` or a usable `top_attach` the height is
    measured from the path at the middle of the opening to the top at its start, middle and end (the profile height
    where no plane applies), and the lowest of the three counts."""
    from .query import path_points   # late: only this rule needs the query module
    for oid, o in b["openings"].items():
        host = _wall_opening(b, o)
        sill, height = _sill(o), o.get("height_m")
        if host is None or sill is None or not _num(height):
            continue
        top_of_host = resolve(host, _reader(b), warn=lambda _: None).get("top")
        planes, pts = [], []
        if top_of_host:
            path = b["paths"].get(host.get("path_id"))
            if not _path_readable(path):
                continue
            pts = path_points(path, arc_steps=32)     # arcs in the viewer's 32 chords, as parsePath
            if len(pts) < 2:
                continue
            planes = wall_top.planes(top_of_host, pts[0], pts[-1])
        pid = host.get("profile_id")
        profile = b["profiles"].get(pid)
        if profile is None:
            continue
        limit = profile.get("height_limit_m")
        if _num(limit) and limit > 0:
            wall, source = limit, f'profile "{pid}" height_limit_m'
        else:
            wall, source = DEFAULT_WALL_HEIGHT, f'the default, as profile "{pid}" has no height_limit_m'
        if planes:
            pos, width = o.get("path_position"), o.get("width_m")
            if not (_num(pos) and _num(width)):
                continue
            lengths = [0.0]
            for p, q in zip(pts, pts[1:]):
                lengths.append(lengths[-1] + math.dist(p, q))
            datum = _along(pts, lengths, pos + width / 2)[2]
            profile_height, profile_source, wall = wall, source, math.inf
            for s in (pos, pos + width / 2, pos + width):
                x, y, z = _along(pts, lengths, s)
                t = wall_top.top_z(planes, x, y)
                if math.isfinite(t):
                    here, why = t - datum, f"its sloping or attached top, {_trim(s)} m along the path"
                else:
                    here, why = z + profile_height - datum, profile_source
                if here < wall - 1e-9:
                    wall, source = here, why
        top = sill + height
        if top > wall + TOL:
            add("opening-too-tall", f"openings/{oid}.json", f"sill_height_m ({sill}) + height_m ({height}) puts the top of the "
                f'opening at {round(top, 4)} m, above the {round(wall, 4)} m height of host element "{o["host_element_id"]}" ({source})',
                "/height_m")


def check_opening_overlaps(b, add):
    """Two openings of one wall should not overlap: they overlap when their spans along the path and their vertical
    ranges (sill_height_m to sill_height_m + height_m) both overlap, so a window above a door is fine. Reported once
    per pair, on the later opening id. An opening without a numeric height_m is not compared."""
    by_host: dict = {}
    for oid in sorted(b["openings"]):
        o = b["openings"][oid]
        sill = _sill(o)
        if _wall_opening(b, o) is None or sill is None:
            continue
        if not (_num(o.get("path_position")) and _num(o.get("width_m")) and _num(o.get("height_m"))):
            continue
        by_host.setdefault(o["host_element_id"], []).append((oid, o, sill))
    for host_id, group in by_host.items():
        for i, (aid, a, asill) in enumerate(group):
            for bid, o, bsill in group[i + 1:]:
                along = min(a["path_position"] + a["width_m"], o["path_position"] + o["width_m"]) - max(a["path_position"], o["path_position"])
                up = min(asill + a["height_m"], bsill + o["height_m"]) - max(asill, bsill)
                if along > TOL and up > TOL:
                    add("opening-overlap", f"openings/{bid}.json", f'overlaps opening "{aid}" on host element "{host_id}" '
                        f"by {round(along, 4)} m along the path and {round(up, 4)} m in height", "/path_position")


def _plan_ring(path: dict):
    """A closed path's outline in plan as [(x, y)]: the start of each segment, an arc's mid point and a spline's
    points. None when a point cannot be read."""
    ring = []
    for seg in path.get("segments", []):
        pts = (seg.get("points") or [])[:-1] if "points" in seg else [seg.get("start")] + ([seg["mid"]] if seg.get("type") == "arc" and seg.get("mid") else [])
        for p in pts:
            if not (isinstance(p, dict) and _num(p.get("x")) and _num(p.get("y"))):
                return None
            ring.append((p["x"], p["y"]))
    return ring if len(ring) >= 3 else None


def _inside_ring(ring, x, y, tol=1e-6) -> bool:
    """Whether (x, y) is inside the ring or on its edge (within tol)."""
    inside = False
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        dx, dy = bx - ax, by - ay
        t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) if dx or dy else 0.0
        if math.hypot(ax + t * dx - x, ay + t * dy - y) <= tol:
            return True
        if (ay > y) != (by > y) and x < ax + (y - ay) * dx / dy:
            inside = not inside
    return inside


def check_slab_openings(b, add):
    """A slab opening's outline should lie inside its host slab's outline (#258); one that does not cuts nothing there."""
    for oid, o in b["openings"].items():
        slab = b["slabs"].get(o.get("host_element_id"))
        outline = b["paths"].get(o.get("boundary_path_id"))
        boundary = b["paths"].get((slab or {}).get("boundary_path_id"))
        if "boundary_path_id" not in o or not (slab and outline and boundary):
            continue
        ring, host_ring = _plan_ring(outline), _plan_ring(boundary)
        if ring is None or host_ring is None:
            continue
        out = [(x, y) for x, y in ring if not _inside_ring(host_ring, x, y)]
        if out:
            x, y = out[0]
            add("opening-outside-slab", f"openings/{oid}.json",
                f'{len(out)} of the {len(ring)} points of boundary path "{o["boundary_path_id"]}" lie outside host slab '
                f'"{o["host_element_id"]}" (the first at x {round(x, 4)}, y {round(y, 4)})', "/boundary_path_id")


# ── junctions and their details ─────────────────────────────────────────────

def _kind(element: dict) -> str:
    return KIND_BY_IFC.get(element.get("ifc_type"), "other")


def _build_up(profile) -> tuple | None:
    """A profile's band layers as (material, thickness) in order: two profiles with the same build-up fit one detail."""
    if not isinstance(profile, dict):
        return None
    return tuple((l.get("material_id"), round(l.get("thickness") or 0, 4))
                 for l in profile.get("assembly", []) if isinstance(l, dict) and l.get("type") != "region")


def check_detail_fit(b, add):
    """A junction's detail must be drawn for what the junction joins: a member of each kind of element (a detail with
    no wall member cannot be placed on a wall), drawn for the same build-up, and for the junction's rule. A detail may
    have more members than the junction has elements (the column at a corner), and one member may stand for two
    elements of the same kind (the walls above and below a floor), so only a kind with no member at all counts.
    The detail's condition is advisory (detailUsage.js), so all three are warnings."""
    for jid, j in b["junctions"].items():
        detail = b["details"].get(j.get("detail_id"))
        if j.get("type") != "Junction" or detail is None:
            continue
        rel, did = f"junctions/{jid}.json", j["detail_id"]
        members = [m for m in detail.get("members", []) if isinstance(m, dict)]
        for i, eid in enumerate(j.get("elements", [])):
            e = b["elements"].get(eid)
            if e is None:
                continue
            kind = _kind(e)
            have = [m for m in members if m.get("kind") == kind]
            if not have:
                add("detail-kind-missing", rel, f'detail "{did}" has no {kind} member, so it is not drawn for "{eid}" '
                    f'(members: {", ".join(sorted(str(m.get("kind")) for m in members)) or "none"})', f"/elements/{i}")
                continue
            mine = _build_up(b["profiles"].get(e.get("profile_id")))
            ups = {_build_up(b["profiles"].get(m.get("profile_id"))) for m in have}
            if mine is not None and None not in ups and mine not in ups:
                names = ", ".join(sorted(str(m.get("profile_id")) for m in have))
                add("detail-profile-mismatch", rel, f'element "{eid}" uses profile "{e.get("profile_id")}", whose layers differ from '
                    f'every {kind} member of detail "{did}" ({names}), so the detail was drawn for a different build-up', f"/elements/{i}")
        rule = detail.get("condition", {}).get("rule")
        if rule and j.get("rule") and rule != j["rule"]:
            add("detail-rule-mismatch", rel, f'the junction rule is "{j["rule"]}" but detail "{did}" is drawn for "{rule}"', "/rule")


def drawn_for(profile: dict) -> dict:
    """What a detail member records of its profile when the detail is drawn (#300): the profile's width and the
    across-size of each layer in assembly order, a band layer's thickness and a region layer's width across the
    profile (its vertices' x extent). check_detail_drawn_for compares the record with the profile as it is now."""
    layers = []
    for layer in profile.get("assembly", []):
        if layer.get("type") == "region":
            xs = [v.get("x") for v in layer.get("vertices", []) if isinstance(v, dict) and _num(v.get("x"))]
            layers.append(round(max(xs) - min(xs), 4) if xs else 0)
        else:
            t = layer.get("thickness")
            layers.append(round(t, 4) if _num(t) else 0)
    width = profile.get("width")
    return {"width_m": round(width, 4) if _num(width) else round(sum(layers), 4), "layers": layers}


def _mm(values) -> str:
    return ", ".join(_trim(v * 1000) for v in values)


def _same(a, b) -> bool:
    return _num(a) and _num(b) and round(a, 4) == round(b, 4)


THERMAL_KEYS = ("u_value", "thermal_transmittance", "r_value")


def _stale(rec: dict, now: dict) -> bool:
    """Whether a profile record (width_m, layers) no longer matches the profile as it is now (see drawn_for). A part the
    record leaves out is not compared."""
    was_w, was_l = rec.get("width_m"), rec.get("layers")
    stale_w = was_w is not None and not _same(was_w, now["width_m"])
    stale_l = isinstance(was_l, list) and (len(was_l) != len(now["layers"]) or not all(_same(a, c) for a, c in zip(was_l, now["layers"])))
    return stale_w or stale_l


def _was(rec: dict) -> str:
    """A profile record in words."""
    was_w, was_l = rec.get("width_m"), rec.get("layers")
    was = f"{_trim(was_w)} m wide" if _num(was_w) else "an unrecorded width"
    if isinstance(was_l, list) and all(_num(v) for v in was_l):
        was += f" with layers {_mm(was_l)} mm"
    return was


def _now(now: dict) -> str:
    return f'{_trim(now["width_m"])} m wide with layers {_mm(now["layers"])} mm'


def _stale_record(b, rec, pid):
    """The profile's build-up now, when `rec` is a record of the known profile `pid` that no longer matches it."""
    profile = b["profiles"].get(pid) if isinstance(rec, dict) else None
    if not isinstance(profile, dict):
        return None
    now = drawn_for(profile)
    return now if _stale(rec, now) else None


def check_detail_drawn_for(b, add):
    """A detail drawn for one build-up still describes it after the profile changes (#300): its layer_ends, placements,
    clip and regions are numbers worked out from the old widths. Each member may record drawn_for, the profile as it
    was drawn (see drawn_for); a member whose profile no longer matches the record is stale. A member without the
    record is not checked. A region that draws a layer of a profile that is not a member may record it in the same way,
    in stands_for.drawn_for (#343). The junctions where the detail is placed are named, and for a member any element
    using the profile that carries a thermal property (a U-value), which may also be out of date, as information only; a
    property with a property_basis entry is left to check_property_basis."""
    placed: dict = {}
    for jid in sorted(b["junctions"]):
        did = b["junctions"][jid].get("detail_id")
        if isinstance(did, str):
            placed.setdefault(did, []).append(jid)
    for did, d in b["details"].items():
        where = f'placed at {", ".join(placed[did])}' if did in placed else "placed at no junction"
        for i, m in enumerate(d.get("members", [])):
            rec = m.get("drawn_for") if isinstance(m, dict) else None
            now = _stale_record(b, rec, m.get("profile_id")) if isinstance(rec, dict) else None
            if now is None:
                continue
            pid = m["profile_id"]
            msg = (f'member "{m.get("role")}" was drawn for profile "{pid}" {_was(rec)}; the profile is now {_now(now)}, '
                   f'so the layer_ends, placements, clip and regions of detail "{did}" may describe the old build-up ({where})')
            thermal = sorted({(eid, k) for eid, e in b["elements"].items() if e.get("profile_id") == pid
                              for k in (e.get("properties") or {}) if isinstance(k, str) and any(t in k.lower() for t in THERMAL_KEYS)
                              and not isinstance((e.get("property_basis") or {}).get(k), dict)})
            if thermal:
                msg += "; " + ", ".join(f'{k} of "{eid}"' for eid, k in thermal) + " may also need recalculating"
            add("detail-stale", f"details/{did}.json", msg, _pointer("members", i, "drawn_for"))
        for i, region in enumerate((d.get("geometry") or {}).get("regions", [])):
            sf = region.get("stands_for") if isinstance(region, dict) else None
            rec = sf.get("drawn_for") if isinstance(sf, dict) else None
            now = _stale_record(b, rec, sf.get("profile_id")) if isinstance(rec, dict) else None
            if now is None:
                continue
            add("detail-stale", f"details/{did}.json",
                f'region {i} ({region.get("material_id")}) stands for layer {sf.get("layer")} of profile "{sf["profile_id"]}", '
                f"drawn when it was {_was(rec)}; the profile is now {_now(now)}, so the region may describe the old build-up ({where})",
                _pointer("geometry", "regions", i, "stands_for", "drawn_for"))


LAYER_FIELDS = ("layer_ends", "layer_units", "layer_bonds", "layer_starts")


def check_detail_layers(b, add):
    """A detail member's per-layer settings (insertion, layer_ends, layer_units, layer_bonds, layer_starts) name layers
    by number; after a layer is removed from the profile a number may name no layer (#300), and the setting is
    ignored. A region's stands_for.layer (#343) must name a layer of its profile too."""
    def numbers(pid):
        profile = b["profiles"].get(pid)
        if not isinstance(profile, dict):
            return None
        return [l.get("layer") for l in profile.get("assembly", []) if isinstance(l, dict)]

    for did, d in b["details"].items():
        for i, m in enumerate(d.get("members", [])):
            have = numbers(m.get("profile_id"))
            if have is None:
                continue
            names = ", ".join(str(n) for n in have)
            refs = []
            ins = m.get("insertion")
            if isinstance(ins, dict) and "layer" in ins:
                refs.append(("insertion", ins["layer"], _pointer("members", i, "insertion", "layer")))
            for field in LAYER_FIELDS:
                for k, e in enumerate(m.get(field) or []):
                    if isinstance(e, dict) and "layer" in e:
                        refs.append((field, e["layer"], _pointer("members", i, field, k, "layer")))
            for field, n, ptr in refs:
                if n not in have:
                    add("detail-layer-missing", f"details/{did}.json", f'member "{m.get("role")}" {field} names layer {n}, but profile '
                        f'"{m["profile_id"]}" has layers {names}, so the setting is ignored', ptr)
        for i, region in enumerate((d.get("geometry") or {}).get("regions", [])):
            sf = region.get("stands_for") if isinstance(region, dict) else None
            if not (isinstance(sf, dict) and "layer" in sf):
                continue
            have = numbers(sf.get("profile_id"))
            if have is not None and sf["layer"] not in have:
                add("detail-layer-missing", f"details/{did}.json", f'region {i} ({region.get("material_id")}) stands for layer {sf["layer"]}, '
                    f'but profile "{sf["profile_id"]}" has layers {", ".join(str(n) for n in have)}',
                    _pointer("geometry", "regions", i, "stands_for", "layer"))


def check_property_basis(b, add):
    """A property worked out from a profile's build-up (a U-value) may record that build-up in the element's
    property_basis (#343); it may need recalculating when the element's profile no longer matches the record."""
    for eid, e in b["elements"].items():
        basis, properties, pid = e.get("property_basis"), e.get("properties"), e.get("profile_id")
        if not (isinstance(basis, dict) and isinstance(properties, dict)):
            continue
        for key in sorted(basis):
            rec = basis[key]
            now = _stale_record(b, rec, pid) if key in properties else None
            if now is None:
                continue
            add("property-stale", f"elements/{eid}.json", f'{key} was worked out for profile "{pid}" {_was(rec)}; the profile is now '
                f"{_now(now)}, so the value may need recalculating", _pointer("property_basis", key))


def _membranes(profile: dict, materials: dict) -> dict:
    """material id -> layer name for each membrane layer of a profile (function membrane, or a membrane material)."""
    out = {}
    for layer in profile.get("assembly", []):
        mid = layer.get("material_id")
        if mid and (layer.get("function") == "membrane" or materials.get(mid, {}).get("category") == "membrane"):
            out.setdefault(mid, layer.get("name") or mid)
    return out


def check_membrane_continuity(b, add):
    """A membrane must not stop at a junction (#127). An element in the junction's priority runs through, so its
    membrane does too. An element that ends at the junction (not in priority; every element when priority is empty)
    must hand each membrane on: another element of the junction has a layer in the same material, or the junction's
    detail draws a region in it to close the gap. Otherwise the membrane stops there."""
    for jid, j in b["junctions"].items():
        if j.get("type") != "Junction":
            continue
        els = [(i, eid, b["profiles"].get(b["elements"][eid].get("profile_id")))
               for i, eid in enumerate(j.get("elements", [])) if eid in b["elements"]]
        els = [(i, eid, _membranes(p, b["materials"])) for i, eid, p in els if isinstance(p, dict)]
        if len(els) < 2:
            continue
        through = set(j.get("priority") or [])
        detail = b["details"].get(j.get("detail_id")) or {}
        drawn = {r.get("material_id") for r in detail.get("geometry", {}).get("regions", []) if isinstance(r, dict)}
        for i, eid, mems in els:
            if eid in through:
                continue
            for mid, name in sorted(mems.items()):
                if mid in drawn or any(mid in other for _, oid, other in els if oid != eid):
                    continue
                how = f'detail "{j["detail_id"]}" draws no region in it' if detail else "the junction has no detail to draw it"
                add("membrane-discontinuous", f"junctions/{jid}.json",
                    f'membrane "{name}" ({mid}) of "{eid}" stops at this junction: no other element here has a layer in {mid} and {how}',
                    f"/elements/{i}")


# ── detail regions ──────────────────────────────────────────────────────────

def _region_polygon(region: dict, params: dict):
    pts = []
    for v in region.get("vertices", []):
        xy = []
        for axis in ("x", "y"):
            c = v.get(axis) if isinstance(v, dict) else None
            if isinstance(c, dict):
                spec = params.get(c.get("param"), {})
                default = spec.get("default") if isinstance(spec, dict) else None
                # value = offset + scale * parameter (detail.schema.json, "coordinate")
                c = c.get("offset", 0) + c.get("scale", 1) * default if _num(default) else None
            if not _num(c):
                return None
            xy.append(float(c))
        pts.append(tuple(xy))
    return pts if len(pts) >= 3 else None


def overlap_area(a, b) -> float:
    """The area two simple polygons [(x, y), ...] share: each is split into convex parts and each pair is clipped."""
    pa, pb = _convex_parts(a), _convex_parts(b)
    if not pa or not pb:
        return 0.0
    total = 0.0
    for p in pa:
        for q in pb:
            out = p
            for s, e in zip(q, q[1:] + q[:1]):
                out = _clip_half(out, lambda x, y, s=s, e=e: (e[0] - s[0]) * (y - s[1]) - (e[1] - s[1]) * (x - s[0]))
                if len(out) < 3:
                    break
            if len(out) >= 3:
                total += abs(_area(out))
    return total


def _bbox(poly):
    xs, ys = [p[0] for p in poly], [p[1] for p in poly]
    return min(xs), min(ys), max(xs), max(ys)


def _priority(region: dict):
    p = region.get("priority", 0)
    return p if _num(p) else 0


def check_region_overlaps(b, add):
    """Two regions of one detail should not cover the same area (#279): the drawing shows only the later one, and
    quantities count the shared area twice. A region wholly inside another is exempt: it is drawn on top and owns
    the shared area (the decision in #279, eg a bracket in insulation). A membrane region (a membrane material) is exempt: membranes are drawn on
    top of what they lap (#127). Two regions with different priorities are exempt: the author has said which one owns the shared area
    (detail.schema.json, region priority), so the overlap is deliberate, eg a bracket that crosses the edge of a leaf (#293).
    Parameters take their defaults; a repeated unit is checked once."""
    membrane = {mid for mid, m in b["materials"].items() if m.get("category") == "membrane"}
    for did, d in b["details"].items():
        params = d.get("parameters", {}) if isinstance(d.get("parameters"), dict) else {}
        regions = d.get("geometry", {}).get("regions", [])
        polys = [(ri, _region_polygon(r, params), r) for ri, r in enumerate(regions) if isinstance(r, dict)]
        polys = [(ri, p, r, _bbox(p)) for ri, p, r in polys if p and r.get("material_id") not in membrane]
        for n, (ri, p, r, bp) in enumerate(polys):
            for rj, q, s, bq in polys[n + 1:]:
                if bp[2] <= bq[0] or bq[2] <= bp[0] or bp[3] <= bq[1] or bq[3] <= bp[1]:
                    continue
                if _priority(r) != _priority(s):
                    continue
                area = overlap_area(p, q)
                inside = area >= min(abs(_area(p)), abs(_area(q))) - OVERLAP_AREA
                if area > OVERLAP_AREA and not inside:
                    add("region-overlap", f"details/{did}.json",
                        f'regions {ri} ({r.get("material_id")}) and {rj} ({s.get("material_id")}) overlap by {round(area * 1e6, 1)} mm²',
                        _pointer("geometry", "regions", rj))


RULES = (check_openings, check_opening_heights, check_opening_overlaps, check_slab_openings, check_detail_fit, check_detail_drawn_for,
         check_detail_layers, check_property_basis, check_membrane_continuity, check_region_overlaps)


def check_rules(bundle_dir) -> list:
    """The design-rule problems of a bundle, sorted as validate_bundle sorts its own."""
    bundle = Path(bundle_dir)
    b = {f: _load_folder(bundle, f) for f in ("paths", "profiles", "elements", "slabs", "junctions", "details", "openings")}
    try:
        lib = json.loads((bundle / "materials" / "library.json").read_text())
        b["materials"] = {m["id"]: m for m in lib.get("materials", []) if isinstance(m, dict) and "id" in m}
    except (FileNotFoundError, json.JSONDecodeError, AttributeError):
        b["materials"] = {}
    problems: list[Problem] = []

    def add(code, path, message, pointer=""):
        problems.append(Problem(code, str(path), message, pointer))

    for rule in RULES:
        try:
            rule(b, add)
        except (TypeError, KeyError, ValueError, AttributeError, ZeroDivisionError):
            # malformed data the first tier reports; the rule cannot judge it
            continue
    return sorted(problems, key=lambda p: (p.path, p.code, p.pointer))


def check_bundle(bundle_dir) -> list:
    """Both tiers: validate_bundle's problems, then the design rules."""
    from .validate import validate_bundle
    problems = validate_bundle(bundle_dir) + check_rules(bundle_dir)
    return sorted(problems, key=lambda p: (p.path, p.code, p.pointer))
