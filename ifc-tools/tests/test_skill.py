"""
test_skill.py — the OEBF Agent Skill, llms.txt and the Claude Code plugin files are
generated from spec/OEBF-GUIDE-template.md by scripts/build-skill.mjs. They must stay
current, follow the Agent Skills rules, cover the whole guide, and link only to files
that exist.
"""

import json
import pathlib
import re
import shutil
import subprocess

import jsonschema
import pytest

REPO = pathlib.Path(__file__).parent.parent.parent
TEMPLATE = REPO / "spec" / "OEBF-GUIDE-template.md"
SCHEMA_DIR = REPO / "spec" / "schema"
SKILL_DIR = REPO / "skills" / "oebf"
SKILL = SKILL_DIR / "SKILL.md"
REFS = SKILL_DIR / "references"
LLMS = REPO / "llms.txt"
LLMS_VIEWER = REPO / "viewer" / "public" / "llms.txt"
PLUGIN = REPO / ".claude-plugin" / "plugin.json"
MARKETPLACE = REPO / ".claude-plugin" / "marketplace.json"

SCHEMAS = {s["$id"]: s for s in (json.loads(f.read_text()) for f in SCHEMA_DIR.glob("*.schema.json"))}
GH = "Al4st41r/OpenEditableBimFormat"


def skill_text():
    return SKILL.read_text()


def ref_files():
    return sorted(REFS.glob("*.md"))


def frontmatter(text):
    lines = text.splitlines()
    assert lines[0] == "---", "SKILL.md does not start with ---"
    end = lines.index("---", 1)
    fields = {}
    for line in lines[1:end]:
        key, _, value = line.partition(":")
        fields[key.strip()] = value.strip()
    return fields


def guide_sections():
    parts = re.split(r"^## ", TEMPLATE.read_text(), flags=re.M)[1:]
    out = []
    for p in parts:
        heading, _, body = p.partition("\n")
        out.append((heading.strip(), body))
    return out


def test_generated_files_are_current():
    if shutil.which("node") is None:
        pytest.skip("node is not on PATH")
    r = subprocess.run(["node", "scripts/build-skill.mjs", "--check"], cwd=REPO, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr + r.stdout


def test_skill_frontmatter():
    fields = frontmatter(skill_text())
    assert fields["name"] == "oebf" == SKILL_DIR.name
    assert fields["license"] == "CC-BY-4.0"
    description = json.loads(fields["description"])
    assert description.strip()
    assert len(description) <= 1024


def _spec_attribution():
    m = re.search(r'Attribution for the specification text: (".*?")', (REPO / "spec" / "LICENSE.md").read_text())
    assert m is not None
    return m.group(1)


def test_generated_files_state_their_licence():
    """Every generated skill file and llms.txt carries the CC BY 4.0 SPDX identifier and attribution (#365)."""
    attribution = _spec_attribution()
    for path in [SKILL, *ref_files(), LLMS]:
        head = path.read_text().split("\n## ", 1)[0]
        assert "SPDX-License-Identifier: CC-BY-4.0" in head, f"{path.relative_to(REPO)} missing SPDX licence line"
        assert attribution in head, f"{path.relative_to(REPO)} missing attribution line"


def test_skill_is_under_500_lines():
    assert len(skill_text().splitlines()) < 500


def test_skill_links_to_existing_references():
    for name in set(re.findall(r"\(references/([^)\s]+)\)", skill_text())):
        assert (REFS / name).is_file(), f"SKILL.md links to missing references/{name}"


def test_every_reference_is_linked_from_skill():
    text = skill_text()
    for f in ref_files():
        assert f"(references/{f.name})" in text, f"{f.name} is not linked from SKILL.md"


def test_every_guide_section_is_in_the_skill_or_a_reference():
    haystack = skill_text() + "\n".join(f.read_text() for f in ref_files())
    for heading, body in guide_sections():
        if heading == "Entity quick reference":
            continue
        first = next((l for l in body.splitlines() if l.strip()), None)
        assert first is not None, f"guide section {heading} is empty"
        assert first in haystack, f"first line of guide section '{heading}' is missing from the skill"


@pytest.mark.parametrize("entity", ["Path", "Profile", "Element", "Object", "Opening", "Junction", "Array", "Symbol", "Group", "Material", "Grid", "Detail"])
def test_skill_lists_every_entity_type(entity):
    assert f"| {entity} |" in skill_text()


def test_reference_examples_validate():
    checked = 0
    for f in ref_files():
        for m in re.finditer(r"```json\n(.*?)```", f.read_text(), re.S):
            try:
                d = json.loads(m.group(1))
            except json.JSONDecodeError:
                continue
            sid = d.get("$schema", "") if isinstance(d, dict) else ""
            if not sid.startswith("https://al4st41r.github.io/OpenEditableBimFormat/schema/"):
                continue
            assert sid in SCHEMAS, f"{f.name} uses unknown schema {sid}"
            try:
                jsonschema.validate(d, SCHEMAS[sid])
            except jsonschema.ValidationError as e:
                pytest.fail(f"{f.name}: example {d.get('id')} ({sid}) is invalid: {e.message}")
            checked += 1
    assert checked >= 8


def test_llms_txt_shape():
    text = LLMS.read_text()
    lines = text.splitlines()
    assert lines[0].startswith("# ")
    assert any(l.startswith("> ") for l in lines)


def test_llms_txt_copies_are_identical():
    assert LLMS.read_text() == LLMS_VIEWER.read_text()


def test_llms_txt_repo_links_exist():
    text = LLMS.read_text()
    pattern = rf"https://(?:raw\.githubusercontent\.com/{GH}/main|github\.com/{GH}/tree/main)/([^)\s]+)"
    paths = re.findall(pattern, text)
    assert paths, "llms.txt links to no repository files"
    for p in paths:
        assert (REPO / p).exists(), f"llms.txt links to missing path {p}"


def test_llms_txt_lists_every_reference():
    text = LLMS.read_text()
    for f in ref_files():
        assert f"skills/oebf/references/{f.name}" in text, f"llms.txt does not list {f.name}"


def test_plugin_json():
    plugin = json.loads(PLUGIN.read_text())
    assert plugin["name"] == "oebf"
    skills = (REPO / plugin["skills"]).resolve()
    assert skills.is_dir()
    assert (skills / "oebf" / "SKILL.md").is_file()


def test_marketplace_json():
    market = json.loads(MARKETPLACE.read_text())
    entry = next((p for p in market["plugins"] if p["name"] == "oebf"), None)
    assert entry is not None
    assert entry["source"] == "./"
