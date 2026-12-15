"""A wall top attached to the underside of a slab or roof element above it (#305).

An element's optional `top_attach` names a Slab or an Element. The underside of that entity becomes one more plane of
the wall's `top` (wall_top.py), added to any planes the element gives itself, so the lowest still wins. The plane is
unbounded: it applies along the whole wall, also past the edge of the slab or roof in plan.

Supported undersides (flat and single-slope):
  Slab     level at elevation_m - thickness_m (elevation_m defaults to 0).
  Element  the profile's lowest point swept along a path that is either level or one straight sloping line in plan
           with its height changing evenly along it.
Anything else (a path that bends in plan and changes height, a vertical path, an entity that cannot be read, the
element itself) gives no plane, with a warning, and the wall keeps its own top.

This is the Python twin of viewer/src/geometry/topAttach.js.
"""

import json
import math
from pathlib import Path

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
    """The underside plane of the entity the element's top is attached to, or None (with a warning).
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
        return slab_underside(slab) or fail("is a slab with no thickness_m")
    target = try_read(f"elements/{ident}.json")
    if not target:
        return fail("is neither a slab nor an element of the bundle")
    path = try_read(f"paths/{target.get('path_id')}.json")
    profile = try_read(f"profiles/{target.get('profile_id')}.json")
    if not path or not profile:
        return fail("has no readable path or profile")
    try:
        from .ifc_exporter import _path_points   # late: the exporter imports this module
        under = element_underside(_path_points(path), profile_bottom(profile))
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        return fail(f"could not be read ({exc})")
    return under or fail("has a path that is neither level nor one straight sloping line")


def with_top_plane(top, extra):
    """`top` with one more plane: a single plane or a list becomes a list."""
    if not extra:
        return top
    if not top:
        return extra
    return [*(top if isinstance(top, list) else [top]), extra]


def resolve(elem, source, warn=_warn):
    """The element with its attached underside added to its `top`; the element itself when it has no top_attach or
    the attachment gives no plane. The input is not changed."""
    if not isinstance(elem.get("top_attach"), str) or not elem["top_attach"]:
        return elem
    under = attached_underside(elem, source, warn)
    return {**elem, "top": with_top_plane(elem.get("top"), under)} if under else elem
