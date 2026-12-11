/**
 * aiProblems.js — small helpers on the problem objects of aiValidate.js, free of Vite-only imports so that the tool
 * executor and the MCP server can share them. A problem is { code, path, pointer, message, hint, severity }.
 */

/** Errors block a write; warnings are reported only. A problem with no severity counts as an error. */
export const isError = (p) => p?.severity !== 'warning';

/** One compact line for a problem, eg "- schema  elements/a.json#/path_id: ... (fix: ...)". */
export function formatProblem(p) {
  const where = `${p.path}${p.pointer ? `#${p.pointer}` : ''}`;
  const fix = p.hint ? `fix: ${p.hint}` : '';
  const tag = p.severity === 'warning' ? 'warning; ' : '';
  return `- ${p.code}  ${where}: ${p.message}${fix || tag ? ` (${tag}${fix})` : ''}`;
}

/** An RFC 6901 token: "~" becomes "~0" and "/" becomes "~1". */
export const pointerToken = (t) => String(t).replaceAll('~', '~0').replaceAll('/', '~1');
