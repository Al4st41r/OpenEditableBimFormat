"""The report (#128): tables from a results file, written as Markdown. Counts are given beside rates, since three runs
per cell show large differences only."""

import json
from collections import defaultdict
from pathlib import Path

from . import fixtures as FX
from .tasks import suite_tasks


def load(path):
    return [json.loads(ln) for ln in Path(path).read_text().splitlines() if ln.strip()]


def _tokens(rec):
    t = defaultdict(int)
    for turn in rec["turns"]:
        for k, v in (turn.get("usage") or {}).items():
            t[k] += v or 0
    return t


def summary(recs):
    cells = defaultdict(list)
    for r in recs:
        cells[(r["model"], r["format"])].append(r)
    rows = []
    for (model, fmt), rs in sorted(cells.items()):
        n = len(rs)
        first = sum(1 for r in rs if r["first"]["success"])
        final = sum(1 for r in rs if r["final"]["success"])
        gate = sum(1 for r in rs if r["first"]["gate"])
        mean = sum(r["final"]["score"] or 0 for r in rs) / n
        tok = [_tokens(r) for r in rs]
        out_tok = sum(t["output_tokens"] for t in tok) / n
        in_tok = sum(t["input_tokens"] + t["cache_creation_input_tokens"] + t["cache_read_input_tokens"] for t in tok) / n
        rows.append((model, fmt, n, gate, first, final, mean, in_tok, out_tok))
    return rows


def per_task(recs):
    cells = defaultdict(lambda: [0, 0])
    for r in recs:
        c = cells[(r["task"], r["model"], r["format"])]
        c[0] += 1
        c[1] += 1 if r["final"]["success"] else 0
    return cells


def common(recs):
    """Per model and format, over the tasks that every format in the results ran (BimDown cannot hold three of the ten):
    runs, correct first time, correct after repair, valid first time, mean output tokens, mean seconds. The prompt sizes
    differ by format, so they are given too."""
    formats = {r["format"] for r in recs}
    ran = {f: {r["task"] for r in recs if r["format"] == f} for f in formats}
    ids = set.intersection(*ran.values())
    rows = []
    for model in sorted({r["model"] for r in recs}):
        for fmt in sorted(formats):
            rs = [r for r in recs if r["model"] == model and r["format"] == fmt and r["task"] in ids]
            if not rs:
                continue
            n, tok = len(rs), [_tokens(r) for r in rs]
            rows.append({"model": model, "format": fmt, "n": n,
                         "first": sum(1 for r in rs if r["first"]["success"]), "final": sum(1 for r in rs if r["final"]["success"]),
                         "gate": sum(1 for r in rs if r["first"]["gate"]),
                         "out": sum(t["output_tokens"] for t in tok) / n,
                         "secs": sum(sum(x.get("seconds") or 0 for x in r["turns"]) for r in rs) / n,
                         "prompt": sum(t["input_tokens"] + t["cache_creation_input_tokens"] + t["cache_read_input_tokens"] for t in tok) / n})
    return sorted(ids, key=lambda t: int(t[1:])), rows


def markdown(path) -> str:
    recs = load(path)
    lines = ["# LLM Edit Benchmark: Results", "", f"Source: `{Path(path).name}`, {len(recs)} runs.", "",
             "## Summary", "",
             "| Model | Format | Runs | Valid first time | Correct first time | Correct after repair | Mean score | Input tokens per task | Output tokens per task |",
             "|---|---|---|---|---|---|---|---|---|"]
    for model, fmt, n, gate, first, final, mean, i, o in summary(recs):
        lines.append(f"| {model} | {fmt.upper()} | {n} | {gate}/{n} | {first}/{n} | {final}/{n} | {mean:.2f} | {i:,.0f} | {o:,.0f} |")
    cells = per_task(recs)
    combos = sorted({(m, f) for _, m, f in cells})
    lines += ["", "## Correct After Repair, by Task", "", "| Task | " + " | ".join(f"{m} {f.upper()}" for m, f in combos) + " |",
              "|---|" + "---|" * len(combos)]
    FX.use(recs[0].get("suite", "terraced-house"))
    for t in suite_tasks():
        row = [f"{c[1]}/{c[0]}" if (c := cells.get((t.id, m, f))) else "-" for m, f in combos]
        lines.append(f"| {t.id} {t.kind} | " + " | ".join(row) + " |")
    if len({r["format"] for r in recs}) > 2 and "bimdown" in {r["format"] for r in recs}:
        ids, rows = common(recs)
        lines += ["", f"## Tasks Every Format Ran ({', '.join(ids)})", "",
                  "| Model | Format | Runs | Valid first time | Correct first time | Correct after repair | Output tokens per task | Seconds per task | Prompt tokens per task |",
                  "|---|---|---|---|---|---|---|---|---|"]
        lines += [f"| {r['model']} | {r['format'].upper()} | {r['n']} | {r['gate']}/{r['n']} | {r['first']}/{r['n']} | {r['final']}/{r['n']} "
                  f"| {r['out']:,.0f} | {r['secs']:.1f} | {r['prompt']:,.0f} |" for r in rows]
    lines += ["", "## Failures", ""]
    for r in recs:
        if r["final"]["success"]:
            continue
        last = r["turns"][-1].get("result") or {}
        why = last.get("problems") or [c["label"] for c in last.get("checks", []) if not c["ok"]] + last.get("changed", [])
        short = [" ".join(str(w).split())[:160] for w in why[:4]]
        short = [f"`{s}`" if any(c in s for c in "$#*_") else s for s in short]   # IFC text: keep it literal
        more = f" (and {len(why) - 4} more)" if len(why) > 4 else ""
        lines.append(f"- {r['model']} {r['format'].upper()} {r['task']} run {r.get('run')}: " + "; ".join(short) + more)
    return "\n".join(lines) + "\n"
