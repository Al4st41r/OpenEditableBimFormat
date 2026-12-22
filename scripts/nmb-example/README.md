# NMB two-storey example generator

Builds `example/nmb-two-storey.oebf` from the New Model Building Details v1.0 (Waugh Thistleton Architects, 2023).

**Do not run this over the committed bundle.** Since it was first written, the bundle has been edited directly, and the generator does not reproduce it: a run would remove those edits. To take a change from the generator, run it on a scratch folder (with `example/terraced-house.oebf/schema` and `OEBF-GUIDE.md` copied into it) and copy across only the parts that changed.

Run from the repository root (standard library only):

```
python3 scripts/nmb-example/gen_nmb.py .
cd ifc-tools && uv run oebf validate ../example/nmb-two-storey.oebf
```

- `gen_nmb.py` writes the model: grid, walls, upstands, columns, slabs, openings and junctions. It deletes and recreates the bundle folder.
- `nmb_details.py` holds the extra materials, the wall, floor and roof types, and the 31 details traced from the drawings.

The plan is in `docs/plans/2026-10-20-nmb-detail-coverage.md`.
