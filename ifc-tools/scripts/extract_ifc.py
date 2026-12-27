"""Cut a small IFC file out of a large one, keeping the original STEP lines.

Usage:  python -I extract_ifc.py INPUT.ifc OUTPUT.ifc GLOBALID [GLOBALID ...]

The listed products are kept with everything they reference, the project, and
the relationships that point at them. This works on the text, not through an
IFC library, so the authoring tool's own writing survives: the header and every
kept record are copied as they stand, except that a relationship's (or layer's)
list of objects is cut down to the objects that are kept.

Openings of a kept host are kept; a door or window is kept only if listed.
Anything else wanted (parts of an assembly, for example) must be listed too.
Relationships not named in RELATIONS below are dropped.
"""

import re
import sys

# Strings and comments are matched so that a ';', '#' or ',' inside them is skipped.
_QUOTED = r"'(?:[^']|'')*'|/\*.*?\*/"
_END = re.compile(_QUOTED + r"|(;)", re.S)
_REF = re.compile(_QUOTED + r"|#(\d+)", re.S)
_SEP = re.compile(_QUOTED + r"|([(),])", re.S)
_RECORD = re.compile(r"#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(", re.S)

# type -> (index of the list to trim, index of the single other end)
RELATIONS = {
    "IFCRELDEFINESBYPROPERTIES": (4, 5),
    "IFCRELDEFINESBYTYPE": (4, 5),
    "IFCRELASSOCIATESMATERIAL": (4, 5),
    "IFCRELASSOCIATESCLASSIFICATION": (4, 5),
    "IFCRELASSOCIATESDOCUMENT": (4, 5),
    "IFCRELCONTAINEDINSPATIALSTRUCTURE": (4, 5),
    "IFCRELAGGREGATES": (5, 4),
}


def refs(text):
    return [int(m[1]) for m in _REF.finditer(text) if m[1]]


def arg_spans(record):
    """(start, end) of each top-level argument of a record."""
    spans, depth, start = [], 0, 0
    for m in _SEP.finditer(record):
        c = m[1]
        if c == "(":
            depth += 1
            if depth == 1:
                start = m.end()
        elif c == ")":
            depth -= 1
            if depth == 0:
                return spans + [(start, m.start())]
        elif c == "," and depth == 1:
            spans.append((start, m.start()))
            start = m.end()
    raise ValueError(f"unbalanced record: {record[:80]}")


def read(path):
    """Return (header, {id: (type, record)}, footer), all as original text."""
    # latin-1 maps every byte to one character, so bytes are written back unchanged.
    with open(path, encoding="latin-1", newline="") as fh:
        text = fh.read()
    start = re.search(r"\bDATA\s*;[ \t]*\r?\n?", text).end()
    records, pos = {}, start
    for m in _END.finditer(text, start):
        if not m[1]:
            continue
        record = text[pos:m.end()].lstrip()
        pos = m.end()
        if record.startswith("ENDSEC"):
            footer = text[m.start() - len("ENDSEC"):]
            return text[:start], records, footer
        head = _RECORD.match(record)
        if not head:
            raise ValueError(f"unreadable record: {record[:80]}")
        records[int(head[1])] = (head[2], record)
    raise ValueError("no ENDSEC after DATA")


def extract(records, global_ids):
    """Return {id: record text} for the chosen products and what they need."""
    by_guid, inverse, project = {}, [], []
    for i, (kind, record) in records.items():
        head = record[record.index("(") + 1:]
        if head.startswith("'"):
            by_guid[head[1:23]] = i
        if kind == "IFCPROJECT":
            project.append(i)
        elif kind in RELATIONS or kind in (
            "IFCRELVOIDSELEMENT", "IFCRELFILLSELEMENT", "IFCSTYLEDITEM",
            "IFCPRESENTATIONLAYERASSIGNMENT", "IFCPRESENTATIONLAYERWITHSTYLE",
            "IFCMATERIALDEFINITIONREPRESENTATION",
        ):
            inverse.append(i)
    missing = [g for g in global_ids if g not in by_guid]
    if missing:
        raise SystemExit(f"GlobalId not found: {', '.join(missing)}")

    kept, out = set(), {}

    def keep(*ids):
        stack = list(ids)
        while stack:
            i = stack.pop()
            if i not in kept:
                kept.add(i)
                stack += refs(records[i][1].split("=", 1)[1])

    def trimmed(i, index, spans):
        record = records[i][1]
        a, b = spans[index]
        items = refs(record[a:b])
        wanted = [x for x in items if x in kept]
        if not wanted:
            return None
        if len(wanted) == len(items):
            return record
        return record[:a] + "(" + ",".join(f"#{x}" for x in wanted) + ")" + record[b:]

    keep(*project, *(by_guid[g] for g in global_ids))
    before = None
    while before != (len(kept), len(out)):
        before = (len(kept), len(out))
        for i in inverse:
            if i in out:
                continue
            kind, record = records[i]
            spans = arg_spans(record)
            args = [record[a:b] for a, b in spans]
            text = None
            if kind == "IFCSTYLEDITEM":
                if set(refs(args[0])) & kept:
                    text = record
            elif kind == "IFCMATERIALDEFINITIONREPRESENTATION":
                if set(refs(args[3])) & kept:
                    text = record
            elif kind == "IFCRELVOIDSELEMENT":
                if set(refs(args[4]) + refs(args[5])) & kept:
                    text = record
            elif kind == "IFCRELFILLSELEMENT":
                if set(refs(args[5])) & kept:
                    text = record
            elif kind.startswith("IFCPRESENTATIONLAYER"):
                text = trimmed(i, 2, spans)
            else:
                many, one = RELATIONS[kind]
                text = trimmed(i, many, spans)
                if text:
                    keep(*refs(args[one]), *refs(args[1]))  # other end, owner history
            if text:
                out[i] = text
                if kind.startswith("IFCPRESENTATIONLAYER"):
                    keep(*(r for n, a in enumerate(args) if n != 2 for r in refs(a)))
                elif kind not in RELATIONS:
                    keep(i)
    # A list may have been trimmed before later passes kept more of its objects.
    for i in list(out):
        kind, record = records[i]
        if kind in RELATIONS:
            out[i] = trimmed(i, RELATIONS[kind][0], arg_spans(record))
        elif kind.startswith("IFCPRESENTATIONLAYER"):
            out[i] = trimmed(i, 2, arg_spans(record))
    for i in kept:
        out.setdefault(i, records[i][1])
    return out


def main(argv):
    if len(argv) < 3:
        raise SystemExit(__doc__)
    source, target, *global_ids = argv
    header, records, footer = read(source)
    out = extract(records, global_ids)
    eol = "\r\n" if "\r\n" in header else "\n"
    with open(target, "w", encoding="latin-1", newline="") as fh:
        fh.write(header + "".join(out[i] + eol for i in sorted(out)) + footer)
    print(f"{len(out)} of {len(records)} records written to {target}")


if __name__ == "__main__":
    main(sys.argv[1:])
