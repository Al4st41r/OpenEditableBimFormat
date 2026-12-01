"""Measured token counts for OEBF versus IFC (STEP text): whole models, create cost, edit cost.

Run from ifc-tools:  uv run python -m bench.compare.tokens

Token counts are real Claude counts. Each text is sent to headless Claude Code (`claude -p --model haiku`, no tools,
a one-word system prompt, an empty working directory); the net count is the reported input usage
(input + cache_creation + cache_read) minus the same call made with a one-character prompt. Results are cached
by sha256 in docs/research/oebf-ifc-comparison/token_cache.json, so a rerun makes no calls.
"""
import copy
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
import threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import jsonpatch

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "docs" / "research" / "oebf-ifc-comparison"
CACHE = OUT / "token_cache.json"
CHUNK = 200_000          # characters per call: keeps each call well inside the context window
_lock = threading.Lock()
_cache = json.loads(CACHE.read_text()) if CACHE.exists() else {}
_cwd = Path(tempfile.mkdtemp(prefix="tok-cwd-"))
_baseline = None


def _call(text):
    cmd = ["claude", "-p", "--model", "haiku", "--output-format", "json", "--tools", "", "--system-prompt", "x",
           "--setting-sources", "", "--disable-slash-commands", "--strict-mcp-config"]
    for attempt in range(3):
        p = subprocess.run(cmd, input=text, capture_output=True, text=True, cwd=_cwd, timeout=900)
        try:
            d = json.loads(p.stdout)
        except json.JSONDecodeError:
            continue
        if d.get("is_error"):
            continue
        u = d["usage"]
        return u["input_tokens"] + u["cache_creation_input_tokens"] + u["cache_read_input_tokens"]
    raise RuntimeError(f"claude -p failed: {(p.stderr or p.stdout)[:300]}")


def _gross(text):
    key = hashlib.sha256(text.encode()).hexdigest()
    with _lock:
        if key in _cache:
            return _cache[key]["gross"]
    n = _call(text)
    with _lock:
        _cache[key] = {"gross": n, "bytes": len(text.encode()), "chars": len(text)}
        CACHE.write_text(json.dumps(_cache, indent=0))
    return n


def baseline():
    global _baseline
    if _baseline is None:
        _baseline = _gross("x")
    return _baseline


def chunks(text):
    if len(text) <= CHUNK:
        return [text]
    out, cur, n = [], [], 0
    for line in text.splitlines(keepends=True):
        if n + len(line) > CHUNK and cur:
            out.append("".join(cur)); cur, n = [], 0
        cur.append(line); n += len(line)
    out.append("".join(cur))
    return out


def tok(text):
    """Net tokens, bytes, characters of a text."""
    if not text:
        return {"tokens": 0, "bytes": 0, "chars": 0}
    b = baseline()
    net = sum(_gross(c) - b + 1 for c in chunks(text))        # +1: the baseline prompt "x" is itself one token
    return {"tokens": max(net, 0), "bytes": len(text.encode()), "chars": len(text)}


def T(text):
    return tok(text)["tokens"]


def prefetch(texts, workers=6):
    """Warm the cache for many texts in parallel."""
    baseline()
    todo = [c for t in texts for c in chunks(t) if t]
    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(_gross, todo))


# ---------------------------------------------------------------- method check

def verify():
    base = "Walls are swept from a profile along a path; junctions are first-class entities.\n"
    a, b, c = base * 40, base * 80, base * 160
    ra, rb, rc = T(a), T(b), T(c)
    return {"baseline_tokens_one_char_prompt": baseline(), "text_x40": ra, "text_x80": rb, "text_x160": rc,
            "ratio_80_over_40": round(rb / ra, 3), "ratio_160_over_40": round(rc / ra, 3)}


# ---------------------------------------------------------------- bundles

def bundle_files(b: Path):
    cats = {"entity_json": [], "profile_svg": [], "guide_md": [], "other": []}
    for f in sorted(p for p in b.rglob("*") if p.is_file()):
        rel = f.relative_to(b)
        try:
            text = f.read_text()
        except UnicodeDecodeError:
            continue
        if f.name == "OEBF-GUIDE.md":
            cats["guide_md"].append((str(rel), text))
        elif f.suffix == ".svg":
            cats["profile_svg"].append((str(rel), text))
        elif f.suffix == ".json" and rel.parts[0] not in ("schema",) and rel.name not in ("manifest.json", "model.json"):
            cats["entity_json"].append((str(rel), text))
        else:
            cats["other"].append((str(rel), text))     # schema copies, manifest, model.json, other text
    return cats


def cat_text(files):
    return "".join(f"=== {p} ===\n{t}\n" for p, t in files)


def export(bundle: Path, out: Path):
    from oebf.ifc_exporter import export_ifc
    export_ifc(Path(bundle), Path(out))
    return Path(out).read_text()


def oebf_counts(b: Path):
    c = Counter()
    for d in ("elements", "slabs", "objects", "openings", "junctions"):
        for f in (b / d).glob("*.json") if (b / d).is_dir() else []:
            j = json.loads(f.read_text())
            c[f"{d}:{j.get('ifc_type', j.get('type'))}"] += 1
    return dict(c)


def ifc_counts(text):
    import ifcopenshell
    f = ifcopenshell.file.from_string(text) if hasattr(ifcopenshell.file, "from_string") else ifcopenshell.open(text)
    els = f.by_type("IfcElement")
    ops = [e for e in els if e.is_a("IfcOpeningElement")]
    bld = [e for e in els if not e.is_a("IfcOpeningElement")]
    c = Counter(e.is_a() for e in bld)
    return {"building_elements": len(bld), "openings": len(ops), "by_type": dict(c),
            "entity_lines": len(re.findall(r"^#\d+=", text, re.M))}


def ifc_from_file(path: Path):
    return path.read_text()


def whole_models():
    items = {"terraced-house": ROOT / "example/terraced-house.oebf", "nmb-two-storey": ROOT / "example/nmb-two-storey.oebf",
             "membrane-trial": ROOT / "example/membrane-trial.oebf"}
    fixtures = {"fixture terraced-house.ifc": ROOT / "ifc-tools/bench/fixtures/terraced-house.ifc",
                "fixture nmb-two-storey.ifc": ROOT / "ifc-tools/bench/fixtures/nmb/nmb-two-storey.ifc"}
    res = {}
    texts = []
    plan = {}
    for name, b in items.items():
        cats = bundle_files(b)
        ifc = export(b, Path(tempfile.gettempdir()) / f"cmp-{name}.ifc")
        plan[name] = (b, cats, ifc)
        texts += [cat_text(v) for v in cats.values()] + [ifc]
    for name, p in fixtures.items():
        if p.exists():
            plan[name] = (None, None, p.read_text())
            texts.append(plan[name][2])
    prefetch(texts)
    for name, (b, cats, ifc) in plan.items():
        r = {}
        if b:
            r["oebf"] = {k: {**tok(cat_text(v)), "files": len(v)} for k, v in cats.items()}
            r["oebf"]["total"] = {k: sum(r["oebf"][c][k] for c in cats) for k in ("tokens", "bytes", "chars")}
            r["oebf"]["total_without_guide"] = {k: r["oebf"]["total"][k] - r["oebf"]["guide_md"][k] for k in ("tokens", "bytes", "chars")}
            r["oebf"]["total_without_guide_and_schema_copies"] = None
            r["oebf_counts"] = oebf_counts(b)
        r["ifc"] = tok(ifc)
        r["ifc_counts"] = ifc_counts(ifc)
        n = r["ifc_counts"]["building_elements"]
        r["ifc"]["tokens_per_building_element"] = round(r["ifc"]["tokens"] / n, 1) if n else None
        if b:
            sch = [x for x in bundle_files(b)["other"] if x[0].startswith("schema/")]
            sch_t = tok(cat_text(sch))["tokens"] if sch else 0
            r["oebf"]["schema_copies_tokens"] = sch_t
            core = r["oebf"]["total_without_guide"]["tokens"] - sch_t
            r["oebf"]["total_without_guide_and_schema_copies"] = core
            r["oebf"]["tokens_per_building_element"] = round(r["oebf"]["total_without_guide_and_schema_copies"] / n, 1) if n else None
            r["oebf"]["tokens_per_building_element_total"] = round(r["oebf"]["total"]["tokens"] / n, 1) if n else None
        res[name] = r
    return res


# ---------------------------------------------------------------- STEP tracing

ENT = re.compile(r"^#(\d+)\s*=\s*(.*?);\s*$", re.M | re.S)
REF = re.compile(r"'(?:[^']|'')*'|#(\d+)")   # a reference, or a string literal (skipped: strings can contain "#123")


def refs_of(body):
    return [int(m.group(1)) for m in REF.finditer(body) if m.group(1)]


def sub_refs(body, fn):
    return REF.sub(lambda m: fn(int(m.group(1))) if m.group(1) else m.group(0), body)
SHARED_TYPES = {"IFCPROJECT", "IFCSITE", "IFCBUILDING", "IFCBUILDINGSTOREY", "IFCGEOMETRICREPRESENTATIONCONTEXT",
                "IFCGEOMETRICREPRESENTATIONSUBCONTEXT", "IFCUNITASSIGNMENT", "IFCSIUNIT", "IFCOWNERHISTORY",
                "IFCPERSON", "IFCORGANIZATION", "IFCAPPLICATION", "IFCPERSONANDORGANIZATION", "IFCRELAGGREGATES",
                "IFCRELCONTAINEDINSPATIALSTRUCTURE"}


def parse_step(text):
    data = text.split("DATA;", 1)[1].rsplit("ENDSEC;", 1)[0]
    ents = {}
    for m in ENT.finditer(data):
        body = m.group(2)
        typ = re.match(r"([A-Z0-9_]+)", body).group(1)
        ents[int(m.group(1))] = {"type": typ, "line": f"#{m.group(1)}={body};", "refs": refs_of(body)}
    return ents


def step_header(text):
    return text.split("DATA;", 1)[0] + "DATA;\n"


def category(typ):
    if typ.startswith("IFCMATERIAL") or typ == "IFCRELASSOCIATESMATERIAL":
        return "material build-up"
    if typ.startswith(("IFCPROPERTY", "IFCRELDEFINES")):
        return "property sets"
    if typ.startswith("IFCREL"):
        return "relationships"
    if typ in ("IFCWALL", "IFCSLAB", "IFCDOOR", "IFCWINDOW", "IFCOPENINGELEMENT", "IFCCOLUMN", "IFCMECHANICALFASTENER", "IFCCOVERING", "IFCROOF"):
        return "element entity"
    return "geometry and placement"


def trace(ents, rootid, include_inverse):
    """Entity ids reached from a root: forward through references, stopping at shared context and at other elements,
    plus the inverse relationships named in include_inverse (a set of rel types)."""
    elems = {i for i, e in ents.items() if e["type"] in {"IFCWALL", "IFCSLAB", "IFCDOOR", "IFCWINDOW", "IFCOPENINGELEMENT",
                                                          "IFCCOLUMN", "IFCMECHANICALFASTENER", "IFCCOVERING", "IFCROOF"}}
    seen, shared_hit, stack = set(), set(), [rootid]
    rels = [i for i, e in ents.items() if e["type"] in include_inverse and rootid in e["refs"]]
    stack += rels
    while stack:
        i = stack.pop()
        if i in seen:
            continue
        seen.add(i)
        for r in ents[i]["refs"]:
            t = ents[r]["type"]
            if t in SHARED_TYPES:
                shared_hit.add(r)
            elif r in elems and r != rootid:
                continue
            else:
                stack.append(r)
    return seen, shared_hit


def line_text(ents, ids):
    return "\n".join(ents[i]["line"] for i in sorted(ids))


def trace_cost(ents, rootid, inverse):
    ids, _ = trace(ents, rootid, inverse)
    by = {}
    for i in ids:
        by.setdefault(category(ents[i]["type"]), []).append(i)
    return ids, by


def root_by_name(ifc_text, typ, name):
    import ifcopenshell
    f = ifcopenshell.file.from_string(ifc_text)
    for e in f.by_type(typ):
        if e.Name == name:
            return e.id()
    raise KeyError((typ, name))


def create_costs():
    b = ROOT / "example/terraced-house.oebf"
    ifc = export(b, Path(tempfile.gettempdir()) / "cmp-th-create.ifc")
    ents = parse_step(ifc)
    rd = lambda p: (b / p).read_text()
    js = lambda o: json.dumps(o, indent=2, ensure_ascii=False)
    desc = lambda p: json.loads(rd(p))["description"]
    fin = lambda s: s  # noqa
    lib = json.loads(rd("materials/library.json"))["materials"]
    mat = lib[0]
    model = json.loads(rd("model.json"))
    model_entry = json.dumps([{"op": "add", "path": "/elements/-", "value": "element-wall-north-gf"},
                              {"op": "add", "path": "/hierarchy/children/0/children/0/children/0/children/-", "value": "element-wall-north-gf"}],
                             separators=(",", ":"))
    rows = []

    def row(name, oebf_parts, ifc_root, inverse, note=""):
        ids, by = trace_cost(ents, ifc_root, inverse) if ifc_root else (set(), {})
        rows.append({"item": name, "oebf_parts": oebf_parts, "ifc_root": ifc_root, "ifc_ids": sorted(ids),
                     "ifc_by_category": {k: line_text(ents, v) for k, v in by.items()}, "note": note,
                     "ifc_text": line_text(ents, ids)})

    inv_wall = {"IFCRELDEFINESBYPROPERTIES", "IFCRELASSOCIATESMATERIAL"}
    wall_root = root_by_name(ifc, "IfcWall", desc("elements/element-wall-north-gf.json"))
    row("wall", {"element JSON": rd("elements/element-wall-north-gf.json"), "path JSON": rd("paths/path-wall-north-gf.json"),
                 "model.json entries (JSON Patch)": model_entry}, wall_root, inv_wall)
    row("profile (build-up, new)", {"profile JSON": rd("profiles/profile-cavity-250.json"), "profile SVG": rd("profiles/profile-cavity-250.svg")},
        None, set(), "IFC has no profile entity: the build-up is the wall's material lines, repeated per wall (counted in the wall row).")
    slab_root = root_by_name(ifc, "IfcSlab", desc("slabs/slab-gf.json"))
    row("slab", {"slab JSON": rd("slabs/slab-gf.json"), "path JSON": rd("paths/path-slab-gf.json")}, slab_root, inv_wall)
    op_root = root_by_name(ifc, "IfcOpeningElement", next(e.Name for e in __import__("ifcopenshell").file.from_string(ifc).by_type("IfcOpeningElement")))
    row("opening", {"opening JSON": rd("openings/opening-door-south-gf.json")}, op_root, {"IFCRELVOIDSELEMENT"})
    door_root = root_by_name(ifc, "IfcDoor", next(e.Name for e in __import__("ifcopenshell").file.from_string(ifc).by_type("IfcDoor")))
    row("door object", {"object JSON": rd("objects/object-door-south-gf.json")}, door_root, {"IFCRELFILLSELEMENT", "IFCRELDEFINESBYPROPERTIES"})
    row("material (one library entry)", {"library entry": js(mat)}, None, set(),
        "IFC: one IFCMATERIAL line (below), but it is duplicated per wall layer set.")
    row("junction", {"junction JSON": rd("junctions/junction-ne-corner.json")}, None, set(), "No IFC entity: junction rules and trims are not exported.")
    one_mat = next(e["line"] for e in ents.values() if e["type"] == "IFCMATERIAL")
    rows[5]["ifc_text"] = one_mat
    rows[5]["ifc_by_category"] = {"material build-up": one_mat}
    # wall build-up share for the profile row
    wall = next(r for r in rows if r["item"] == "wall")
    rows[1]["ifc_text"] = wall["ifc_by_category"].get("material build-up", "")
    rows[1]["ifc_ids"] = ["(subset of wall)"]
    traced = set()
    for r in rows:
        if r["item"] in ("wall", "slab", "opening", "door object"):
            traced |= set(r["ifc_ids"])
    shared = {i for i in ents if i not in traced}
    # other walls/elements in the file also trace to their own lines; shared context = not part of any element trace
    all_root_types = ("IFCWALL", "IFCSLAB", "IFCDOOR", "IFCOPENINGELEMENT", "IFCMECHANICALFASTENER", "IFCCOVERING", "IFCCOLUMN")
    in_any = set()
    for i, e in ents.items():
        if e["type"] in all_root_types:
            inv = {"IFCRELDEFINESBYPROPERTIES", "IFCRELASSOCIATESMATERIAL"} | ({"IFCRELVOIDSELEMENT"} if e["type"] == "IFCOPENINGELEMENT" else set()) | ({"IFCRELFILLSELEMENT"} if e["type"] == "IFCDOOR" else set())
            in_any |= trace(ents, i, inv)[0]
    shared_ids = [i for i in ents if i not in in_any]
    shared_text = step_header(ifc) + line_text(ents, shared_ids) + "\nENDSEC;\nEND-ISO-10303-21;\n"
    texts = []
    for r in rows:
        r["oebf_parts_tokens"] = None
        texts += list(r["oebf_parts"].values()) + [r["ifc_text"]]
    texts.append(shared_text)
    prefetch(texts)
    out = []
    for r in rows:
        parts = {k: tok(v) for k, v in r["oebf_parts"].items()}
        o_tok = sum(p["tokens"] for p in parts.values())
        o_bytes = sum(p["bytes"] for p in parts.values())
        i_tok = tok(r["ifc_text"]) if r["ifc_text"] else {"tokens": 0, "bytes": 0, "chars": 0}
        cat_tok = {k: T(v) for k, v in r["ifc_by_category"].items()}
        out.append({"item": r["item"], "oebf_tokens": o_tok, "oebf_bytes": o_bytes,
                    "oebf_parts": {k: v["tokens"] for k, v in parts.items()},
                    "ifc_lines": len(r["ifc_ids"]) if r["ifc_ids"] and r["ifc_ids"][0] != "(subset of wall)" else (r["ifc_text"].count("\n") + 1 if r["ifc_text"] else 0),
                    "ifc_tokens": i_tok["tokens"], "ifc_bytes": i_tok["bytes"], "ifc_tokens_by_category": cat_tok, "note": r["note"]})
    wall_row = next(o for o in out if o["item"] == "wall")
    wall_row["ifc_tokens_excluding_material_buildup"] = wall_row["ifc_tokens"] - wall_row["ifc_tokens_by_category"].get("material build-up", 0)
    return {"rows": out, "shared_context": {"lines": len(shared_ids), **tok(shared_text)},
            "shared_context_note": "IFC lines not reached from any element: project, site, building, storey, units, contexts, aggregation and containment relationships, plus the file header and footer."}


# ---------------------------------------------------------------- edit costs

def canon(ents, i, memo):
    if i in memo:
        return memo[i]
    e = ents[i]
    body = e["line"].split("=", 1)[1]
    body = re.sub(r"'[0-9A-Za-z_$]{22}'", "'GID'", body, count=1) if e["type"].startswith("IFC") and body.count("(") and re.match(r"[A-Z0-9]+\('[0-9A-Za-z_$]{22}'", body) else body
    memo[i] = None
    memo[i] = hashlib.md5(sub_refs(body, lambda n: canon(ents, n, memo) or "cyc").encode()).hexdigest()
    return memo[i]


def masked(e):
    body = e["line"].split("=", 1)[1]
    body = re.sub(r"^([A-Z0-9]+)\('[0-9A-Za-z_$]{22}'", r"\1('GID'", body)
    return sub_refs(body, lambda n: "#")


def ifc_diff(old_text, new_text):
    """Entity lines a writer must emit to turn the old STEP model into the new one.

    Ids differ between exports, and GlobalIds are random, so lines are matched by content: an entity is unchanged if
    its content and (recursively) the content of everything it references match. Lines that differ only because a
    child they reference changed id or content are treated as cascade and not counted (an in-place STEP edit keeps
    ids). What remains is added or changed lines (emitted) and removed lines."""
    old, new = parse_step(old_text), parse_step(new_text)
    mo, mn = {}, {}
    ko = Counter(canon(old, i, mo) for i in old)
    unm_new = []
    pool = Counter(ko)
    for i in new:
        k = canon(new, i, mn)
        if pool[k] > 0:
            pool[k] -= 1
        else:
            unm_new.append(i)
    left = Counter(pool.elements())  # remaining old keys
    unm_old = []
    for i in old:
        k = mo[i]
        if left[k] > 0:
            left[k] -= 1
            unm_old.append(i)
    # cascade: same content apart from reference numbers
    mpool = Counter(masked(old[i]) for i in unm_old)
    emit, cascade = [], []
    for i in unm_new:
        m = masked(new[i])
        if mpool[m] > 0:
            mpool[m] -= 1
            cascade.append(i)
        else:
            emit.append(i)
    opool = Counter(masked(new[i]) for i in unm_new)
    removed = []
    for i in unm_old:
        m = masked(old[i])
        if opool[m] > 0:
            opool[m] -= 1
        else:
            removed.append(i)
    # pair emitted with removed of the same type: those are changed lines, the rest added
    rem_by_type = Counter(old[i]["type"] for i in removed)
    changed, added = [], []
    for i in emit:
        t = new[i]["type"]
        if rem_by_type[t] > 0:
            rem_by_type[t] -= 1
            changed.append(i)
        else:
            added.append(i)
    deleted = [i for i in removed]
    # deleted = removed lines that were not replaced by a changed line
    pair = Counter(new[i]["type"] for i in changed)
    deleted_final = []
    for i in removed:
        t = old[i]["type"]
        if pair[t] > 0:
            pair[t] -= 1
        else:
            deleted_final.append(i)
    return {"changed_lines": [new[i]["line"] for i in changed], "added_lines": [new[i]["line"] for i in added],
            "deleted_lines": [old[i]["line"] for i in deleted_final], "deleted_ids": [f"#{i}" for i in deleted_final],
            "cascade_lines": len(cascade)}


def bundle_diff(old: Path, new: Path):
    """Edit script in the benchmark's OEBF-PATCH shape, from two bundle directories."""
    files = lambda d: {str(p.relative_to(d)): p for p in d.rglob("*") if p.is_file()}
    fo, fn = files(old), files(new)
    patch, write, delete = [], [], []
    for path in sorted(fn):
        nt = fn[path].read_text()
        if path not in fo:
            write.append({"path": path, "content": nt})
        elif fo[path].read_text() != nt:
            if path.endswith(".json"):
                ops = jsonpatch.make_patch(json.loads(fo[path].read_text()), json.loads(nt)).patch
                patch.append({"path": path, "ops": ops})
            else:
                write.append({"path": path, "content": nt})
    delete = sorted(p for p in fo if p not in fn)
    return {"patch": patch, "write": write, "delete": delete}


def jc(o):
    return json.dumps(o, separators=(",", ":"), ensure_ascii=False)


def edits():
    from oebf.commands import apply_commands, CommandError
    from oebf.validate import validate_bundle
    src = ROOT / "example/nmb-two-storey.oebf"
    ifc0 = export(src, Path(tempfile.gettempdir()) / "cmp-edit-base.ifc")
    results = []

    def fresh():
        d = Path(tempfile.mkdtemp(prefix="edit-")) / "b.oebf"
        shutil.copytree(src, d)
        return d

    def rw(d, rel, fn):
        p = d / rel
        j = json.loads(p.read_text())
        fn(j)
        p.write_text(json.dumps(j, indent=2, ensure_ascii=False) + "\n")

    def problems(d):
        base = {(p.code, p.path, p.message) for p in validate_bundle(src)}
        return [f"{p.code} {p.path}: {p.message}" for p in validate_bundle(d) if (p.code, p.path, p.message) not in base]

    def case(name, build, commands=None, note=""):
        d = fresh()
        build(d)
        pr = problems(d)
        script = bundle_diff(src, d)
        ifc1 = export(d, Path(tempfile.gettempdir()) / "cmp-edit-new.ifc")
        diff = ifc_diff(ifc0, ifc1)
        rec = {"edit": name, "new_validation_problems": pr[:5], "oebf_script": script, "ifc": diff, "note": note}
        if commands:
            d2 = fresh()
            try:
                r = apply_commands(d2, {"commands": commands})
                rec["commands"] = commands
                rec["commands_ok"] = bool(r.written)
                rec["commands_problems"] = [f"{p.code} {p.path}" for p in r.problems][:5]
            except CommandError as exc:
                rec["commands"] = commands
                rec["commands_ok"] = False
                rec["commands_problems"] = [str(exc)[:200]]
        results.append(rec)

    # (i) height
    case("i-a: raise one wall to 3.0 m (element 'top' plane)",
         lambda d: rw(d, "elements/element-wall-north-gf.json", lambda j: j.update(top={"type": "plane", "height_at_start_m": 3.0, "height_at_end_m": 3.0})),
         note="No command for it. The profile route (below) raises all four GF facade walls.")
    case("i-b: raise the four GF facade walls to 3.0 m (profile height_limit_m)",
         lambda d: rw(d, "profiles/profile-nmb-ew-01-gf.json", lambda j: j.update(height_limit_m=3.0)))
    # (ii) move endpoint
    case("ii: move the north wall's east end 600 mm east",
         lambda d: rw(d, "paths/path-wall-north-gf.json", lambda j: j["segments"][0]["end"].update(x=9.6)),
         note="Junction trim planes and the slab outline are not moved, so the model is only partly consistent; the cost is the minimal edit.")
    # (iii) add internal wall
    cmds = [{"command": "add_path", "id": "path-wall-int-new", "points": [[3.0, 1.0, 0.15], [3.0, 5.0, 0.15]], "description": "New internal wall, ground floor"},
            {"command": "add_element", "id": "element-wall-int-new", "path_id": "path-wall-int-new", "profile_id": "profile-nmb-ip-02-a",
             "description": "New internal wall, ground floor", "parent_group_id": "storey-gf"}]

    def b3(d):
        apply_commands(d, {"commands": cmds})
    case("iii: add an internal wall", b3, cmds)
    # (iv) delete wall with opening
    def b4(d):
        (d / "elements/element-wall-north-gf.json").unlink()
        (d / "openings/opening-window-north-gf.json").unlink()

        def strip(node):
            if isinstance(node, dict):
                for k, v in list(node.items()):
                    if isinstance(v, list):
                        node[k] = [x for x in v if x not in ("element-wall-north-gf", "opening-window-north-gf")]
                        for x in node[k]:
                            strip(x)
                    elif isinstance(v, dict):
                        strip(v)
        rw(d, "model.json", strip)
    case("iv: delete the north wall and its window opening", b4,
         [{"command": "remove_element", "element_id": "element-wall-north-gf"}],
         note="The bundle's own validator may flag dangling junction references; see new_validation_problems. remove_element does not remove openings or junctions.")
    # (v) material / build-up
    case("v-a: switch the north wall to another build-up (profile_id)",
         lambda d: rw(d, "elements/element-wall-north-gf.json", lambda j: j.update(profile_id="profile-nmb-ew-01-ff")),
         [{"command": "set_element_profile", "element_id": "element-wall-north-gf", "profile_id": "profile-nmb-ew-01-ff"}])

    def b5(d):
        def f(j):
            j["assembly"][2]["thickness"] = 0.35
            j["width"] = 0.632
            j["origin"]["x"] = 0.316
        rw(d, "profiles/profile-nmb-ew-01-gf.json", f)
    case("v-b: thicken the rainscreen insulation 300 to 350 mm in the GF facade build-up (profile edit)", b5,
         note="The profile SVG would also need redrawing and is not counted; neither is the IFC layer-set update elsewhere.")
    # (vi) add window opening
    def b6(d):
        (d / "openings/opening-window-north-gf-2.json").write_text(json.dumps({
            "$schema": "oebf://schema/0.1/opening", "id": "opening-window-north-gf-2", "type": "Opening",
            "description": "Window, north wall, ground floor, centre x = 7.5 m", "host_element_id": "element-wall-north-gf",
            "path_id": "path-wall-north-gf", "path_position": 6.9, "width_m": 1.2, "height_m": 1.2, "sill_height_m": 0.9,
            "ifc_type": "IfcWindow"}, indent=2) + "\n")
        rw(d, "model.json", lambda j: j["openings"].append("opening-window-north-gf-2"))
    case("vi: add a window opening to the north wall", b6, note="No command for it.")

    # token measurement
    texts = []
    for r in results:
        r["oebf_patch_payload"] = jc({"patch": r["oebf_script"]["patch"], "write": r["oebf_script"]["write"], "delete": r["oebf_script"]["delete"]})
        r["ifc_emit_text"] = "\n".join(r["ifc"]["changed_lines"] + r["ifc"]["added_lines"])
        r["ifc_delete_text"] = ",".join(r["ifc"]["deleted_ids"])
        r["ifc_delete_lines_text"] = "\n".join(r["ifc"]["deleted_lines"])
        r["ifc_payload"] = jc({"add": r["ifc"]["added_lines"], "replace": r["ifc"]["changed_lines"], "delete": r["ifc"]["deleted_ids"]})
        if r.get("commands"):
            r["cmd_payload"] = jc({"commands": r["commands"]})
        texts += [r["oebf_patch_payload"], r["ifc_payload"], r["ifc_delete_lines_text"]] + ([r["cmd_payload"]] if r.get("commands") else [])
    prefetch(texts)
    out = []
    for r in results:
        s = r["oebf_script"]
        out.append({
            "edit": r["edit"], "note": r["note"], "new_validation_problems": r["new_validation_problems"],
            "oebf_patch_tokens": T(r["oebf_patch_payload"]), "oebf_patch_bytes": len(r["oebf_patch_payload"].encode()),
            "oebf_files": {"patched": len(s["patch"]), "written": len(s["write"]), "deleted": len(s["delete"])},
            "oebf_command_tokens": T(r["cmd_payload"]) if r.get("commands") else None,
            "oebf_command_ok": r.get("commands_ok"), "oebf_command_problems": r.get("commands_problems"),
            "ifc_payload_tokens": T(r["ifc_payload"]), "ifc_payload_bytes": len(r["ifc_payload"].encode()),
            "ifc_lines": {"changed": len(r["ifc"]["changed_lines"]), "added": len(r["ifc"]["added_lines"]), "deleted": len(r["ifc"]["deleted_lines"]),
                          "cascade_ignored": r["ifc"]["cascade_lines"]},
            "ifc_deleted_lines_if_shown_tokens": T(r["ifc_delete_lines_text"]),
            "oebf_patch_payload": r["oebf_patch_payload"][:1500], "oebf_command_payload": r.get("cmd_payload"),
            "ifc_payload_preview": r["ifc_payload"][:1500]})
    return out


# ---------------------------------------------------------------- measured LLM output tokens

def llm_outputs():
    base = ROOT / "ifc-tools/bench/results"
    suites = {"terraced-house (combined-20261120)": base / "combined-20261120.jsonl",
              "nmb (20261121T034307Z-rescored)": base / "20261121T034307Z-rescored.jsonl"}
    out = {}
    for name, f in suites.items():
        recs = [json.loads(l) for l in f.read_text().splitlines() if l.strip()]
        agg = {}
        for r in recs:
            key = (r["model"], r["format"], r["task"])
            turns = r.get("turns", [])
            first = (turns[0].get("usage") or {}).get("output_tokens") or 0 if turns else 0
            total = sum((t.get("usage") or {}).get("output_tokens") or 0 for t in turns)
            agg.setdefault(key, []).append((first, total, bool((r.get("final") or {}).get("success"))))
        rows = {}
        for (m, fm, t), v in sorted(agg.items()):
            rows.setdefault(f"{m} | {fm}", {})[t] = {"n": len(v), "mean_first_turn_output_tokens": round(sum(x[0] for x in v) / len(v), 1),
                                                    "mean_total_output_tokens": round(sum(x[1] for x in v) / len(v), 1),
                                                    "final_success": f"{sum(x[2] for x in v)}/{len(v)}"}
        summ = {}
        for k, tasks in rows.items():
            summ[k] = {"mean_first_turn": round(sum(x["mean_first_turn_output_tokens"] for x in tasks.values()) / len(tasks), 1),
                       "mean_total": round(sum(x["mean_total_output_tokens"] for x in tasks.values()) / len(tasks), 1)}
        out[name] = {"per_task": rows, "mean_over_tasks": summ}
    return out


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    res = {"method": "claude -p --model haiku, net of one-character baseline; cached by sha256", "verify": verify()}
    print(res["verify"])
    res["whole_models"] = whole_models()
    print("whole models done")
    res["create_costs_terraced_house"] = create_costs()
    print("create done")
    res["edits_nmb_two_storey"] = edits()
    print("edits done")
    res["llm_output_tokens"] = llm_outputs()
    (OUT / "tokens.json").write_text(json.dumps(res, indent=1, ensure_ascii=False))
    write_md(res)


def write_md(res):
    L = ["# Token counts: OEBF and IFC", "",
         "Measured with Claude tokenisation via headless `claude -p --model haiku` (net of a one-character baseline). "
         "Generated by `ifc-tools/bench/compare/tokens.py`; raw data in `tokens.json`.", "",
         f"Method check: baseline {res['verify']['baseline_tokens_one_char_prompt']} tokens; x40 = {res['verify']['text_x40']}, x80 = {res['verify']['text_x80']} "
         f"(ratio {res['verify']['ratio_80_over_40']}), x160 = {res['verify']['text_x160']} (ratio {res['verify']['ratio_160_over_40']}; ideal 2 and 4).", "",
         "## Whole model", "",
         "| Model | OEBF entity JSON | SVG | Guide | Other | OEBF total | OEBF total less guide and schema copies | IFC | IFC elements | OEBF tok/element (less guide, schemas) | IFC tok/element |",
         "|---|---|---|---|---|---|---|---|---|---|---|"]
    for n, r in res["whole_models"].items():
        o = r.get("oebf")
        ic = r["ifc_counts"]
        if o:
            L.append(f"| {n} | {o['entity_json']['tokens']:,} | {o['profile_svg']['tokens']:,} | {o['guide_md']['tokens']:,} | {o['other']['tokens']:,} | {o['total']['tokens']:,} | {o['total_without_guide_and_schema_copies']:,} | {r['ifc']['tokens']:,} | {ic['building_elements']} (+{ic['openings']} openings) | {o['tokens_per_building_element']} | {r['ifc']['tokens_per_building_element']} |")
        else:
            L.append(f"| {n} | | | | | | | {r['ifc']['tokens']:,} | {ic['building_elements']} (+{ic['openings']} openings) | | {r['ifc']['tokens_per_building_element']} |")
    c = res["create_costs_terraced_house"]
    L += ["", "## Create cost (terraced-house example)", "", "| Item | OEBF tokens | OEBF files | IFC lines | IFC tokens |", "|---|---|---|---|---|"]
    for r in c["rows"]:
        L.append(f"| {r['item']} | {r['oebf_tokens']} | {', '.join(f'{k} {v}' for k, v in r['oebf_parts'].items())} | {r['ifc_lines']} | {r['ifc_tokens']} |")
    w = next(r for r in c["rows"] if r["item"] == "wall")
    L += ["", f"IFC wall excluding material build-up: {w['ifc_tokens_excluding_material_buildup']} tokens. IFC wall by category: {w['ifc_tokens_by_category']}.",
          f"Shared IFC context (not charged to an element): {c['shared_context']['lines']} lines, {c['shared_context']['tokens']} tokens.", ""]
    L += ["## Edit cost (nmb-two-storey)", "", "| Edit | OEBF JSON Patch tokens | OEBF command tokens | IFC tokens (add/replace/delete ids) | IFC changed/added/deleted lines | validator |", "|---|---|---|---|---|---|"]
    for e in res["edits_nmb_two_storey"]:
        cmd = "n/a" if e["oebf_command_tokens"] is None else (f"{e['oebf_command_tokens']}" + ("" if e["oebf_command_ok"] else " (rejected)"))
        il = e["ifc_lines"]
        L.append(f"| {e['edit']} | {e['oebf_patch_tokens']} | {cmd} | {e['ifc_payload_tokens']} | {il['changed']}/{il['added']}/{il['deleted']} | {'ok' if not e['new_validation_problems'] else 'new problems'} |")
    L += ["", "## Measured LLM output tokens (existing benchmark)", ""]
    for s, d in res["llm_output_tokens"].items():
        L += [f"### {s}", "", "| Model | format | mean first-turn output | mean total output (all turns) |", "|---|---|---|---|"]
        for k, v in d["mean_over_tasks"].items():
            m, f = k.split(" | ")
            L.append(f"| {m} | {f} | {v['mean_first_turn']} | {v['mean_total']} |")
        L.append("")
    (OUT / "tokens.md").write_text("\n".join(L) + "\n")


if __name__ == "__main__":
    main()
