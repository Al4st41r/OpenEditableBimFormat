/**
 * spaceTool.js — The Space tool (#302): click a seed point on the construction plane of the active storey and a space
 * is placed there. Its boundary is then traced round the seed from the walls of the storey.
 *
 * The shared drawing interaction (raycast to the construction plane, smart cursor, typed coordinates x1000y2000) with
 * one point per commit. The tool stays on after a click, so several rooms can be placed in a row; Esc cancels.
 */

import { DrawingTool } from './drawingTool.js';

export class SpaceTool extends DrawingTool {
  _onClick(e) {
    if (e.detail >= 2) return;
    const pos = this._getWorldPos(e);
    if (pos) this._place(pos);
  }

  _onDblClick() { /* one point per space: nothing to finish */ }

  _commitCoordInput() {
    super._commitCoordInput();   // a typed point is pushed as the next point
    const pos = this._points.at(-1);
    if (pos) this._place(pos);
  }

  _place(pos) {
    this._points = [];
    this._clearPreview();
    this.onCommit?.([pos.clone()]);
  }
}
