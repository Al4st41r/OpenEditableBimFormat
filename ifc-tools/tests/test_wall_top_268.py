"""Wall-top profile-height caps (#268): non-convex boundaries are cut out of the cap strips, and a near-hairpin corner
keeps its outer wedge covered."""

import math

from oebf import wall_top
from oebf.wall_top import inside_polygon

REACH = 0.2


def _caps(top, pts, height=3.0, reach=REACH):
    return wall_top.profile_height_caps(wall_top.planes(top, pts[0], pts[-1]), pts, height, reach)


def _bounded(boundary, height=5.0):
    return {"type": "plane", "height_at_start_m": height, "height_at_end_m": height,
            "boundary": [{"x": x, "y": y} for x, y in boundary]}


def _strictly_inside(poly, x, y, eps=1e-6):
    """Inside a convex or non-convex polygon and not within eps of an edge."""
    if not inside_polygon(poly, x, y):
        return False
    return all(inside_polygon(poly, x + dx, y + dy) for dx in (-eps, eps) for dy in (-eps, eps))


def _count(caps, x, y):
    return sum(1 for _, _, poly in caps if _strictly_inside(poly, x, y, 1e-7))


L_SHAPE = [(3, -1), (7, -1), (7, 1), (5, 1), (5, 3), (3, 3)]   # an L whose notch lies over the wall's strip at y > 0
U_SHAPE = [(2, -1), (3.5, -1), (3.5, 0.1), (6.5, 0.1), (6.5, -1), (8, -1), (8, 2), (2, 2)]   # the wall runs through both arms


def _grid(x0, x1, y0, y1, step):
    nx, ny = round((x1 - x0) / step), round((y1 - y0) / step)
    return [(x0 + i * step + 0.0137, y0 + j * step + 0.0071) for i in range(nx + 1) for j in range(ny + 1)]


def test_non_convex_boundaries_are_cut_out_of_the_strips():
    pts = [(0, 0, 0), (10, 0, 0)]
    for shape in (L_SHAPE, U_SHAPE):
        caps = _caps(_bounded(shape), pts)
        assert caps
        poly = shape
        for x, y in _grid(0.3, 9.7, -REACH + 0.02, REACH - 0.04, 0.05):
            n = _count(caps, x, y)
            if _strictly_inside(poly, x, y):
                assert n == 0, (x, y)
            elif not inside_polygon(poly, x, y) and all(not inside_polygon(poly, x + dx, y + dy)
                                                        for dx in (-1e-5, 1e-5) for dy in (-1e-5, 1e-5)):
                assert n == 1, (x, y)


def test_convex_boundary_caps_are_unchanged():
    box = [(-1, -1), (4, -1), (4, 1), (-1, 1)]
    (cap,) = _caps(_bounded(box), [(0, 0, 0), (10, 0, 0)], 2.5)
    point, normal, poly = cap
    assert point == (0, 0, 2.5) and normal == (0.0, 0.0, 1.0)
    xs = [x for x, _ in poly]
    assert min(xs) == 4.0 and abs(max(xs) - (10 + REACH)) < 1e-9
    assert min(y for _, y in poly) == -REACH and max(y for _, y in poly) == REACH
    assert abs(wall_top._area(poly) - (6 + REACH) * 2 * REACH) < 1e-9


def test_hairpin_corner_is_covered_once_with_no_overlap():
    pts = [(0, 0, 0), (10, 0, 0), (0, 1, 0)]
    box = [(1, -2), (2, -2), (2, 3), (1, 3)]
    caps = _caps(_bounded(box), pts)
    assert caps

    def near_leg(x, y, a, b):
        dx, dy = b[0] - a[0], b[1] - a[1]
        t = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)
        t = max(0.0, min(1.0, t))
        return math.hypot(x - a[0] - dx * t, y - a[1] - dy * t) < REACH - 0.01

    legs = [(pts[0], pts[1]), (pts[1], pts[2])]
    outside = lambda x, y: not any(inside_polygon(box, x + dx, y + dy) for dx in (-1e-5, 0, 1e-5) for dy in (-1e-5, 0, 1e-5))
    sampled = 0
    for x, y in _grid(8.5, 10.6, -0.5, 1.5, 0.02):
        if any(near_leg(x, y, *leg) for leg in legs) and outside(x, y):
            sampled += 1
            assert _count(caps, x, y) == 1, (x, y)
    assert sampled > 100
    # the outer wedge past the square end of the first leg is among the sampled points
    assert any(x > 10.0 and _count(caps, x, y) == 1 for x, y in _grid(10.0, 10.2, -0.15, 0.15, 0.03))
    # no two caps overlap
    for x, y in _grid(-0.5, 10.6, -0.5, 1.5, 0.03):
        assert _count(caps, x, y) <= 1


def test_exact_u_turn_does_not_raise():
    caps = _caps(_bounded([(1, -2), (2, -2), (2, 3), (1, 3)]), [(0, 0, 0), (10, 0, 0), (0, 0, 0)])
    assert caps


def test_convex_parts_of_an_l_shape():
    l_shape = [(0, 0), (4, 0), (4, 1), (1, 1), (1, 3), (0, 3)]
    parts = wall_top._convex_parts(l_shape)
    assert len(parts) >= 2
    for part in parts:
        assert wall_top._area(part) > 0
        assert wall_top._convex_ccw(part) == part
    assert abs(sum(wall_top._area(p) for p in parts) - 6.0) < 1e-9
    # clockwise input gives the same tiling
    assert abs(sum(wall_top._area(p) for p in wall_top._convex_parts(l_shape[::-1])) - 6.0) < 1e-9
    assert wall_top._convex_parts([(0, 0), (2, 0), (2, 2), (0, 2)]) == [[(0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0)]]
