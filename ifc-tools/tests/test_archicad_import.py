"""Reading Archicad-style IFC (#132): application, layers, classification, proxies, and the round trip."""

import json
import shutil
from pathlib import Path

import ifcopenshell
import ifcopenshell.api.pset
import ifcopenshell.guid

from oebf import archicad_import as ai
from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

from test_ifc_import_gaps import _box_wall, _extrusion, _only, _product, _rect
from test_ifc_import_shapes import _file, _import

EXAMPLE = Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf"


def _application(ifc, name="Archicad", developer="Graphisoft", version="27"):
    org = ifc.create_entity("IfcOrganization", Name=developer)
    return ifc.create_entity("IfcApplication", ApplicationDeveloper=org, Version=version, ApplicationFullName=name,
                             ApplicationIdentifier="ARCHICAD" if name == "Archicad" else name)


def _archicad_file():
    ifc, context, axis_ctx, storey = _file()
    _application(ifc)
    return ifc, context, axis_ctx, storey


def _layer(ifc, product, name):
    reps = [r for r in product.Representation.Representations if r.RepresentationIdentifier == "Body"]
    ifc.create_entity("IfcPresentationLayerAssignment", Name=name, AssignedItems=reps)


def _classify(ifc, product, item, system="ARCHICAD Classification"):
    source = ifc.create_entity("IfcClassification", Source="Graphisoft", Edition="v 2.0", Name=system)
    ref = ifc.create_entity("IfcClassificationReference", Identification=item, Name=item, ReferencedSource=source)
    ifc.create_entity("IfcRelAssociatesClassification", GlobalId=ifcopenshell.guid.new(), RelatedObjects=[product],
                      RelatingClassification=ref)


def _proxy(ifc, storey, context, name="Morph"):
    return _product(ifc, storey, context, "IfcBuildingElementProxy",
                    [_extrusion(ifc, _rect(ifc, 4.0, 0.3, (2.0, 0)), 2.7)], name)


def _docs(out, folder):
    return [json.loads(f.read_text()) for f in sorted((out / folder).glob("*.json"))]


# ── detection ──

def test_archicad_is_detected_from_the_application():
    ifc, *_ = _archicad_file()
    assert ai.is_archicad(ifc)
    assert ai.authoring_application(ifc) == "Archicad 27"


def test_graphisoft_developer_alone_is_enough():
    ifc, *_ = _file()
    _application(ifc, name="Some Exporter", developer="Graphisoft")
    assert ai.is_archicad(ifc)


def test_archicad_properties_set_is_a_fallback():
    ifc, context, _, storey = _file()
    _application(ifc, name="Generic", developer="Acme")
    assert not ai.is_archicad(ifc)
    wall = _box_wall(ifc, storey, context)
    pset = ifcopenshell.api.pset.add_pset(ifc, product=wall, name="ArchiCADProperties")
    ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={"Element ID": "W-01"})
    assert ai.is_archicad(ifc)


def test_a_non_archicad_file_is_not_archicad():
    ifc, *_ = _file()
    _application(ifc, name="Revit", developer="Autodesk", version="2024")
    assert not ai.is_archicad(ifc)
    assert ai.authoring_application(ifc) == "Revit 2024"


def test_a_file_without_an_application_names_none():
    ifc, *_ = _file()
    assert ai.authoring_application(ifc) is None
    assert not ai.is_archicad(ifc)


# ── import ──

def test_provenance_names_the_application(tmp_path):
    ifc, context, _, storey = _archicad_file()
    _box_wall(ifc, storey, context)
    doc = _only(_import(ifc, tmp_path), "elements")
    assert doc["provenance"]["application"] == "Archicad 27"
    assert doc["provenance"]["format"] == "ifc"


def test_a_file_without_an_application_has_no_application_in_provenance(tmp_path):
    ifc, context, _, storey = _file()
    _box_wall(ifc, storey, context)
    assert "application" not in _only(_import(ifc, tmp_path), "elements")["provenance"]


def test_the_layer_on_the_body_is_read(tmp_path):
    ifc, context, _, storey = _archicad_file()
    wall = _box_wall(ifc, storey, context)
    _layer(ifc, wall, "A-WALL-EXT")
    out = _import(ifc, tmp_path)
    assert _only(out, "elements")["properties"]["layer"] == "A-WALL-EXT"
    assert validate_bundle(out) == []


def test_the_archicad_classification_is_read(tmp_path):
    ifc, context, _, storey = _archicad_file()
    _classify(ifc, _box_wall(ifc, storey, context), "Curtain Wall")
    doc = _only(_import(ifc, tmp_path), "elements")
    assert doc["classifications"] == [{"system": "ARCHICAD Classification", "system_source": "Graphisoft",
                                       "system_edition": "v 2.0", "identification": "Curtain Wall",
                                       "name": "Curtain Wall"}]
    assert not {"classification", "classification_system", "archicad_classification"} & set(doc["properties"])


def test_another_classification_is_not_an_archicad_one(tmp_path):
    ifc, context, _, storey = _archicad_file()
    _classify(ifc, _box_wall(ifc, storey, context), "21.1", system="Uniclass")
    doc = _only(_import(ifc, tmp_path), "elements")
    assert doc["classifications"][0]["system"] == "Uniclass" and doc["classifications"][0]["identification"] == "21.1"
    assert "archicad_classification" not in doc["properties"]


def test_a_classified_proxy_is_imported_as_a_wall(tmp_path):
    ifc, context, _, storey = _archicad_file()
    _classify(ifc, _proxy(ifc, storey, context), "Wall")
    out = _import(ifc, tmp_path)
    doc = _only(out, "elements")
    assert doc["ifc_type"] == "IfcWall"
    assert doc["provenance"]["ifc_class"] == "IfcBuildingElementProxy"
    assert validate_bundle(out) == []


def test_an_unclassified_proxy_is_not_imported_as_a_wall(tmp_path):
    ifc, context, _, storey = _archicad_file()
    _proxy(ifc, storey, context)
    assert not [d for d in _docs(_import(ifc, tmp_path), "elements") if d["ifc_type"] == "IfcWall"]


def test_a_proxy_in_a_non_archicad_file_is_not_imported_as_a_wall(tmp_path):
    ifc, context, _, storey = _file()
    _classify(ifc, _proxy(ifc, storey, context), "Wall")
    assert not [d for d in _docs(_import(ifc, tmp_path), "elements") if d["ifc_type"] == "IfcWall"]


def test_a_proxy_in_another_classification_system_is_not_a_wall(tmp_path):
    ifc, context, _, storey = _archicad_file()
    _classify(ifc, _proxy(ifc, storey, context), "Wall", system="Uniclass")
    assert not [d for d in _docs(_import(ifc, tmp_path), "elements") if d["ifc_type"] == "IfcWall"]


def test_description_falls_back_to_the_element_id(tmp_path):
    ifc, context, _, storey = _archicad_file()
    wall = _box_wall(ifc, storey, context, name="")
    wall.Name = None
    pset = ifcopenshell.api.pset.add_pset(ifc, product=wall, name="ArchiCADProperties")
    ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={"Element ID": "W-01"})
    assert _only(_import(ifc, tmp_path), "elements")["description"] == "W-01"


def test_a_name_wins_over_the_element_id(tmp_path):
    ifc, context, _, storey = _archicad_file()
    wall = _box_wall(ifc, storey, context, name="Party wall")
    pset = ifcopenshell.api.pset.add_pset(ifc, product=wall, name="ArchiCADProperties")
    ifcopenshell.api.pset.edit_pset(ifc, pset=pset, properties={"Element ID": "W-01"})
    assert _only(_import(ifc, tmp_path), "elements")["description"] == "Party wall"


# ── round trip ──

def test_round_trip_keeps_each_walls_layer_and_classification(tmp_path):
    bundle = tmp_path / "src.oebf"
    shutil.copytree(EXAMPLE, bundle)
    walls = [p for p in sorted((bundle / "elements").glob("*.json")) if json.loads(p.read_text()).get("ifc_type") == "IfcWall"]
    assert len(walls) >= 2
    marks = {}
    for i, p in enumerate(walls):
        doc = json.loads(p.read_text())
        marks[doc["description"]] = (f"A-WALL-{i}", "Curtain Wall" if i % 2 else "Wall")
        doc.setdefault("properties", {}).update({"layer": marks[doc["description"]][0],
                                                 "archicad_classification": marks[doc["description"]][1]})
        p.write_text(json.dumps(doc))
    first = tmp_path / "a.ifc"
    export_ifc(bundle, first, target="archicad")
    back = tmp_path / "back.oebf"
    import_ifc(first, back)
    assert validate_bundle(back) == []

    second = tmp_path / "b.ifc"
    export_ifc(back, second, target="archicad")
    ifc = ifcopenshell.open(str(second))
    seen = {}
    for wall in ifc.by_type("IfcWall"):
        layers = {a.Name for a in ifc.by_type("IfcPresentationLayerAssignment")
                  for r in wall.Representation.Representations if r in a.AssignedItems}
        ref = next(r.RelatingClassification for r in wall.HasAssociations if r.is_a("IfcRelAssociatesClassification"))
        seen[wall.Name] = (layers, ref.Identification)
    for name, (layer, item) in marks.items():
        assert name in seen, name
        assert seen[name] == ({layer}, item), name
