# Detail game (issue #131)

The player gets every part of a junction detail, shuffled in a tray, and builds the detail on a board. One part (the
anchor) is already in place. When the player checks, the game scores three things:

1. **Location**: each part within a tolerance (default 10 mm) of where the detail puts it.
2. **Order**: the order the parts went onto the board, against each part's `sequence` tag (construction sequence).
3. **Continuity of the air and water barriers**: for each barrier, the touching pairs of parts tagged with it (layer
   tags from #96: material `classification`, overridden by a profile layer's or a region's `tags`). A pair that touches
   in the detail but not on the board is a break.

The page is `viewer/game.html` (`?bundle=<served bundle>&detail=<id>&seed=<n>`). It reads a served bundle over HTTP,
builds the detail with `buildAxoModel`, and turns the cut solids into parts.

## Module contract: `viewer/src/detail-game/detailGame.js` (pure, no DOM, no Three.js)

Coordinates are detail space, metres, y up (as `buildAxoModel` prisms).

- `buildParts(model, ctx)` → `{ parts, bounds, warnings }`
  - `model`: from `buildAxoModel(detail, { profiles })`; `ctx`: `{ materials: Map, profiles: Map, detail }`.
  - Only solids the 2D drawing cuts (`drawRole(prism, model.plane, model.cutHeight) === 'cut'`).
  - One part per member layer (`role` + `layer`: its courses and pieces together) and one per detail region
    (`regionIndex`: its units together).
  - Part: `{ id, label, materialId, kind: 'member'|'region', polygons: Array<Array<{x,y}>>, centroid: {x,y},
    bbox: {minX,minY,maxX,maxY}, area, tags, barriers: string[], sequence: number|null, colour }`.
    `id` is stable (`member:<role>:<layer>` or `region:<index>`); `label` is the material name (else its id), with the
    member role or "region n" when two parts share a material; `tags` from `tagsOf` in `detail-review/overlays.js`;
    `colour` the material's `colour_hex` (fallback grey).
  - Parts ordered by sequence (nulls last), then id.
- `chooseAnchor(parts)` → part id: the lowest sequence among the parts with the largest area in that sequence; with no
  sequence tags, the part with the largest area.
- `shuffle(ids, seed)` → a new array, deterministic for a given integer seed (mulberry32 or similar).
- `polygonsTouch(a, b, eps)` → true when two polygons overlap or come within `eps` (m) of each other.
- `scoreGame(parts, placements, opts)` →
  - `placements`: `{ [partId]: { dx, dy, order } }` — the part sits at its true position moved by (dx, dy); `order` is
    the 1-based turn it was placed in (the anchor has order 0). A part not in `placements` is unplaced.
  - `opts`: `{ tolerance = 0.01, touch = 0.002, anchorId }`.
  - Returns:
    ```
    {
      location: { score, max, wrong: [id], unplaced: [id] },        // anchor not counted
      order:    { score, max, scored: boolean, outOfOrder: [{ a, b }] }, // pairs with seq(a) < seq(b) placed b first
      barriers: { air: { scored, score, max, breaks: [{ a, b }], parts: [id] }, water: { ... } },
      total,    // 0-100, weighted mean of the scored categories: location 50, order 25, barriers 25
      complete, // every part placed
    }
    ```
  - Order: every pair of placed or unplaced sequenced parts with different sequence numbers; correct when both are
    placed and the lower sequence went first. The anchor counts as placed first. `scored` false with fewer than two
    distinct sequence numbers.
  - Barrier b: the parts whose `barriers` include b. Solution edges = pairs that touch (`touch`) at their true
    positions. Each edge scores when both parts are placed and touch on the board. A barrier with one part (no edges)
    has max 1 and scores when that part is within `tolerance`. `scored` false when no part carries the barrier.
    The barriers score is the mean over the scored barriers.

## Page: `viewer/game.html`, `viewer/src/detail-game/game.js`, `viewer/src/detail-game/game.css`

- Header: home link to `launch.html`, title "Detail game", bundle select (terraced-house, nmb-two-storey,
  membrane-trial), detail select, New shuffle, Check, Reveal, Reset.
- Board: SVG, detail space scaled to fit (y flipped). Anchor drawn and locked. Placed parts drawn with material
  colour; drag to move (pointer events), snapping a dragged part's vertex to a vertex of another placed part within
  8 px. Double-click (or the Remove button with a part selected) returns a part to the tray.
- Tray: one tile per unplaced part, a small SVG thumbnail plus the label and its barrier tags. Drag from the tray
  onto the board (or click the tile, then click the board) to place it; it takes the next order number.
- Score panel after Check: total, the three categories with what was wrong, named by part label. Reveal draws the
  solution as a ghost outline.
- `window.__game` exposes `{ parts, placements, place(id, dx, dy), score() }` for e2e tests.
