# The OEBF Agent Skill and llms.txt

The OEBF guide is packaged as an Agent Skill, so an AI agent can edit a bundle without the user pasting the guide into the chat (#261). The same text is published as `llms.txt` for agents that read the web.

## What the Skill Is

`skills/oebf/SKILL.md` is short. It holds the entity table, the ID rules, the coordinate conventions, how to register a file in `model.json`, and the edit, validate and fix loop. The long sections and the worked examples are in `skills/oebf/references/`. The agent loads a reference only when the task needs it.

```
skills/oebf/
  SKILL.md           # the core: always loaded when the skill applies
  references/
    entity-fields.md # field tables
    commands.md      # the `oebf apply` vocabulary
    validation.md
    ifc.md
    example-*.md     # worked examples
.claude-plugin/
  plugin.json        # Claude Code plugin
  marketplace.json   # makes this repository a plugin marketplace
llms.txt             # index and guide for web-reading agents
```

Everything under `skills/oebf/` and both `llms.txt` files are generated. Do not edit them by hand.

## Installing the Skill

| Route | Command |
|---|---|
| skills.sh | `npx skills add Al4st41r/OpenEditableBimFormat` |
| Claude Code plugin | `/plugin install oebf --marketplace Al4st41r/OpenEditableBimFormat` |
| Manual | Copy `skills/oebf` into `~/.claude/skills/` (all projects) or `.claude/skills/` (one project) |

The skill tells the agent to check its work with `oebf validate`. Outside a clone, run the tool with uvx:

```bash
uvx --from "git+https://github.com/Al4st41r/OpenEditableBimFormat#subdirectory=ifc-tools" oebf validate <bundle>
```

## llms.txt

`llms.txt` in the repository root, and `viewer/public/llms.txt`, are written by the same build. The deployed copy is at `https://architools.drawingtable.net/oebf/llms.txt` after the next viewer build.

## Updating

1. Edit `spec/OEBF-GUIDE-template.md`.
2. Copy it to the example bundles, as now (`example/terraced-house.oebf/OEBF-GUIDE.md` must stay identical).
3. Run `node scripts/build-skill.mjs`.

CI runs `node scripts/build-skill.mjs --check` and fails if the generated files differ.

A new `## ` section in the guide must be added to `CORE` or `REFERENCES` in `scripts/build-skill.mjs`. Until it is, the build stops and names the section. `CORE` sections go into `SKILL.md`. A `REFERENCES` entry gives the file name and a line that says when to load it.

Tests are in `ifc-tools/tests/test_skill.py`.

## Not Yet Done

- Listing on skills.sh.
- Listing on the MCP Registry, for `oebf mcp` (see `docs/mcp.md`).

Both are part of #261.
