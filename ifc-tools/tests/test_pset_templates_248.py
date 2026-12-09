"""viewer/src/ifc/psetTemplates.js, the IFC4 common property set templates the browser exporter places and types
property sets with (#248), is generated from IfcOpenShell's: it must match what the generator writes now."""

import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "gen_pset_templates.py"


def _generator():
    spec = importlib.util.spec_from_file_location("gen_pset_templates", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_browser_pset_templates_are_up_to_date():
    gen = _generator()
    assert gen.OUT.read_text() == gen.render(), (
        "viewer/src/ifc/psetTemplates.js is out of date: cd ifc-tools && uv run python scripts/gen_pset_templates.py")


def test_the_templates_hold_what_the_exporter_needs():
    data = _generator().build()
    assert data["psets"]["Pset_WallCommon"]["applies"] == ["IfcWall"]
    assert data["psets"]["Pset_SlabCommon"]["props"]["LoadBearing"] == "IfcBoolean"
    assert "LoadBearing" not in data["psets"]["Pset_CoveringCommon"]["props"]
    assert data["supertypes"]["IfcWallStandardCase"] == "IfcWall"
    assert data["kinds"]["IfcThermalTransmittanceMeasure"] == "d"
