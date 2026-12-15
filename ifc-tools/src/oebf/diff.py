"""Compare two OEBF bundles: which entities were added, removed or changed, which fields, and what it means for geometry.

The algorithm is specified in `docs/plans/2026-12-15-oebf-diff.md` and shared with the JavaScript port
(`viewer/src/diff/bundleDiff.js`); `spec/diff-cases.json` holds the conformance cases both must pass.
`diff_files` is pure (no file access); `read_bundle_files` reads a folder or archive into the maps it takes.
"""

import json
from collections import Counter
from pathlib import Path

from .archive import open_bundle

NUM_TOL = 1e-9
GEO_TOL = 1e-6


# ----- reading -----

def read_bundle_files(path) -> dict:
    """Map bundle-relative path (forward slashes) to file text, or bytes when the file is not UTF-8.

    Skips any path with a segment starting with `.` and the `schema/` directory.
    """
    files = {}
    with open_bundle(path) as root:
        for p in sorted(Path(root).rglob("*")):
            if not p.is_file():
                continue
            parts = p.relative_to(root).parts
            if any(s.startswith(".") for s in parts) or parts[0] == "schema":
                continue
            data = p.read_bytes()
            try:
                files["/".join(parts)] = data.decode("utf-8")
            except UnicodeDecodeError:
                files["/".join(parts)] = data
    return files


def diff_bundles(a_path, b_path) -> dict:
    return diff_files(read_bundle_files(a_path), read_bundle_files(b_path))


# ----- classification -----

def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _classify(path, content):
    """Return a record: path, key, type, id, kind ('json' | 'text' | 'binary'), value (parsed JSON), content."""
    rec = {"path": path, "content": content, "value": None}
    if isinstance(content, bytes):
        rec.update(kind="binary", type="File", id=path, key=f"path:{path}")
        return rec
    if path.endswith(".json"):
        try:
            value = json.loads(content)
        except ValueError:
            value = None
            parsed = False
        else:
            parsed = True
        if not parsed:
            rec.update(kind="text", type="JSON", id=path, key=f"path:{path}")
            return rec
        rec["value"] = value
        if isinstance(value, dict) and isinstance(value.get("id"), str):
            parts = path.split("/")
            if isinstance(value.get("type"), str):
                etype = value["type"]
            elif len(parts) > 1:
                etype = parts[0]
            else:
                etype = "JSON"
            rec.update(kind="json", type=etype, id=value["id"], key=f"id:{value['id']}")
        else:
            rec.update(kind="json", type="JSON", id=path, key=f"path:{path}")
        return rec
    if path.endswith(".svg"):
        rec.update(kind="text", type="SVG", id=path, key=f"path:{path}")
    else:
        rec.update(kind="text", type="File", id=path, key=f"path:{path}")
    return rec


def _records(files):
    out = {}
    for path in sorted(k for k, v in files.items() if v is not None):
        rec = _classify(path, files[path])
        if rec["key"] in out:
            rec["key"] = f"path:{path}"
        out[rec["key"]] = rec
    return out


# ----- field changes -----

def _kind(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "bool"
    if _is_num(v):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, list):
        return "array"
    return "object"


def _esc(token):
    return str(token).replace("~", "~0").replace("/", "~1")


def _unique(items):
    return len(set(items)) == len(items)


def _diff_value(a, b, pointer, out):
    ka, kb = _kind(a), _kind(b)
    if ka != kb:
        out.append({"op": "replace", "pointer": pointer, "old": a, "new": b})
    elif ka == "object":
        for key in sorted(set(a) | set(b)):
            p = f"{pointer}/{_esc(key)}"
            if key not in a:
                out.append({"op": "add", "pointer": p, "new": b[key]})
            elif key not in b:
                out.append({"op": "remove", "pointer": p, "old": a[key]})
            else:
                _diff_value(a[key], b[key], p, out)
    elif ka == "array":
        _diff_array(a, b, pointer, out)
    elif ka == "number":
        if abs(a - b) > NUM_TOL:
            out.append({"op": "replace", "pointer": pointer, "old": a, "new": b})
    elif a != b:
        out.append({"op": "replace", "pointer": pointer, "old": a, "new": b})


def _diff_array(a, b, pointer, out):
    if all(isinstance(x, str) for x in a + b) and _unique(a) and _unique(b):
        sb, sa = set(b), set(a)
        for i, x in enumerate(a):
            if x not in sb:
                out.append({"op": "remove", "pointer": f"{pointer}/{i}", "old": x})
        for i, x in enumerate(b):
            if x not in sa:
                out.append({"op": "add", "pointer": f"{pointer}/{i}", "new": x})
        return
    if (all(isinstance(x, dict) and isinstance(x.get("id"), str) for x in a + b)
            and _unique([x["id"] for x in a]) and _unique([x["id"] for x in b])):
        a_by = {x["id"]: x for x in a}
        b_ids = {x["id"] for x in b}
        for i, x in enumerate(a):
            if x["id"] not in b_ids:
                out.append({"op": "remove", "pointer": f"{pointer}/{i}", "old": x})
        for i, x in enumerate(b):
            if x["id"] in a_by:
                _diff_value(a_by[x["id"]], x, f"{pointer}/{i}", out)
            else:
                out.append({"op": "add", "pointer": f"{pointer}/{i}", "new": x})
        return
    n = min(len(a), len(b))
    for i in range(n):
        _diff_value(a[i], b[i], f"{pointer}/{i}", out)
    for i in range(n, len(a)):
        out.append({"op": "remove", "pointer": f"{pointer}/{i}", "old": a[i]})
    for i in range(n, len(b)):
        out.append({"op": "add", "pointer": f"{pointer}/{i}", "new": b[i]})


# ----- text lines -----

def _lines(text):
    parts = text.split("\n")
    if parts and parts[-1] == "":
        parts.pop()
    return [p[:-1] if p.endswith("\r") else p for p in parts]


def _line_counts(a, b):
    ca, cb = Counter(_lines(a)), Counter(_lines(b))
    return {"added": sum((cb - ca).values()), "removed": sum((ca - cb).values())}


# ----- geometry -----

def fmt_m(v):
    s = f"{round(v, 3):.3f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def _is_point(o):
    return isinstance(o, dict) and _is_num(o.get("x")) and _is_num(o.get("y"))


def _xyz(o):
    z = o.get("z")
    return (o["x"], o["y"], z if _is_num(z) else 0)


def _collect_points(node, out):
    if _is_point(node):
        out.append(_xyz(node))
    elif isinstance(node, dict):
        for k in sorted(node):
            _collect_points(node[k], out)
    elif isinstance(node, list):
        for x in node:
            _collect_points(x, out)


def _path_length(value):
    segs = value.get("segments") if isinstance(value, dict) else None
    if not isinstance(segs, list) or not segs:
        return None
    total = 0.0
    for s in segs:
        if not (isinstance(s, dict) and s.get("type") == "line" and _is_point(s.get("start")) and _is_point(s.get("end"))):
            return None
        p, q = _xyz(s["start"]), _xyz(s["end"])
        total += sum((u - v) ** 2 for u, v in zip(p, q)) ** 0.5
    return total


def _path_geometry(a, b):
    pa, pb = [], []
    _collect_points(a.get("segments") if isinstance(a, dict) else None, pa)
    _collect_points(b.get("segments") if isinstance(b, dict) else None, pb)
    out = []
    if len(pa) != len(pb):
        out.append(f"points {len(pa)} → {len(pb)}")
    elif pa:
        disp = [tuple(q - p for p, q in zip(u, v)) for u, v in zip(pa, pb)]
        first = disp[0]
        uniform = all(all(abs(d[i] - first[i]) <= GEO_TOL for i in range(3)) for d in disp)
        if uniform:
            if any(abs(c) > GEO_TOL for c in first):
                names = (("east", "west"), ("north", "south"), ("up", "down"))
                parts = [f"{fmt_m(abs(c))} m {names[i][0] if c > 0 else names[i][1]}"
                         for i, c in enumerate(first) if abs(c) > GEO_TOL]
                out.append("moved " + ", ".join(parts))
        else:
            dist = [sum(c * c for c in d) ** 0.5 for d in disp]
            moved = [d for d in dist if d > GEO_TOL]
            if moved:
                out.append(f"reshaped: {len(moved)} of {len(pa)} points moved, the furthest {fmt_m(max(dist))} m")
    la, lb = _path_length(a), _path_length(b)
    if la is not None and lb is not None and abs(la - lb) > GEO_TOL:
        out.append(f"length {fmt_m(la)} m → {fmt_m(lb)} m")
    return out


def _thickness(value):
    return sum(l["thickness"] for l in value["assembly"] if isinstance(l, dict) and _is_num(l.get("thickness")))


def _geometry(rtype, a, b, changes):
    out = []
    if rtype == "Path":
        out += _path_geometry(a, b)
    elif rtype == "Profile" and isinstance(a, dict) and isinstance(b, dict):
        aa, ab = a.get("assembly"), b.get("assembly")
        if isinstance(aa, list) and isinstance(ab, list):
            if len(aa) != len(ab):
                out.append(f"layers {len(aa)} → {len(ab)}")
            ta, tb = _thickness(a), _thickness(b)
            if abs(ta - tb) > GEO_TOL:
                out.append(f"thickness {fmt_m(ta)} m → {fmt_m(tb)} m")
    for c in changes:
        if c["op"] == "replace" and _is_num(c["old"]) and _is_num(c["new"]):
            token = c["pointer"].rsplit("/", 1)[-1].replace("~1", "/").replace("~0", "~")
            if token.endswith("_m"):
                out.append(f"{token} {fmt_m(c['old'])} m → {fmt_m(c['new'])} m")
    for c in changes:
        if c["op"] == "replace" and c["pointer"] == "/path_position" and _is_num(c["old"]) and _is_num(c["new"]):
            out.append(f"moved {fmt_m(abs(c['new'] - c['old']))} m along its path")
    return out


# ----- core -----

def diff_files(a, b) -> dict:
    """Compare two maps of bundle-relative path to text (or bytes), `None` meaning absent. Returns the result document."""
    ra, rb = _records(a), _records(b)
    entities = []
    for key in sorted(set(ra) | set(rb)):
        x, y = ra.get(key), rb.get(key)
        if x is None or y is None:
            r = y or x
            entities.append({"status": "added" if y else "removed", "type": r["type"], "id": r["id"], "path": r["path"]})
            continue
        entry = {"status": "changed", "type": y["type"], "id": y["id"], "path": y["path"]}
        if x["path"] != y["path"]:
            entry["old_path"] = x["path"]
        if x["kind"] == "json" and y["kind"] == "json":
            changes = []
            _diff_value(x["value"], y["value"], "", changes)
            if not changes:
                continue
            entry["changes"] = changes
            entry["geometry"] = _geometry(y["type"], x["value"], y["value"], changes)
        elif x["content"] == y["content"]:
            continue
        elif x["kind"] == "binary" or y["kind"] == "binary":
            entry["geometry"] = []
        else:
            entry["lines"] = _line_counts(x["content"], y["content"])
            entry["geometry"] = []
        entities.append(entry)
    entities.sort(key=lambda e: e["path"])
    summary = {s: sum(1 for e in entities if e["status"] == s) for s in ("added", "removed", "changed")}
    return {"identical": not entities, "summary": summary, "entities": entities}


# ----- text -----

def _fmt_value(v):
    if _is_num(v):
        return format(v, ".10g")
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


def format_diff_text(result) -> str:
    if result["identical"]:
        return "No differences\n"
    marks = {"changed": "~", "added": "+", "removed": "-"}
    out = []
    for e in result["entities"]:
        head = f"{marks[e['status']]} {e['type']} {e['id']}"
        if e["id"] != e["path"]:
            head += f"  {e['path']}"
        if "lines" in e:
            head += f"  +{e['lines']['added']} −{e['lines']['removed']} lines"
        if "old_path" in e:
            head += f" (was {e['old_path']})"
        out.append(head)
        for g in e.get("geometry", []):
            out.append(f"    {g}")
        for c in e.get("changes", []):
            if c["op"] == "add":
                out.append(f"    {c['pointer']}: + {_fmt_value(c['new'])}")
            elif c["op"] == "remove":
                out.append(f"    {c['pointer']}: − {_fmt_value(c['old'])}")
            else:
                out.append(f"    {c['pointer']}: {_fmt_value(c['old'])} → {_fmt_value(c['new'])}")
    s = result["summary"]
    out.append(f"{s['changed']} changed, {s['added']} added, {s['removed']} removed")
    return "\n".join(out) + "\n"
