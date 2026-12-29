"""A wall top attached to the underside of a slab or roof element above it (#305).

An element's optional `top_attach` names a Slab or an Element. The underside of that entity becomes one or more planes
of the wall's `top` (wall_top.py), added to any planes the element gives itself, so the lowest still wins.

Supported undersides:
  Slab     level at elevation_m - thickness_m (elevation_m defaults to 0): one plane that applies along the whole wall,
           also past the edge of the slab in plan. With `edge_slopes_deg` (#338) one plane per sloping edge
           (roof_slopes.py): unbounded on a convex outline, bounded by its face on a re-entrant one.
  Element  the profile's lowest point swept along its path. A path that is level, or one straight sloping line, gives
           one unbounded plane, level at right angles to the path in plan. A path of several legs that changes height
           (#338) gives one plane per leg, bounded by the mitre lines where the legs meet.
Anything else (a path with a vertical part or that turns back on itself, slopes that give no roof, an entity that
cannot be read, the element itself) gives no plane, with a warning, and the wall keeps its own top.

This is the Python twin of viewer/src/geometry/topAttach.js.
"""

import json
import math
from pathlib import Path

from .roof_slopes import has_edge_slopes, roof_underside

EPS = 1e-6


def _r9(v):
    return round(v * 1e9) / 1e9 + 0.0


def _plane(point, normal):
    """A plane in the element schema's point-and-normal form."""
    return {
        "type": "plane",
        "point": {"x": _r9(point[0]), "y": _r9(point[1]), "z": _r9(point[2])},
        "normal": {"x": _r9(normal[0]), "y": _r9(normal[1]), "z": _r9(normal[2])},
    }


def slab_underside(slab):
    """The underside of a slab: level at elevation_m - thickness_m, or None without a numeric thickness_m."""
    t = (slab or {}).get("thickness_m")
    if isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t):
        return None
    return _plane((0, 0, (slab.get("elevation_m") or 0) - t), (0, 0, 1))


def profile_bottom(profile):
    """The lowest profile y: 0 for band layers (also a library profile with `layers`), lower for a region vertex."""
    ys = []
    assembly = profile.get("assembly")
    if assembly is None and isinstance(profile.get("layers"), list):
        return 0.0
    for layer in assembly or []:
        if layer.get("type") == "region":
            ys.extend(v["y"] for v in layer.get("vertices") or [] if isinstance(v.get("y"), (int, float)))
        elif "thickness" in layer:
            ys.append(0.0)
    return float(min(ys)) if ys else 0.0


def element_underside(points, bottom):
    """The underside of an element swept along `points` (its path, tessellated, as (x, y, z)) with its profile's
    lowest y at `bottom`, or None when the path is neither level nor one straight sloping line."""
    if not points:
        return None
    ax, ay, az = points[0]
    if all(abs(p[2] - az) < EPS for p in points):
        return _plane((ax, ay, az + bottom), (0, 0, 1))
    bx, by, bz, length = ax, ay, az, 0.0
    for x, y, z in points:
        d = math.hypot(x - ax, y - ay)
        if d > length:
            length, bx, by, bz = d, x, y, z
    if not length > EPS:
        return None   # vertical: no underside to attach to
    ux, uy = (bx - ax) / length, (by - ay) / length
    slope = (bz - az) / length
    for x, y, z in points:
        s = (x - ax) * ux + (y - ay) * uy
        off = -(x - ax) * uy + (y - ay) * ux
        if abs(off) > EPS or abs(az + slope * s - z) > EPS:
            return None
    n = (-slope * ux, -slope * uy, 1.0)
    norm = math.sqrt(sum(v * v for v in n))
    return _plane((ax, ay, az + bottom), tuple(v / norm for v in n))


LEG_REACH_M = 100.0   # how far the plane of one leg runs either side of its path and past the path's ends, where it can


def leg_undersides(points, bottom):
    """The underside of an element whose path has several legs and changes height (#338): one plane per leg, each
    bounded in plan by the mitre lines where it meets the next (square to the path where only the slope changes). The
    strips reach as far to the sides as the shortest leg on the inside of a bend allows. None when a part of the path is
    vertical or it turns straight back."""
    legs = []   # [start, end, ux, uy, gradient]
    for a, b in zip(points, points[1:]):
        length, rise = math.hypot(b[0] - a[0], b[1] - a[1]), b[2] - a[2]
        if not length > EPS:
            if abs(rise) > EPS:
                return None
            continue
        ux, uy, g = (b[0] - a[0]) / length, (b[1] - a[1]) / length, rise / length
        if legs and math.hypot(legs[-1][2] - ux, legs[-1][3] - uy) < EPS and abs(legs[-1][4] - g) < EPS:
            legs[-1][1] = b
        else:
            legs.append([a, b, ux, uy, g])
    if not legs:
        return None
    # the direction across the path at each leg's start and end: along the mitre, long enough to stay at one offset
    across = []
    for (_, _, eux, euy, _), (_, _, fux, fuy, _) in zip([legs[0], *legs], [*legs, legs[-1]]):
        c = 1 + eux * fux + euy * fuy
        if c < 1e-3:
            return None
        across.append((-(euy + fuy) / c, (eux + fux) / c))
    reach = LEG_REACH_M
    while reach > 0.01:
        quads = []
        for k, (a, b, ux, uy, _) in enumerate(legs):
            back, on = reach if k == 0 else 0.0, reach if k == len(legs) - 1 else 0.0
            at = lambda p, run, m, side: (p[0] + ux * run + m[0] * side * reach, p[1] + uy * run + m[1] * side * reach)
            quads.append((at(a, -back, across[k], -1), at(b, on, across[k + 1], -1),
                          at(b, on, across[k + 1], 1), at(a, -back, across[k], 1)))
        runs = lambda p, q, leg: (q[0] - p[0]) * leg[2] + (q[1] - p[1]) * leg[3] > EPS
        if all(runs(p, q, leg) and runs(s, r, leg) for (p, q, r, s), leg in zip(quads, legs)):
            out = []
            for (a, _, ux, uy, g), quad in zip(legs, quads):
                norm = math.hypot(g, 1)
                out.append({**_plane((a[0], a[1], a[2] + bottom), (-g * ux / norm, -g * uy / norm, 1 / norm)),
                            "boundary": [{"x": _r9(x), "y": _r9(y)} for x, y in quad]})
            return out
        reach /= 2
    return None


def _reader(source):
    if callable(source):
        return source
    base = Path(source)

    def read(rel):
        return json.loads((base / rel).read_text())
    return read


def _warn(message):
    print(f"  Warning: {message}")


def attached_underside(elem, source, warn=_warn):
    """The underside of the entity the element's top is attached to: a plane, a list of planes, or None (with a warning).
    `source` is the bundle directory, or a function read(rel) returning a bundle file as JSON and raising when it
    is missing. The id is looked up as a slab first, then as an element."""
    ident = elem.get("top_attach")
    if not isinstance(ident, str) or not ident:
        return None
    read = _reader(source)

    def fail(why):
        warn(f'Element {elem.get("id")}: top_attach "{ident}" {why}; its top is not attached')
        return None

    def try_read(rel):
        try:
            return read(rel)
        except (OSError, ValueError, KeyError):
            return None

    if ident == elem.get("id"):
        return fail("names the element itself")
    slab = try_read(f"slabs/{ident}.json")
    if slab:
        level = slab_underside(slab)
        if not level:
            return fail("is a slab with no thickness_m")
        if not has_edge_slopes(slab):
            return level
        try:
            roof = roof_underside(slab, try_read(f"paths/{slab.get('boundary_path_id')}.json"))
        except (AttributeError, KeyError, TypeError, ValueError) as exc:
            return fail(f"could not be read ({exc})")
        return roof.get("planes") or fail(f"has edge slopes that give no roof: {roof['error']}")
    target = try_read(f"elements/{ident}.json")
    if not target:
        return fail("is neither a slab nor an element of the bundle")
    path = try_read(f"paths/{target.get('path_id')}.json")
    profile = try_read(f"profiles/{target.get('profile_id')}.json")
    if not path or not profile:
        return fail("has no readable path or profile")
    try:
        from .query import path_points   # late: query reads this module; curves are sampled as the viewer draws them
        # arcs in the viewer's 32 chords, so a rising one gives the same planes (#371)
        points, bottom = path_points(path, arc_steps=32), profile_bottom(profile)
        under = element_underside(points, bottom) or leg_undersides(points, bottom)
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        return fail(f"could not be read ({exc})")
    return under or fail("has a path with a vertical part or that turns back on itself")


def with_top_plane(top, extra):
    """`top` with one more plane, or a list of them: a single plane or a list becomes a list."""
    if not extra:
        return top
    if not top:
        return extra
    return [*(top if isinstance(top, list) else [top]), *(extra if isinstance(extra, list) else [extra])]


def resolve(elem, source, warn=_warn):
    """The element with its attached underside added to its `top`; the element itself when it has no top_attach or
    the attachment gives no plane. The input is not changed."""
    if not isinstance(elem.get("top_attach"), str) or not elem["top_attach"]:
        return elem
    under = attached_underside(elem, source, warn)
    return {**elem, "top": with_top_plane(elem.get("top"), under)} if under else elem
