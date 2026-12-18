"""viewer/src/ifc/ifcClassTree.js is generated from IfcOpenShell's schemas (#317); it must be up to date."""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_class_tree_is_up_to_date():
    result = subprocess.run([sys.executable, str(ROOT / "scripts" / "build_ifc_classes.py"), "--check"],
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr or "run: cd ifc-tools && uv run python scripts/build_ifc_classes.py"
