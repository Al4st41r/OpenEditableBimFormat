/**
 * assemblyTree.js — the assemblies list of the editor's scene tree (#357).
 *
 * Flat rows, depth first, from assemblyModel.assemblyTree. The parts of a closed assembly are not in the DOM:
 * a frame may have 1000 of them.
 */

/**
 * @param {HTMLElement} list - its children are replaced
 * @param {object[]} tree - root nodes of assemblyTree
 * @param {{ labelOf: (id: string, node: object) => string, open: Set<string>, isActive: (id: string) => boolean,
 *   onToggle: (id: string) => void, onSelect: (id: string, node: object, event: Event) => void,
 *   onMenu: (event: Event, id: string, node: object, parentId: string|null) => void, doc?: Document }} options
 */
export function renderAssemblyTree(list, tree, { labelOf, open, isActive, onToggle, onSelect, onMenu, doc = document }) {
  const rows = [];
  const span = (className, textContent) => Object.assign(doc.createElement('span'), { className, textContent });

  const addRow = (node, depth, parentId) => {
    const { id } = node;
    const assembly = node.assembly !== false;   // roots carry no flag
    const expanded = assembly && open.has(id);
    const label = labelOf(id, node);
    const row = doc.createElement('div');
    row.className = isActive(id) ? 'tree-item active' : 'tree-item';
    row.dataset.partId = id;
    if (assembly) row.dataset.assemblyId = id;
    if (parentId !== null) row.dataset.parentId = parentId;
    row.setAttribute('aria-level', String(depth + 1));
    row.style.paddingLeft = `${20 + 14 * depth}px`;
    row.title = `${label}\n${id}`;

    if (assembly) {
      row.setAttribute('aria-expanded', String(expanded));
      const twist = doc.createElement('button');
      Object.assign(twist, { type: 'button', className: 'tree-item-twist', textContent: expanded ? '▾' : '▸',
        title: expanded ? 'Hide parts' : 'Show parts', tabIndex: -1 });
      twist.setAttribute('aria-label', twist.title);
      twist.addEventListener('click', (e) => { e.stopPropagation(); onToggle(id); });
      row.append(twist);
    }
    const name = span('tree-item-name', label);
    name.title = row.title;
    row.append(name);
    if (assembly) row.append(span('tree-item-meta', `(${node.children.length})`));

    row.addEventListener('click', (e) => onSelect(id, node, e));
    row.addEventListener('contextmenu', (e) => onMenu(e, id, node, parentId));
    if (assembly) {
      row.addEventListener('keydown', (e) => {
        if (!(e.key === 'ArrowRight' && !expanded) && !(e.key === 'ArrowLeft' && expanded)) return;
        e.preventDefault();
        onToggle(id);
      });
    }
    rows.push(row);
    if (expanded) for (const child of node.children) addRow(child, depth + 1, id);
  };

  for (const node of tree) addRow(node, 0, null);
  list.replaceChildren(...rows);
}
