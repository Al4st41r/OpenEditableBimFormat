"""The Archicad export target (#132): presentation layers, the ARCHICAD classification and named layer sets."""

import json
import shutil
from pathlib import Path

import ifcopenshell
import pytest
from click.testing import CliRunner

from oebf.cli import cli
from oebf.ifc_exporter import export_ifc
from oebf.ifc_importer import import_ifc
from oebf.validate import validate_bundle

EXAMPLE = Path(__file__).resolve().parents[2] / "example" / "terraced-house.oebf"


@pytest.fixture(scope="module")
def archicad_file(tmp_path_factory):
    out = tmp_path_factory.mktemp("archicad") / "model.ifc"
    export_ifc(EXAMPLE, out, target="archicad")
    return ifcopenshell.open(str(out))


def _layer_of(ifc, rep):
    return [a.Name for a in ifc.by_type("IfcPresentationLayerAssignment") if rep in a.AssignedItems]


def _bodies(product):
    return [r for r in product.Representation.Representations if r.RepresentationIdentifier == "Body"]


def _class_of(product):
    for rel in product.HasAssociations or []:
        if rel.is_a("IfcRelAssociatesClassification"):
            return rel.RelatingClassification
    return None


def test_walls_are_on_the_walls_layer(archicad_file):
    walls = archicad_file.by_type("IfcWall")
    assert walls
    for wall in walls:
        assert _bodies(wall)
        for rep in _bodies(wall):
            assert _layer_of(archicad_file, rep) == ["OEBF - Walls"]


def test_one_assignment_per_layer_name(archicad_file):
    names = [a.Name for a in archicad_file.by_type("IfcPresentationLayerAssignment")]
    assert len(names) == len(set(names))
    assert "OEBF - Walls" in names


def test_walls_are_classified_as_wall(archicad_file):
    systems = archicad_file.by_type("IfcClassification")
    assert len(systems) == 1
    assert (systems[0].Name, systems[0].Edition, systems[0].Source) == ("ARCHICAD Classification", "v 2.0", "Graphisoft")
    for wall in archicad_file.by_type("IfcWall"):
        ref = _class_of(wall)
        assert ref is not None and ref.ReferencedSource == systems[0]
        assert ref.Identification == ref.Name == "Wall"


def test_openings_are_not_classified(archicad_file):
    for opening in archicad_file.by_type("IfcOpeningElement"):
        assert _class_of(opening) is None
        for rep in _bodies(opening):
            assert _layer_of(archicad_file, rep) == ["OEBF - Openings"]


def test_generic_target_has_no_archicad_additions(tmp_path):
    out = tmp_path / "generic.ifc"
    export_ifc(EXAMPLE, out)
    ifc = ifcopenshell.open(str(out))
    assert not ifc.by_type("IfcClassification")
    assert not ifc.by_type("IfcPresentationLayerAssignment")


def test_unknown_target_is_refused(tmp_path):
    with pytest.raises(ValueError):
        export_ifc(EXAMPLE, tmp_path / "x.ifc", target="revit")


def test_layer_and_classification_overrides_are_honoured(tmp_path):
    bundle = tmp_path / "b.oebf"
    shutil.copytree(EXAMPLE, bundle)
    wall_id = json.loads((bundle / "model.json").read_text())["elements"][0]
    path = bundle / "elements" / f"{wall_id}.json"
    elem = json.loads(path.read_text())
    elem.setdefault("properties", {}).update({"layer": "A-WALL-EXT", "archicad_classification": "Curtain Wall"})
    path.write_text(json.dumps(elem))
    out = tmp_path / "o.ifc"
    export_ifc(bundle, out, target="archicad")
    ifc = ifcopenshell.open(str(out))
    wall = next(w for w in ifc.by_type("IfcWall") if w.Name == elem["description"])
    assert [_layer_of(ifc, r) for r in _bodies(wall)] == [["A-WALL-EXT"]] * len(_bodies(wall))
    assert _class_of(wall).Identification == "Curtain Wall"


def test_layer_sets_are_named_after_their_profile(tmp_path):
    out = tmp_path / "g.ifc"
    export_ifc(EXAMPLE, out)
    ifc = ifcopenshell.open(str(out))
    names = {}
    for p in EXAMPLE.glob("profiles/*.json"):
        d = json.loads(p.read_text())
        names[d["id"]] = d.get("description") or d["id"]
    sets = ifc.by_type("IfcMaterialLayerSet")
    assert sets
    for layer_set in sets:
        assert layer_set.LayerSetName in names.values()


def test_cli_target_archicad(tmp_path):
    out = tmp_path / "cli.ifc"
    result = CliRunner().invoke(cli, ["ifc-export", str(EXAMPLE), "-o", str(out), "--target", "archicad"])
    assert result.exit_code == 0, result.output
    assert ifcopenshell.open(str(out)).by_type("IfcClassification")
    bad = CliRunner().invoke(cli, ["ifc-export", str(EXAMPLE), "-o", str(out), "--target", "revit"])
    assert bad.exit_code != 0


def test_archicad_file_reimports_and_validates(tmp_path):
    ifc_path = tmp_path / "a.ifc"
    export_ifc(EXAMPLE, ifc_path, target="archicad")
    out = tmp_path / "back.oebf"
    import_ifc(ifc_path, out)
    assert validate_bundle(out) == []
