"""viewer/src/ifc/predefinedTypes.js, the IFC4 PredefinedType enumerations the browser exporter checks values against
(#357), is generated from IfcOpenShell's schema: it must match what the generator writes now."""

import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "gen_predefined_types.py"


def _generator():
    spec = importlib.util.spec_from_file_location("gen_predefined_types", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_browser_predefined_types_are_up_to_date():
    gen = _generator()
    assert gen.OUT.read_text() == gen.render(), (
        "viewer/src/ifc/predefinedTypes.js is out of date: cd ifc-tools && uv run python scripts/gen_predefined_types.py")


def test_the_table_covers_inherited_attributes_and_drops_the_open_values():
    data = _generator().build()
    values = lambda cls: data["enums"][data["classes"][cls]]
    assert values("IfcWallStandardCase") == values("IfcWall")
    assert "HANDRAIL" in values("IfcRailing")
    assert "IfcFurnishingElement" not in data["classes"]
    assert not {"USERDEFINED", "NOTDEFINED"} & {v for items in data["enums"].values() for v in items}
