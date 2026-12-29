"""Georeferencing: IfcMapConversion, IfcProjectedCRS and IfcSite reference point <-> model.json `georeference`."""
import json
import shutil
from pathlib import Path

import ifcopenshell
import pytest

from oebf.georeference import degrees_to_angle, angle_to_degrees, local_to_map, read_georeference
from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

REPO = Path(__file__).resolve().parents[2]
CASES = json.loads((REPO / "fixtures" / "ifc" / "georeference.json").read_text())["cases"]
TH = REPO / "example" / "terraced-house.oebf"


def _close(actual, expected, path="georeference"):
    if isinstance(expected, dict):
        assert isinstance(actual, dict) and set(actual) == set(expected), f"{path}: {actual} != {expected}"
        for k in expected:
            _close(actual[k], expected[k], f"{path}.{k}")
    elif isinstance(expected, (int, float)):
        assert actual == pytest.approx(expected, abs=1e-6), path
    else:
        assert actual == expected, path


def _case_id(case):
    return Path(case["file"]).name


@pytest.mark.parametrize("case", CASES, ids=_case_id)
def test_read_georeference_matches_fixture(case):
    got = read_georeference(ifcopenshell.open(str(REPO / case["file"])))
    if case["georeference"] is None:
        assert got is None
    else:
        _close(got, case["georeference"])


def test_importer_writes_georeference_and_the_bundle_validates(tmp_path):
    case = next(c for c in CASES if c["file"].endswith("georef-ifc2x3.ifc"))
    out = tmp_path / "out.oebf"
    report = import_ifc(REPO / case["file"], out)
    _close(json.loads((out / "model.json").read_text())["georeference"], case["georeference"])
    assert report.to_dict()["georeference"] is True
    assert [p for p in validate_bundle(out) if getattr(p, "severity", "error") == "error"] == []


def test_importer_writes_no_block_without_georeferencing(tmp_path):
    case = next(c for c in CASES if c["georeference"] is None)
    out = tmp_path / "out.oebf"
    import_ifc(REPO / case["file"], out)
    assert "georeference" not in json.loads((out / "model.json").read_text())


GEOREF = {
    "projected_crs": {"name": "EPSG:27700", "description": "OSGB36 / British National Grid", "geodetic_datum": "OSGB36",
                      "vertical_datum": "ODN", "map_projection": "Transverse Mercator", "map_unit": "METRE"},
    "map_conversion": {"eastings": 530000.25, "northings": 180000.75, "orthogonal_height": 11.5,
                       "x_axis_abscissa": 0.8660254037844387, "x_axis_ordinate": 0.5, "scale": 1},
    "site": {"latitude_deg": 51.50735, "longitude_deg": -0.127638889, "elevation_m": 11.5},
}


def _georeferenced_bundle(tmp_path, georef):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(TH, bundle)
    model = json.loads((bundle / "model.json").read_text())
    model["georeference"] = georef
    (bundle / "model.json").write_text(json.dumps(model, indent=2))
    return bundle


def _round_trip(tmp_path, georef):
    bundle = _georeferenced_bundle(tmp_path, georef)
    ifc_path = tmp_path / "b.ifc"
    export_ifc(bundle, ifc_path)
    out = tmp_path / "back.oebf"
    import_ifc(ifc_path, out)
    return ifcopenshell.open(str(ifc_path)), json.loads((out / "model.json").read_text()).get("georeference")


def test_round_trip_with_site_and_rotation(tmp_path):
    ifc, back = _round_trip(tmp_path, GEOREF)
    _close(back, GEOREF)
    conv = ifc.by_type("IfcMapConversion")[0]
    assert conv.SourceCRS.is_a("IfcGeometricRepresentationContext") and not conv.SourceCRS.is_a("IfcGeometricRepresentationSubContext")
    assert conv.TargetCRS.MapUnit.Name == "METRE"


def test_round_trip_in_millimetres(tmp_path):
    georef = {"projected_crs": {"name": "EPSG:27700", "map_unit": "MILLIMETRE"},
              "map_conversion": {"eastings": 530000250.0, "northings": 180000750.0, "orthogonal_height": 11500.0,
                                 "x_axis_abscissa": 1, "x_axis_ordinate": 0, "scale": 1000.0}}
    ifc, back = _round_trip(tmp_path, georef)
    assert ifc.by_type("IfcProjectedCRS")[0].MapUnit.Prefix == "MILLI"
    _close(back, georef)


def test_unknown_map_unit_is_omitted_with_a_warning(tmp_path):
    georef = {"projected_crs": {"name": "X", "map_unit": "US survey foot"},
              "map_conversion": {"eastings": 1, "northings": 2, "orthogonal_height": 3}}
    bundle = _georeferenced_bundle(tmp_path, georef)
    with pytest.warns(UserWarning, match="not an SI length unit"):
        export_ifc(bundle, tmp_path / "b.ifc")
    assert ifcopenshell.open(str(tmp_path / "b.ifc")).by_type("IfcProjectedCRS")[0].MapUnit is None


def test_exporter_omits_everything_without_georeference(tmp_path):
    ifc_path = tmp_path / "b.ifc"
    export_ifc(TH, ifc_path)
    ifc = ifcopenshell.open(str(ifc_path))
    assert not ifc.by_type("IfcMapConversion") and not ifc.by_type("IfcProjectedCRS")
    assert ifc.by_type("IfcSite")[0].RefLatitude is None
    assert read_georeference(ifc) is None


@pytest.mark.parametrize("degrees", [51.50735, -0.127638889, 0.0, -179.999999999, 90.0, -0.0000001])
def test_compound_angle_conversion_both_ways(degrees):
    assert angle_to_degrees(degrees_to_angle(degrees)) == pytest.approx(degrees, abs=1e-9)


def test_compound_angle_signs():
    assert degrees_to_angle(-0.127638889) == [0, -7, -39, -500000]
    assert degrees_to_angle(51.50735) == [51, 30, 26, 460000]
    assert angle_to_degrees([0, -7, -39, -500000]) == pytest.approx(-0.127638889, abs=1e-9)
    assert angle_to_degrees([-12, 30, 0]) == pytest.approx(-12.5)


@pytest.mark.parametrize("name,expected", [
    ("ifc4-Building-Architecture.ifc", (729013.34883 + 5.0, 9063992.684697 + 5.0 * 3 ** 0.5, 1.3)),
])
def test_sixty_degree_building_places_local_point(name, expected):
    georef = read_georeference(ifcopenshell.open(str(REPO / "ifc-tools/tests/fixtures/buildingsmart" / name)))
    assert local_to_map(georef, 10, 0, 0) == pytest.approx(expected, abs=1e-5)


def test_infra_style_defaults_place_local_point_at_the_origin_plus_x():
    case = next(c for c in CASES if c["file"].endswith("georef-ifc4-defaults.ifc"))
    georef = read_georeference(ifcopenshell.open(str(REPO / case["file"])))
    assert local_to_map(georef, 10, 0, 0) == pytest.approx((729021.226, 9063960.608, 0.5), abs=1e-6)


CONVERSION = {"eastings": 1, "northings": 2, "orthogonal_height": 3}


@pytest.mark.parametrize("extra,match", [
    ({}, "no projected_crs name"),
    ({"projected_crs": {"map_unit": "METRE"}}, "no projected_crs name"),
    ({"projected_crs": {"name": ""}}, "no projected_crs name"),
    ({"projected_crs": {"name": "EPSG:27700"},
      "map_conversion": {**CONVERSION, "x_axis_abscissa": 0, "x_axis_ordinate": 0}}, "zero-length x axis"),
], ids=["no-crs", "nameless-crs", "empty-name", "zero-axis"])
def test_exporter_leaves_out_an_unusable_conversion_but_writes_the_site(tmp_path, extra, match):
    georef = {"map_conversion": CONVERSION, "site": {"latitude_deg": -10.5}, **extra}
    bundle = _georeferenced_bundle(tmp_path, georef)
    with pytest.warns(UserWarning, match=match):
        export_ifc(bundle, tmp_path / "b.ifc")
    ifc = ifcopenshell.open(str(tmp_path / "b.ifc"))
    assert not ifc.by_type("IfcMapConversion") and not ifc.by_type("IfcProjectedCRS")
    assert ifc.by_type("IfcSite")[0].RefLatitude == (-10, -30, 0, 0)
