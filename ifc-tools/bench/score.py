"""Score one reply (#128): gates, the task's checks, and nothing else changed. See section 5 of the plan."""

from functools import lru_cache

from . import bimdown_facts as BF
from . import facts as F
from . import fixtures as FX
from .protocol import apply, ScriptError
from .tasks import by_id


def baseline(fmt: str = "ifc"):
    """Facts of the starting model. BimDown holds less of the building (no wall ties), so its facts are read from its
    own fixture. An OEBF edit is measured against the unedited OEBF fixture exported by the same exporter, so that a
    change in the exporter since the IFC fixture was frozen (the library's ifc_material_name naming the IfcMaterials,
    #315) is not counted as a change the model made; otherwise the IFC fixture."""
    if fmt == "bimdown":
        return _baseline(str(FX.BIMDOWN), "bimdown")
    if fmt.split("-")[0] == "oebf":
        return _baseline(str(FX.OEBF), "oebf")
    return _baseline(str(FX.IFC), "ifc")


@lru_cache(maxsize=8)
def _baseline(path, kind):
    if kind == "bimdown":
        return BF.read(path)
    if kind == "oebf":
        out = apply("oebf", {"write": [], "delete": []})
        assert out.ok, out.problems
        return out.facts
    return F.read(path)


def score(fmt: str, task_id: str, script: dict) -> dict:
    task = by_id(task_id)
    before = baseline(fmt)
    if not task.edit:
        checks = task.checks(before, before, script.get("answer", ""))
        return _result(True, [], checks, [])
    try:
        out = apply(fmt, script)
    except (ScriptError, KeyError, TypeError) as e:
        return _result(False, [f"script: {e}"], [], [])
    if not out.ok:
        return _result(False, out.problems, [], [])
    checks = task.checks(before, out.facts, script.get("answer", ""))
    return _result(True, [], checks, F.changed(before, out.facts, task.allowed))


def _result(gate, problems, checks, changed):
    passed = sum(1 for _, ok, _ in checks if ok)
    total = len(checks) + len(changed)
    return {
        "gate": gate, "problems": problems[:50],
        "checks": [{"label": l, "ok": bool(ok), "detail": repr(d)[:120]} for l, ok, d in checks],
        "changed": changed,
        "score": (passed / total) if gate and total else 0.0,
        "success": gate and passed == len(checks) and not changed and bool(checks),
    }
