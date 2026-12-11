"""layer_profile reads an IFC2X3 layer set, whose IfcMaterialLayer has no Name (found in the BimDown review, #260)."""

import ifcopenshell

from oebf.ifc_reconstruct import layer_profile


def test_layer_profile_reads_ifc2x3_layers():
    f = ifcopenshell.file(schema="IFC2X3")
    mm = f.create_entity("IfcSIUnit", UnitType="LENGTHUNIT", Prefix="MILLI", Name="METRE")
    f.create_entity("IfcProject", GlobalId=ifcopenshell.guid.new(), Name="P",
                    UnitsInContext=f.create_entity("IfcUnitAssignment", Units=[mm]))
    wall = f.create_entity("IfcWallStandardCase", GlobalId=ifcopenshell.guid.new(), Name="W")
    layers = [f.create_entity("IfcMaterialLayer", Material=f.create_entity("IfcMaterial", Name=name),
                              LayerThickness=t) for name, t in (("Brick", 102.5), ("PIR", 75.0))]
    layer_set = f.create_entity("IfcMaterialLayerSet", MaterialLayers=layers, LayerSetName="Cavity")
    f.create_entity("IfcRelAssociatesMaterial", GlobalId=ifcopenshell.guid.new(),
                    RelatedObjects=[wall], RelatingMaterial=layer_set)

    profile = layer_profile(wall)

    assert profile is not None
    assert {(l["name"], l["material_name"]) for l in profile["layers"]} == {("Brick", "Brick"), ("PIR", "PIR")}
    assert sorted(l["thickness"] for l in profile["layers"]) == [0.075, 0.1025]
