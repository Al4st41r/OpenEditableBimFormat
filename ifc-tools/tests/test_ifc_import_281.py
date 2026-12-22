"""OEBF_Properties and membrane coverings come back on IFC import (#281)."""

import json

import ifcopenshell
import ifcopenshell.api.pset
import ifcopenshell.util.element
import pytest

from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc


def _without_bundle(path):
    """Drop OEBF_Bundle so the import reads the IFC itself, as it does for a file from the browser exporter."""
    model = ifcopenshell.open(str(path))
    project = model.by_type("IfcProject")[0]
    for pset in [p for p in ifcopenshell.util.element.get_psets(project, psets_only=True) if p == "OEBF_Bundle"]:
        ifcopenshell.api.pset.remove_pset(model, product=project, pset=next(
            r.RelatingPropertyDefinition for r in project.IsDefinedBy
            if r.is_a("IfcRelDefinesByProperties") and r.RelatingPropertyDefinition.Name == pset))
    model.write(str(path))


def test_oebf_properties_round_trip_beside_mapped_properties(minimal_oebf_bundle, tmp_path):
    elem_file = next((minimal_oebf_bundle / "elements").glob("*.json"))
    elem = json.loads(elem_file.read_text())
    elem["properties"] = {"fire_rating": "REI60", "nmb_wall_type": "W1"}
    elem_file.write_text(json.dumps(elem))
    (minimal_oebf_bundle / "ifc").mkdir(exist_ok=True)
    (minimal_oebf_bundle / "ifc" / "mapping.json").write_text(json.dumps(
        {"property_sets": {"fire_rating": {"pset": "Pset_WallCommon", "name": "FireRating"}}}))
    out = tmp_path / "o.ifc"
    export_ifc(minimal_oebf_bundle, out)
    _without_bundle(out)
    back = tmp_path / "back.oebf"
    import_ifc(out, back)
    imported = json.loads((back / "elements" / f"{elem['id']}.json").read_text())
    assert imported["properties"]["fire_rating"] == "REI60"
    assert imported["properties"]["nmb_wall_type"] == "W1"
    mapping = json.loads((back / "ifc" / "mapping.json").read_text())["property_sets"]
    assert mapping["fire_rating"] == {"pset": "Pset_WallCommon", "name": "FireRating"}
    assert "nmb_wall_type" not in mapping


def test_an_oebf_properties_key_wins_the_bare_key_over_a_common_set(tmp_path):
    from oebf.ifc_reconstruct import properties
    import ifcopenshell.api.root, ifcopenshell.api.pset
    ifc = ifcopenshell.file(schema="IFC4")
    wall = ifcopenshell.api.root.create_entity(ifc, ifc_class="IfcWall")
    common = ifcopenshell.api.pset.add_pset(ifc, product=wall, name="Pset_WallCommon")
    ifcopenshell.api.pset.edit_pset(ifc, pset=common, properties={"FireRating": "common"})
    own = ifcopenshell.api.pset.add_pset(ifc, product=wall, name="OEBF_Properties")
    ifcopenshell.api.pset.edit_pset(ifc, pset=own, properties={"fire_rating": "own"})
    values, mapping = properties(wall)
    assert values["fire_rating"] == "own" and "fire_rating" not in mapping
    assert values["pset_wall_common_fire_rating"] == "common"


def test_a_membrane_slab_round_trips_as_an_ifc_covering(tmp_path):
    b = tmp_path / "m.oebf"
    for sub in ("paths", "slabs", "materials"):
        (b / sub).mkdir(parents=True)
    (b / "manifest.json").write_text(json.dumps({"format": "oebf", "format_version": "0.1.0", "project_name": "M",
                                                 "units": "metres", "coordinate_system": "right_hand_z_up",
                                                 "files": {"model": "model.json"}}))
    (b / "model.json").write_text(json.dumps({"hierarchy": {"type": "Project", "id": "root", "children": []},
                                              "elements": [], "slabs": ["slab-dpm"]}))
    pts = [(0, 0), (2, 0), (2, 1), (0, 1)]
    (b / "paths" / "path-dpm.json").write_text(json.dumps({
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json", "id": "path-dpm", "type": "Path", "closed": True,
        "segments": [{"type": "line", "start": {"x": a[0], "y": a[1], "z": 0}, "end": {"x": c[0], "y": c[1], "z": 0}}
                     for a, c in zip(pts, pts[1:] + pts[:1])]}))
    (b / "slabs" / "slab-dpm.json").write_text(json.dumps({
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json", "id": "slab-dpm", "type": "Slab", "description": "DPM",
        "ifc_type": "IfcSlab", "function": "membrane", "boundary_path_id": "path-dpm", "thickness_m": 0.002,
        "elevation_m": 0.1, "material_id": "mat-dpm", "properties": {"nmb_note": "lap 150"}}))
    (b / "materials" / "library.json").write_text(json.dumps({"materials": [
        {"id": "mat-dpm", "type": "Material", "name": "DPM", "category": "membrane", "colour_hex": "#6ec8c8",
         "properties": {}, "interactions": {}}]}))
    out = tmp_path / "m.ifc"
    export_ifc(b, out)
    model = ifcopenshell.open(str(out))
    _without_bundle(out)
    assert [c.PredefinedType for c in model.by_type("IfcCovering")] == ["MEMBRANE"]
    back = tmp_path / "back.oebf"
    import_ifc(out, back)
    slab = json.loads((back / "slabs" / "slab-dpm.json").read_text())
    assert slab["function"] == "membrane" and slab["thickness_m"] == pytest.approx(0.002)
    assert slab["properties"]["nmb_note"] == "lap 150"
    assert "slab-dpm" in json.loads((back / "model.json").read_text())["slabs"]
