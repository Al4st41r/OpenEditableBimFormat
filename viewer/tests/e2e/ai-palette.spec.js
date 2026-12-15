/**
 * AI command palette (Ctrl+K) on the demo bundle, with the Claude Messages API mocked: the agent reads a wall, writes
 * it back with a new description, the palette shows the diff, Confirm writes it, and one Ctrl+Z undoes the whole edit.
 * A write that breaks a cross-reference is refused and nothing is staged.
 */
import { test, expect } from '@playwright/test';

test.describe.configure({ timeout: 90_000 });
const RELOAD_MS = 30_000;   // a full reload of the demo bundle after a write or an undo

const WALL = 'element-wall-south-gf';

/** A streamed Messages API reply (server-sent events) holding the given content blocks. */
function sse(blocks, stopReason) {
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  let out = ev('message_start', { message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
      out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
    } else {
      out += ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      out += ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    }
    out += ev('content_block_stop', { index });
  });
  out += ev('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 20 } });
  out += ev('message_stop', {});
  return out;
}

/** Mock the API: `script(body, turn)` returns [blocks, stopReason] for each request. */
async function mockClaude(page, script) {
  const requests = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
    }
    const body = req.postDataJSON();
    requests.push(body);
    const [blocks, stop] = script(body, requests.length - 1);
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' }, body: sse(blocks, stop) });
  });
  return requests;
}

/** The text of the last tool result in a request. */
function lastToolResult(body) {
  const msg = body.messages.at(-1);
  return msg.content.find((b) => b.type === 'tool_result').content;
}

async function openDemo(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('oebf-claude-api-key', 'sk-ant-test'));
  await page.goto('editor.html?demo=1');
  await page.waitForFunction(() => window.__editor?.junctions().length > 0, null, { timeout: 60_000 });
  return errors;
}

test('an AI edit is staged, shown as a diff, written on Confirm and undone by one Ctrl+Z', async ({ page }) => {
  const errors = await openDemo(page);
  const requests = await mockClaude(page, (body, turn) => {
    if (turn === 0) return [[{ type: 'tool_use', id: 'tu_1', name: 'read_entity', input: { path: `elements/${WALL}.json` } }], 'tool_use'];
    if (turn === 1) {
      const wall = JSON.parse(lastToolResult(body));
      return [[{ type: 'tool_use', id: 'tu_2', name: 'write_entity', input: { path: `elements/${WALL}.json`, content: { ...wall, description: 'South wall (AI)' } } }], 'tool_use'];
    }
    return [[{ type: 'text', text: 'Renamed the south wall.' }], 'end_turn'];
  });
  const before = await page.evaluate((id) => window.__editor.adapter().readJson(`elements/${id}.json`), WALL);

  await page.locator(`#elements-list .tree-item[data-element-id="${WALL}"]`).click({ button: 'right' });
  await page.getByText('Edit with AI…', { exact: true }).click();
  const palette = page.locator('#ai-palette');
  await expect(palette).toBeVisible();
  await expect(palette.locator('.ai-focus')).toContainText(WALL);
  await expect(palette.locator('.ai-settings')).toBeHidden();   // a stored key keeps Settings folded

  await palette.locator('textarea').fill('Rename the south wall');
  await palette.locator('textarea').press('Enter');
  await expect(palette.locator('.ai-text')).toHaveText('Renamed the south wall.');
  await expect(palette.locator('.ai-tool').first()).toContainText(`Reading elements/${WALL}.json`);
  await expect(palette.locator('.ai-diffs summary')).toContainText(`elements/${WALL}.json`);
  await expect(palette.locator('pre.ai-diff .add')).toContainText('South wall (AI)');
  // the model-terms summary (#304) above the file diffs: one changed field of the wall
  await expect(palette.locator('.ai-summary li')).toHaveText([`~ Element ${WALL} (1 field)`]);

  // the request: the focused wall is in the system prompt; the model and the tools are as built
  expect(requests[0].model).toBe('claude-opus-5-5');
  expect(requests[0].system[0].text).toContain(`elements/${WALL}.json`);
  expect(requests[0].tools.map((t) => t.name)).toEqual(['list_entities', 'read_entity', 'write_entity', 'delete_entity', 'apply']);

  // nothing is written before Confirm
  expect(await page.evaluate((id) => window.__editor.adapter().readJson(`elements/${id}.json`), WALL)).toEqual(before);
  await palette.getByRole('button', { name: /^Confirm/ }).click();
  // Confirm and the undo each reload the whole bundle before the status changes: allow a reload's time, as the
  // first load does above (the 5 s default failed on the Pi every time and on a busy CI runner sometimes, #297)
  await expect(palette).toBeHidden({ timeout: RELOAD_MS });
  await expect(page.locator('#status-bar')).toContainText('AI edit written', { timeout: RELOAD_MS });
  expect((await page.evaluate((id) => window.__editor.adapter().readJson(`elements/${id}.json`), WALL)).description).toBe('South wall (AI)');

  await page.keyboard.press('Control+z');
  await expect(page.locator('#status-bar')).toContainText('Undone', { timeout: RELOAD_MS });
  expect(await page.evaluate((id) => window.__editor.adapter().readJson(`elements/${id}.json`), WALL)).toEqual(before);
  expect(errors).toEqual([]);
});

test('a write that breaks a cross-reference is refused; Escape closes and nothing is written', async ({ page }) => {
  await openDemo(page);
  let refusal = '';
  await mockClaude(page, (body, turn) => {
    if (turn === 0) return [[{ type: 'tool_use', id: 'tu_1', name: 'read_entity', input: { path: `elements/${WALL}.json` } }], 'tool_use'];
    if (turn === 1) {
      const wall = JSON.parse(lastToolResult(body));
      return [[{ type: 'tool_use', id: 'tu_2', name: 'write_entity', input: { path: `elements/${WALL}.json`, content: { ...wall, profile_id: 'profile-does-not-exist' } } }], 'tool_use'];
    }
    refusal = lastToolResult(body);
    return [[{ type: 'text', text: 'That profile does not exist.' }], 'end_turn'];
  });
  const before = await page.evaluate((id) => window.__editor.adapter().readJson(`elements/${id}.json`), WALL);

  await page.keyboard.press('Control+k');
  const palette = page.locator('#ai-palette');
  await expect(palette).toBeVisible();
  await palette.locator('textarea').fill('Use a missing profile');
  await palette.locator('textarea').press('Enter');
  await expect(palette.locator('.ai-text')).toHaveText('That profile does not exist.');
  expect(refusal).toMatch(/nothing was staged/);
  expect(refusal).toContain('profile-does-not-exist');
  await expect(palette.locator('.ai-diffs details')).toHaveCount(0);
  await expect(palette.getByRole('button', { name: /^Confirm/ })).toBeDisabled();

  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  expect(await page.evaluate((id) => window.__editor.adapter().readJson(`elements/${id}.json`), WALL)).toEqual(before);
});
