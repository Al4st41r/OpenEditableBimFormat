"""A top on a path with no horizontal run (a post) is a level plane at the start height (#288)."""

import pytest

from oebf import wall_top

POST = [(0, 0, 0), (0, 0, 3)]
SQUARE = [{"x": 0, "y": 0}, {"x": 1, "y": 0}, {"x": 1, "y": 1}, {"x": 0, "y": 1}]


def _planes(h1, **extra):
    top = {"type": "plane", "height_at_start_m": 2.4, "height_at_end_m": h1, **extra}
    return wall_top.planes(top, POST[0], POST[-1])


@pytest.mark.parametrize("h1", [-0.6, 5])
def test_a_post_gets_a_level_plane_at_the_start_height(h1):
    (p,) = _planes(h1)
    assert p[0][2] == pytest.approx(2.4)
    assert p[1] == (0.0, 0.0, 1.0)
    assert wall_top.top_z([p], 0.5, 0.5) == pytest.approx(2.4)


def test_a_boundary_is_kept():
    (p,) = _planes(5, boundary=SQUARE)
    assert wall_top.boundary_of(p) == [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
