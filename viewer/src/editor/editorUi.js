/**
 * editorUi.js — Small pure pieces of the main editor's interface: element names for the tree, and the keyboard
 * shortcuts (one table, used both to act on a key and to fill the help dialog). No DOM.
 */

/**
 * What to call an element in the Elements list. A description is what the author wrote, so it comes first; an element
 * with none (or with only the kind as its description) is named by its kind and its id without the usual prefix.
 *
 * @param {string} id - eg "element-wall-south-gf"
 * @param {string} kind - "Wall", "Slab"
 * @param {string} [description]
 */
export function elementLabel(id, kind, description) {
  const text = (description ?? '').trim();
  if (text && text.toLowerCase() !== kind.toLowerCase()) return text;
  const short = id.replace(/^(element|slab)-/, '').replace(new RegExp(`^${kind.toLowerCase()}-`), '');
  return `${kind} ${short}`;
}

/** Groups of [keys, what it does] for the help dialog. */
export const SHORTCUTS = [
  ['File', [['Ctrl+S', 'Save (writes every unsaved change from both windows)'], ['Ctrl+Z', 'Undo (only the edits made in this window)'], ['Ctrl+Shift+Z or Ctrl+Y', 'Redo']]],
  ['AI', [['Ctrl+K', 'Edit with AI: type an instruction; Claude reads the bundle and stages edits for you to confirm (your own API key)'], ['Right-click an element', 'Edit with AI, with that element in the context'], ['Esc', 'Cancel the running instruction, then close']]],
  ['Tools', [['V', 'Select'], ['E', 'Edit the path of the selected element'], ['W', 'Draw a wall'], ['F', 'Draw a floor'], ['R', 'Place a space (room): click a point inside the room on the active storey; the outline is traced from the walls'], ['Delete', 'Remove the selected space'], ['Ctrl+click', 'Pick several elements or objects, in the view or the scene tree, to make an assembly of them (+ beside Assemblies)'], ['S', 'Snapping on or off'], ['Alt (hold)', 'Suspend snapping'], ['Quantities (toolbar)', 'Volume, mass and A1-A3 carbon by material, read-only; Refresh recomputes with unsaved edits']]],
  ['Drawing', [['Click', 'Place a point'], ['Double-click or Enter', 'Finish'], ['Esc', 'Cancel'], ['Type x1000y2000', 'Place a point by coordinates']]],
  ['View', [['3', '3D view'], ['2', 'Plan view'], ['Drag', 'Orbit (3D) or pan (plan)'], ['Right-drag', 'Pan'], ['Wheel', 'Zoom'], ['Drag a selected free-standing object', 'Move it in plan; drag the handle beside it to turn it (Shift: 15° steps; Alt: no snapping; Esc: put it back)'], ['?', 'This help']]],
  ['Two windows', [['Model editor + Workspace', 'The model editor (editor.html) and the workspace (workspace.html) share one bundle state and show each other\'s edits live before Save'], ['Workspace (toolbar)', 'Opens the workspace on this bundle, or brings it forward on the item it shows. Also reached from Edit profile or Edit detail on a selected wall or junction, a detail in the Details tree, or + beside Details'], ['Edit profile / Edit detail', 'Opens or brings forward the workspace on this bundle with that item selected']]],
];

const PLAIN = { v: 'select', e: 'edit', w: 'wall', f: 'floor', r: 'space', s: 'snap', 3: 'view3d', 2: 'plan', '?': 'help' };

/**
 * The action a key press asks for, or null.
 *
 * @param {{ key: string, ctrlKey?: boolean, metaKey?: boolean, shiftKey?: boolean, altKey?: boolean }} e
 * @param {{ typing?: boolean, drawing?: boolean }} [state] - typing: focus is in a field; drawing: a drawing tool is
 *   active and reads typed coordinates, so plain keys are left to it
 * @returns {'save'|'ai'|'undo'|'redo'|'select'|'edit'|'wall'|'floor'|'space'|'snap'|'view3d'|'plan'|'help'|null}
 */
export function shortcutFor(e, { typing = false, drawing = false } = {}) {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.ctrlKey || e.metaKey) {
    if (key === 's') return 'save';
    if (key === 'k' && !e.shiftKey && !e.altKey) return 'ai';   // the AI command palette, from anywhere
    if (typing) return null;                       // Ctrl+Z in a field undoes the typing, as everywhere
    if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (key === 'y') return 'redo';
    return null;
  }
  if (typing || e.altKey) return null;
  if (key === '?') return 'help';
  if (drawing) return null;
  return PLAIN[key] ?? null;
}

/**
 * Whether the properties panel offers the element profile picker (every non-detail profile) for this kind of entity.
 * A slab does not get it: a slab may name only a slab profile aligned to a face, so it has its own picker, limited to
 * those profiles and with a "none" option (slabProfileFields.js, #249); the general picker could write an invalid
 * field (issue #151).
 *
 * @param {'element'|'slab'|string} kind
 */
export function hasProfilePicker(kind) {
  return kind !== 'slab';
}

/**
 * The options of the profile picker: the bundle's profiles, with the current one selected. An element with no
 * profile, or with one the bundle does not hold, gets a first option saying so, so the picker never claims a profile
 * the element does not have.
 *
 * @param {string[]} ids - the bundle's (non-detail) profile ids
 * @param {string|null|undefined} current - the element's profile_id
 * @returns {{ value: string, label: string, selected: boolean, disabled?: boolean }[]}
 */
export function profileOptions(ids, current) {
  const opts = ids.map((id) => ({ value: id, label: id, selected: id === current }));
  if (!current) return [{ value: '', label: '— none —', selected: true, disabled: true }, ...opts];
  if (!ids.includes(current)) return [{ value: current, label: `${current} (missing)`, selected: true, disabled: true }, ...opts];
  return opts;
}

/**
 * The items of an element's right-click menu in the scene tree (issue #165). Labels only and the action names; the
 * editor wires the actions.
 *
 * @param {{ kind: 'element'|'slab'|string, hasProfile: boolean, hasPath: boolean }} reg
 * @returns {{ label: string, action: 'select'|'editPath'|'editProfile'|'editWithAi'|'copyId' }[]}
 */
export function elementMenuItems({ kind, hasProfile, hasPath }) {
  const items = [{ label: 'Select', action: 'select' }];
  if (hasPath) items.push({ label: kind === 'slab' ? 'Edit boundary' : 'Edit path', action: 'editPath' });
  if (hasProfile && kind !== 'slab') items.push({ label: 'Edit profile', action: 'editProfile' });
  items.push({ label: 'Edit with AI…', action: 'editWithAi' });
  items.push({ label: 'Copy id', action: 'copyId' });
  return items;
}
