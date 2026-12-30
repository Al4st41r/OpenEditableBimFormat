import json
import ifcopenshell
from oebf.ifc_exporter import export_ifc


def test_export_creates_ifc_file(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    assert out.exists()
    assert out.stat().st_size > 0


def test_export_ifc_has_project_with_correct_name(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    projects = model.by_type("IfcProject")
    assert len(projects) == 1
    assert projects[0].Name == "TestProject"


def test_export_ifc_has_spatial_hierarchy(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    assert len(model.by_type("IfcSite")) == 1
    assert len(model.by_type("IfcBuilding")) == 1
    assert len(model.by_type("IfcBuildingStorey")) == 1


def test_export_creates_one_wall_per_element(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    walls = model.by_type("IfcWall")
    assert len(walls) == 1
    assert walls[0].Name == "Test wall"


def test_export_wall_has_body_representation(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    wall = model.by_type("IfcWall")[0]
    assert wall.Representation is not None
    body_reps = [r for r in wall.Representation.Representations
                 if r.RepresentationIdentifier == "Body"]
    assert len(body_reps) == 1
    assert len(body_reps[0].Items) > 0


def test_export_wall_body_is_extruded_area_solid(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    wall = model.by_type("IfcWall")[0]
    body = next(r for r in wall.Representation.Representations
                if r.RepresentationIdentifier == "Body")
    solid = body.Items[0]
    assert solid.is_a("IfcExtrudedAreaSolid")


def test_export_extruded_depth_equals_path_length(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    wall = model.by_type("IfcWall")[0]
    body = next(r for r in wall.Representation.Representations
                if r.RepresentationIdentifier == "Body")
    solid = body.Items[0]
    # Path is 5 m long; depth should be 5.0
    assert abs(solid.Depth - 5.0) < 1e-6


def test_export_wall_has_property_set(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    wall = model.by_type("IfcWall")[0]
    psets = {
        rel.RelatingPropertyDefinition.Name: rel.RelatingPropertyDefinition
        for rel in wall.IsDefinedBy
        if rel.is_a("IfcRelDefinesByProperties")
    }
    assert "OEBF_Properties" in psets
    props = {p.Name: p for p in psets["OEBF_Properties"].HasProperties}
    assert "fire_rating" in props
    assert "load_bearing" in props


def test_export_slab_creates_ifc_slab(minimal_oebf_bundle, tmp_path):
    """A bundle with one slab entry produces one IfcSlab in the output."""
    # Patch in a slab
    model_data = json.loads((minimal_oebf_bundle / "model.json").read_text())
    model_data["slabs"] = ["slab-test"]
    (minimal_oebf_bundle / "model.json").write_text(json.dumps(model_data))

    slab_path = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json", "id": "path-slab-test",
        "type": "Path", "closed": True,
        "segments": [
            {"type": "line", "start": {"x": 0, "y": 0, "z": 0}, "end": {"x": 5, "y": 0, "z": 0}},
            {"type": "line", "start": {"x": 5, "y": 0, "z": 0}, "end": {"x": 5, "y": 4, "z": 0}},
            {"type": "line", "start": {"x": 5, "y": 4, "z": 0}, "end": {"x": 0, "y": 4, "z": 0}},
            {"type": "line", "start": {"x": 0, "y": 4, "z": 0}, "end": {"x": 0, "y": 0, "z": 0}},
        ],
    }
    slab_entity = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json", "id": "slab-test", "type": "Slab",
        "description": "Test slab", "ifc_type": "IfcSlab",
        "boundary_path_id": "path-slab-test", "thickness_m": 0.15,
        "material_id": "mat-concrete-block", "elevation_m": 0.0,
        "parent_group_id": "storey-gf", "properties": {},
    }
    (minimal_oebf_bundle / "slabs").mkdir(exist_ok=True)
    (minimal_oebf_bundle / "slabs" / "slab-test.json").write_text(json.dumps(slab_entity))
    (minimal_oebf_bundle / "paths" / "path-slab-test.json").write_text(json.dumps(slab_path))

    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    slabs = model.by_type("IfcSlab")
    assert len(slabs) == 1
    assert slabs[0].Name == "Test slab"


def test_export_slab_has_body_representation(minimal_oebf_bundle, tmp_path):
    model_data = json.loads((minimal_oebf_bundle / "model.json").read_text())
    model_data["slabs"] = ["slab-test"]
    (minimal_oebf_bundle / "model.json").write_text(json.dumps(model_data))
    slab_path = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json", "id": "path-slab-test",
        "type": "Path", "closed": True,
        "segments": [
            {"type": "line", "start": {"x": 0, "y": 0, "z": 0}, "end": {"x": 5, "y": 0, "z": 0}},
            {"type": "line", "start": {"x": 5, "y": 0, "z": 0}, "end": {"x": 5, "y": 4, "z": 0}},
            {"type": "line", "start": {"x": 5, "y": 4, "z": 0}, "end": {"x": 0, "y": 4, "z": 0}},
            {"type": "line", "start": {"x": 0, "y": 4, "z": 0}, "end": {"x": 0, "y": 0, "z": 0}},
        ],
    }
    slab_entity = {
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json", "id": "slab-test", "type": "Slab",
        "description": "Test slab", "ifc_type": "IfcSlab",
        "boundary_path_id": "path-slab-test", "thickness_m": 0.15,
        "material_id": "mat-concrete-block", "elevation_m": 0.0,
        "parent_group_id": "storey-gf", "properties": {},
    }
    (minimal_oebf_bundle / "slabs").mkdir(exist_ok=True)
    (minimal_oebf_bundle / "slabs" / "slab-test.json").write_text(json.dumps(slab_entity))
    (minimal_oebf_bundle / "paths" / "path-slab-test.json").write_text(json.dumps(slab_path))

    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    slab = model.by_type("IfcSlab")[0]
    assert slab.Representation is not None
    body_reps = [r for r in slab.Representation.Representations
                 if r.RepresentationIdentifier == "Body"]
    assert len(body_reps) == 1
    solid = body_reps[0].Items[0]
    assert solid.is_a("IfcExtrudedAreaSolid")
    assert abs(solid.Depth - 0.15) < 1e-6


def test_export_wall_has_material_layer_set(minimal_oebf_bundle, tmp_path):
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    wall = model.by_type("IfcWall")[0]
    mat_rels = [a for a in wall.HasAssociations if a.is_a("IfcRelAssociatesMaterial")]
    assert len(mat_rels) == 1
    mat_usage = mat_rels[0].RelatingMaterial
    # Accept either IfcMaterialLayerSetUsage wrapping a set, or IfcMaterialLayerSet directly
    if mat_usage.is_a("IfcMaterialLayerSetUsage"):
        layer_set = mat_usage.ForLayerSet
    else:
        layer_set = mat_usage
    assert layer_set.is_a("IfcMaterialLayerSet")
    assert len(layer_set.MaterialLayers) == 1  # one layer in fixture profile
    assert abs(layer_set.MaterialLayers[0].LayerThickness - 0.200) < 1e-6


def test_export_skips_an_element_with_a_vertical_path_instead_of_failing(minimal_oebf_bundle, tmp_path, capsys):
    """Imported slabs become elements on vertical paths, which the wall exporter cannot sweep."""
    import json
    path = minimal_oebf_bundle / "paths" / "path-wall-test.json"
    data = json.loads(path.read_text())
    data["segments"][0]["end"] = {"x": 0.0, "y": 0.0, "z": 2.7}
    path.write_text(json.dumps(data))
    out = tmp_path / "output.ifc"
    export_ifc(minimal_oebf_bundle, out)
    model = ifcopenshell.open(str(out))
    assert len(model.by_type("IfcWall")) == 0
    assert "its path has no length in plan" in capsys.readouterr().out


# ── ifc/mapping.json (design section 2.9) ──────────────────────────────────────

import pathlib
EXAMPLE_BUNDLE_FOR_MAPPING = pathlib.Path(__file__).parent.parent.parent / "example" / "terraced-house.oebf"

def _psets(entity):
    import ifcopenshell.util.element
    return ifcopenshell.util.element.get_psets(entity)


def _export(tmp_path, mapping="keep"):
    import shutil
    import ifcopenshell
    bundle = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE_BUNDLE_FOR_MAPPING, bundle)
    mp = bundle / "ifc" / "mapping.json"
    if mapping is None:
        mp.unlink(missing_ok=True)
    elif mapping != "keep":
        mp.parent.mkdir(exist_ok=True)
        mp.write_text(__import__("json").dumps(mapping))
    out = tmp_path / "out.ifc"
    export_ifc(bundle, out)
    return ifcopenshell.open(str(out))


def test_properties_go_where_the_mapping_says(tmp_path):
    ifc = _export(tmp_path)   # the example bundle's own mapping
    wall = next(w for w in ifc.by_type("IfcWall") if "South external" in (w.Name or ""))
    psets = _psets(wall)
    assert psets["Pset_WallCommon"]["FireRating"] == "REI 60"
    assert psets["Pset_WallCommon"]["LoadBearing"] is True
    assert "fire_rating" not in psets.get("OEBF_Properties", {})


def test_without_a_mapping_everything_stays_in_oebf_properties(tmp_path):
    ifc = _export(tmp_path, mapping=None)
    wall = next(w for w in ifc.by_type("IfcWall") if "South external" in (w.Name or ""))
    psets = _psets(wall)
    assert psets["OEBF_Properties"]["fire_rating"] == "REI 60"
    assert "Pset_WallCommon" not in psets


def test_a_slab_s_mapped_properties_go_in_pset_slabcommon(tmp_path):
    """The mapping sends load_bearing to Pset_WallCommon; on an IfcSlab that is Pset_SlabCommon (#219)."""
    ifc = _export(tmp_path)
    slab = ifc.by_type("IfcSlab")[0]
    psets = _psets(slab)
    assert "Pset_WallCommon" not in psets
    assert psets["Pset_SlabCommon"]["LoadBearing"] is True


def test_a_membrane_s_mapped_properties_go_in_pset_coveringcommon(tmp_path):
    """A membrane slab is an IfcCovering: FireRating goes in Pset_CoveringCommon, which has no LoadBearing,
    so load_bearing stays in OEBF_Properties under its OEBF key (#219)."""
    import json, shutil
    bundle = tmp_path / "m.oebf"
    shutil.copytree(MEMBRANE_TRIAL, bundle)
    slab_path = next(p for p in sorted((bundle / "slabs").glob("*.json")) if json.loads(p.read_text()).get("function") == "membrane")
    slab = json.loads(slab_path.read_text())
    slab["properties"] = {"fire_rating": "E", "load_bearing": False}
    slab_path.write_text(json.dumps(slab))
    (bundle / "ifc").mkdir(exist_ok=True)
    (bundle / "ifc" / "mapping.json").write_text((EXAMPLE_BUNDLE_FOR_MAPPING / "ifc" / "mapping.json").read_text())
    out = tmp_path / "m.ifc"
    export_ifc(bundle, out)
    import ifcopenshell
    covering = next(c for c in ifcopenshell.open(str(out)).by_type("IfcCovering")
                    if _psets(c)["OEBF_Element"]["OebfId"] == slab["id"])
    psets = _psets(covering)
    assert "Pset_WallCommon" not in psets
    assert psets["Pset_CoveringCommon"]["FireRating"] == "E"
    assert "LoadBearing" not in psets["Pset_CoveringCommon"]
    assert psets["OEBF_Properties"]["load_bearing"] is False


def test_a_wallstandardcase_keeps_pset_wallcommon(tmp_path):
    ifc = _export(tmp_path, mapping={
        "classes": {"IfcWall": "IfcWallStandardCase"},
        "property_sets": {"fire_rating": {"pset": "Pset_WallCommon", "name": "FireRating"}},
    })
    wall = next(w for w in ifc.by_type("IfcWallStandardCase") if "South external" in (w.Name or ""))
    assert _psets(wall)["Pset_WallCommon"]["FireRating"] == "REI 60"


def test_a_wallstandardcase_takes_another_class_s_common_set_as_pset_wallcommon(tmp_path):
    """IfcWallStandardCase has no common set of its own: the walk up to IfcWall's must not fail (found in #248)."""
    ifc = _export(tmp_path, mapping={
        "classes": {"IfcWall": "IfcWallStandardCase"},
        "property_sets": {"fire_rating": {"pset": "Pset_SlabCommon", "name": "FireRating"}},
    })
    wall = next(w for w in ifc.by_type("IfcWallStandardCase") if "South external" in (w.Name or ""))
    psets = _psets(wall)
    assert "Pset_SlabCommon" not in psets
    assert psets["Pset_WallCommon"]["FireRating"] == "REI 60"


def test_the_mapping_can_change_the_class_and_a_material_name(tmp_path):
    ifc = _export(tmp_path, mapping={
        "$schema": "https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/ifc-mapping.schema.json", "type": "IfcMapping",
        "classes": {"IfcWall": "IfcWallStandardCase"},
        "materials": {"mat-brick-common": "Facing brick"},
    })
    assert ifc.by_type("IfcWallStandardCase")
    names = {m.Name for m in ifc.by_type("IfcMaterial")}
    assert "Facing brick" in names


def test_the_ifc_file_is_in_metres_so_a_5_4_m_wall_is_5_4_m_long(tmp_path):
    """The geometry is written in metres; the file must say so (the default unit is millimetres)."""
    import ifcopenshell.util.unit
    ifc = _export(tmp_path)
    assert ifcopenshell.util.unit.calculate_unit_scale(ifc) == 1
    wall = next(w for w in ifc.by_type("IfcWall") if "South external" in (w.Name or ""))
    solid = wall.Representation.Representations[0].Items[0]
    assert solid.Depth == 5.4
    assert wall.ObjectPlacement.RelativePlacement.Location.Coordinates[0] == 5.4


def test_a_door_object_fills_its_opening_in_the_wall(tmp_path):
    import ifcopenshell.util.placement as placement
    ifc = _export(tmp_path)
    door = ifc.by_type("IfcDoor")[0]
    opening = ifc.by_type("IfcOpeningElement")[0]
    wall = next(w for w in ifc.by_type("IfcWall") if "South external" in (w.Name or ""))
    slab = next(s for s in ifc.by_type("IfcSlab") if _psets(s)["OEBF_Element"]["OebfId"] == "slab-gf")
    # the example also has a slab opening (#258)
    assert [r.RelatingBuildingElement for r in ifc.by_type("IfcRelVoidsElement")] == [wall, slab]
    assert [(r.RelatingOpeningElement, r.RelatedBuildingElement) for r in ifc.by_type("IfcRelFillsElement")] == [(opening, door)]
    # the wall runs from x = 5.4 to 0; the opening starts 2.25 m along and is 0.9 m wide, so it is centred at x = 2.7
    assert abs(placement.get_local_placement(door.ObjectPlacement)[0][3] - 2.7) < 1e-9
    box = door.Representation.Representations[0].Items[0]
    assert (box.SweptArea.XDim, box.SweptArea.YDim, box.Depth) == (0.9, 0.045, 2.1)
    assert door.PredefinedType == "DOOR"
    assert _psets(door)["OEBF_Element"]["OebfId"] == "object-door-south-gf"


def test_a_wall_on_a_spline_path_is_exported_through_its_points_not_a_crash(tmp_path):
    import shutil, pathlib
    src = pathlib.Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf"
    bundle = tmp_path / "b.oebf"
    shutil.copytree(src, bundle)
    path_file = bundle / "paths" / "path-wall-south-gf.json"
    path = json.loads(path_file.read_text())
    path["segments"] = [{"type": "spline", "points": [{"x": 5.4, "y": 0, "z": 0}, {"x": 2.7, "y": 0.4, "z": 0}, {"x": 0, "y": 0, "z": 0}]}]
    path_file.write_text(json.dumps(path))
    out = tmp_path / "o.ifc"
    export_ifc(bundle, out)
    wall = next(w for w in ifcopenshell.open(str(out)).by_type("IfcWall") if "South external" in (w.Name or ""))
    # a spline is laid as lines through its points (#180; before, the wall ran along its chord)
    body, axis = wall.Representation.Representations
    assert axis.RepresentationIdentifier == "Axis" and len(axis.Items[0].Points) == 3
    assert body.Items[0].ExtrudedDirection.DirectionRatios == (0.0, 0.0, 1.0)


def test_an_object_array_exports_one_fastener_per_instance_with_the_parts_and_materials(tmp_path):
    import ifcopenshell.util.placement as placement
    ifc = _export(tmp_path)
    ties = ifc.by_type("IfcMechanicalFastener")
    assert len(ties) == 24                                  # 6 along x 4 up
    xs = sorted({round(float(placement.get_local_placement(t.ObjectPlacement)[0][3]), 6) for t in ties})
    zs = sorted({round(float(placement.get_local_placement(t.ObjectPlacement)[2][3]), 6) for t in ties})
    assert xs == [0.45, 1.35, 2.25, 3.15, 4.05, 4.95]       # the wall runs west from x = 5.4, ties every 0.9 m from 0.45 m
    assert zs == [0.3, 0.75, 1.2, 1.65]
    items = ties[0].Representation.Representations[0].Items
    assert [type(i.SweptArea).__name__ if False else i.SweptArea.is_a() for i in items] == ["IfcCircleProfileDef", "IfcRectangleProfileDef", "IfcCircleProfileDef"]
    import ifcopenshell.util.element as el
    material = el.get_material(ties[0])
    assert material.is_a("IfcMaterialConstituentSet")
    assert {c.Name for c in material.MaterialConstituents} == {"Bar", "Drip", "Disc"}
    assert all(c.Material.Name == "Stainless steel" for c in material.MaterialConstituents)
    assert el.get_material(ties[5]) == material             # shared, not one set per instance
    assert _psets(ties[7])["OEBF_Element"]["Instance"] == 8


# ── membranes (#127) ────────────────────────────────────────────────────────────

MEMBRANE_TRIAL = pathlib.Path(__file__).parent.parent.parent / "example" / "membrane-trial.oebf"


def test_membrane_trial_exports_membranes_as_ifc_would_have_them(tmp_path):
    import ifcopenshell.util.element as el
    out = tmp_path / "membranes.ifc"
    export_ifc(MEMBRANE_TRIAL, out)
    ifc = ifcopenshell.open(str(out))

    # a DPM laid as its own sheet is a covering of type MEMBRANE, not a slab
    coverings = ifc.by_type("IfcCovering")
    assert [c.PredefinedType for c in coverings] == ["MEMBRANE"]
    assert len(ifc.by_type("IfcSlab")) == 1

    # membrane layers keep their nominal thickness and are labelled; region layers (the DPCs) are not layers
    walls = {w.Name: w for w in ifc.by_type("IfcWall")}
    tf = el.get_material(walls["Timber frame wall with breather membrane and VCL"]).ForLayerSet.MaterialLayers
    membranes = [(l.Name, l.LayerThickness) for l in tf if l.Category == "Membrane"]
    assert membranes == [("Breather membrane", 0.0005), ("Vapour control layer", 0.0002)]
    assert tf[4].Category == "Insulation"
    cavity = el.get_material(walls["Cavity wall with DPCs"]).ForLayerSet.MaterialLayers
    assert len(cavity) == 5
