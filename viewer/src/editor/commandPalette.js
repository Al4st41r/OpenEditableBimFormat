/**
 * commandPalette.js — The AI command palette (Ctrl+K): type an instruction, watch the agent read and stage edits,
 * read the diff of every file it wrote, then confirm or reject.
 *
 * The palette owns only its dialog. The editor supplies:
 *   prepare({ focusPaths }) → { system, tokens, store, execute }   a staging store over the bundle and the tool runner
 *   commit(changes)                                               write the confirmed changes as one undo step
 * Nothing reaches the bundle until Confirm. Escape cancels a running instruction; pressed again, it closes the palette
 * and drops what was staged. Several instructions in one palette session build on each other's staged edits.
 */

import { AI_TOOLS } from './aiTools.js';
import { runAgent, createClient, isCancel, describeError, AI_MODELS, DEFAULT_MODEL, API_KEY_STORAGE, MODEL_STORAGE } from './aiAgent.js';
import { unifiedDiff, diffStats } from './aiDiff.js';
import { summariseStaged } from '../diff/bundleDiff.js';

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* optional */ } },
};

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

/** What a change does to a file, for its heading. Pure. */
export function changeKind({ before, after }) {
  return before === null ? 'new' : after === null ? 'deleted' : 'changed';
}

/**
 * The "Warnings it introduces" section of a write tool's result (aiTools.js warningNote), as one line of at most
 * four problems, or '' when there is none.
 */
export function introducedWarnings(content) {
  const at = content.indexOf('\nWarnings it introduces (');
  if (at < 0) return '';
  const lines = content.slice(at + 1).split('\n');
  const items = lines.slice(1).filter((l) => l.trim());
  const more = items.length > 4 ? ` (and ${items.length - 4} more)` : '';
  return `${lines[0]} ${items.slice(0, 4).join(' ')}${more}`.trim();
}

/**
 * @param {object} o
 * @param {HTMLDialogElement} o.dialog
 * @param {(opts: { focusPaths: string[] }) => Promise<{ system: string, tokens: number, store: object, execute: Function }>} o.prepare
 * @param {(changes: { path: string, before: string|null, after: string|null }[]) => Promise<void>} o.commit
 * @param {() => boolean} [o.canOpen] - false when no bundle is open
 */
export function createCommandPalette({ dialog, prepare, commit, canOpen = () => true }) {
  let session = null;        // { system, tokens, store, execute, messages }
  let focus = { paths: [], label: '' };
  let controller = null;     // the running instruction
  let staged = 0;            // files staged, as last shown

  // ── markup ──
  const keyInput = el('input', { type: 'password', placeholder: 'sk-ant-…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Claude API key' });
  const modelSelect = el('select', { 'aria-label': 'Model' }, ...AI_MODELS.map((m) => el('option', { value: m.id, text: m.label })));
  const settings = el('div', { class: 'ai-settings' },
    el('label', {}, 'API key ', keyInput),
    el('label', {}, 'Model ', modelSelect),
    el('p', { class: 'ai-note', text: 'The key is your own and is kept in this browser (localStorage) only. Requests go straight from this page to api.anthropic.com and are billed to your account.' }),
  );
  const settingsBtn = el('button', { type: 'button', class: 'ai-link', text: 'Settings', onclick: () => settings.classList.toggle('hidden') });
  const focusLine = el('div', { class: 'ai-focus' });
  const promptInput = el('textarea', { rows: '2', placeholder: 'Describe the change, eg "make the south wall 3.2 m high"', 'aria-label': 'Instruction' });
  const runBtn = el('button', { type: 'button', class: 'ai-primary', text: 'Run' });
  const log = el('div', { class: 'ai-log', 'aria-live': 'polite' });
  const diffs = el('div', { class: 'ai-diffs' });
  const confirmBtn = el('button', { type: 'button', class: 'ai-primary', text: 'Confirm' });
  const rejectBtn = el('button', { type: 'button', text: 'Reject' });
  const closeBtn = el('button', { type: 'button', text: 'Close' });
  const tokensNote = el('span', { class: 'ai-note' });
  const actions = el('div', { class: 'ai-actions' }, tokensNote, el('span', { class: 'ai-spacer' }), rejectBtn, confirmBtn, closeBtn);
  dialog.replaceChildren(
    el('div', { class: 'ai-head' }, el('h3', { text: 'Edit with AI' }), el('span', { class: 'ai-spacer' }), settingsBtn),
    settings, focusLine,
    el('div', { class: 'ai-prompt' }, promptInput, runBtn),
    log, diffs, actions,
    el('p', { class: 'ai-note', text: 'Enter runs, Shift+Enter starts a new line. Esc cancels. Nothing is saved until you confirm; one Ctrl+Z undoes the whole AI edit.' }),
  );

  keyInput.value = store.get(API_KEY_STORAGE) ?? '';
  modelSelect.value = AI_MODELS.some((m) => m.id === store.get(MODEL_STORAGE)) ? store.get(MODEL_STORAGE) : DEFAULT_MODEL;
  keyInput.addEventListener('change', () => store.set(API_KEY_STORAGE, keyInput.value.trim()));
  modelSelect.addEventListener('change', () => store.set(MODEL_STORAGE, modelSelect.value));

  // ── log ──
  let textLine = null;
  const addLine = (cls, text) => { const l = el('div', { class: cls, text }); log.append(l); log.scrollTop = log.scrollHeight; textLine = null; return l; };
  const appendText = (delta) => {
    if (!textLine) { textLine = el('div', { class: 'ai-text' }); log.append(textLine); }
    textLine.textContent += delta;
    log.scrollTop = log.scrollHeight;
  };

  // ── diffs ──
  async function renderDiffs() {
    const changes = session ? await session.store.changes() : [];
    staged = changes.length;
    diffs.replaceChildren();
    // the edits in model terms (entities, geometry, field counts), above the per-file diffs
    let summary = [];
    try { summary = summariseStaged(changes); } catch { /* the per-file diffs still show */ }
    if (summary.length) {
      const list = el('ul', { class: 'ai-summary' });
      for (const line of summary) list.append(el('li', { class: `ai-sum-${{ '+': 'add', '-': 'del', '~': 'chg' }[line[0]]}`, text: line }));
      diffs.append(list);
    }
    for (const c of changes) {
      const lines = unifiedDiff(c.before, c.after);
      const { added, removed } = diffStats(lines);
      const pre = el('pre', { class: 'ai-diff' });
      for (const l of lines) {
        const cls = l.kind === '+' ? 'add' : l.kind === '-' ? 'del' : l.kind === '@' ? 'hunk' : 'ctx';
        pre.append(el('span', { class: cls, text: `${l.kind === '@' ? '' : l.kind}${l.text}\n` }));
      }
      diffs.append(el('details', { open: changes.length <= 4 },
        el('summary', {}, el('code', { text: c.path }), ` ${changeKind(c)} `, el('span', { class: 'add', text: `+${added}` }), ' ', el('span', { class: 'del', text: `−${removed}` })),
        pre));
    }
    confirmBtn.textContent = changes.length ? `Confirm ${changes.length} file${changes.length === 1 ? '' : 's'}` : 'Confirm';
    syncButtons();
  }

  function syncButtons() {
    const running = !!controller;
    runBtn.textContent = running ? 'Cancel' : 'Run';
    confirmBtn.disabled = running || staged === 0;
    rejectBtn.disabled = running || staged === 0;
    promptInput.disabled = running;
  }

  function reset() {
    session = null;
    staged = 0;
    log.replaceChildren();
    diffs.replaceChildren();
    tokensNote.textContent = '';
    textLine = null;
    syncButtons();
  }

  // ── run ──
  async function run() {
    if (controller) { controller.abort(); return; }
    const prompt = promptInput.value.trim();
    if (!prompt) return;
    const apiKey = keyInput.value.trim();
    if (!apiKey) { settings.classList.remove('hidden'); keyInput.focus(); addLine('ai-error', 'Enter your Claude API key first.'); return; }
    store.set(API_KEY_STORAGE, apiKey);
    controller = new AbortController();
    syncButtons();
    addLine('ai-user', prompt);
    promptInput.value = '';
    const status = addLine('ai-status', 'Reading the bundle');
    try {
      if (!session) {
        session = { ...(await prepare({ focusPaths: focus.paths })), messages: [] };
        tokensNote.textContent = `Context about ${session.tokens.toLocaleString()} tokens`;
      }
      const result = await runAgent({
        client: createClient(apiKey),
        model: modelSelect.value,
        system: session.system,
        tools: AI_TOOLS,
        messages: session.messages,
        prompt,
        execute: session.execute,
        signal: controller.signal,
        onStatus: (s) => { status.textContent = `${s}…`; },
        onText: appendText,
        onToolStart: ({ label }) => { addLine('ai-tool', `${label}…`); },
        onToolDone: ({ name, isError, label, content }) => {
          if (isError) addLine('ai-tool ai-error', `${label}: ${content.split('\n').slice(0, 4).join(' ')}`);
          else if (name === 'write_entity' || name === 'delete_entity' || name === 'apply') {
            // warnings (eg a design rule: a membrane that stops at a junction) do not block a change; show them
            const warnings = introducedWarnings(content);
            if (warnings) addLine('ai-tool ai-warning', `${label}: ${warnings}`);
            renderDiffs();
          }
        },
      });
      status.remove();
      if (result.stopReason === 'refusal') addLine('ai-error', 'The model declined this instruction.');
      if (!(await session.store.hasChanges())) addLine('ai-status', 'No files were changed.');
    } catch (err) {
      status.remove();
      if (isCancel(err)) addLine('ai-status', 'Cancelled. Staged edits are kept until you confirm or reject them.');
      else addLine('ai-error', describeError(err));
      // a failed prepare leaves no session to build on
      if (session && !session.messages.length) session = null;
    } finally {
      controller = null;
      await renderDiffs().catch(() => {});
      promptInput.focus();
    }
  }

  runBtn.addEventListener('click', run);
  promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); run(); }
  });

  confirmBtn.addEventListener('click', async () => {
    const changes = session ? await session.store.changes() : [];
    if (!changes.length) return;
    confirmBtn.disabled = true;
    try {
      await commit(changes);
      dialog.close();
      reset();
    } catch (err) {
      addLine('ai-error', `The edit was not written: ${err.message}`);
      syncButtons();
    }
  });

  rejectBtn.addEventListener('click', () => {
    reset();
    addLine('ai-status', 'Staged edits rejected. Nothing was written.');
  });

  const close = () => { controller?.abort(); dialog.close(); reset(); };
  closeBtn.addEventListener('click', close);
  // Escape: cancel a running instruction first; otherwise close and drop what was staged
  dialog.addEventListener('cancel', (e) => {
    if (controller) { e.preventDefault(); controller.abort(); return; }
    reset();
  });

  return {
    /**
     * Open the palette, optionally focused on some entities (their files go into the context).
     * @param {{ paths?: string[], label?: string }} [f]
     */
    open(f = {}) {
      if (!canOpen()) return false;
      const paths = f.paths ?? [];
      const sameFocus = paths.join('|') === focus.paths.join('|');
      if (!sameFocus && !controller) reset();   // a new focus is a new context
      focus = { paths, label: f.label ?? '' };
      focusLine.replaceChildren(...(paths.length
        ? [el('span', { text: 'Focused on ' }), el('code', { text: focus.label || paths[0] }), el('span', { class: 'ai-note', text: ` (${paths.length} file${paths.length === 1 ? '' : 's'} in context)` })]
        : []));
      settings.classList.toggle('hidden', !!keyInput.value);
      if (!dialog.open) dialog.showModal();
      syncButtons();
      promptInput.focus();
      return true;
    },
    isOpen: () => dialog.open,
  };
}
