import { isSafe } from './engine.js';
import { isEvidenceText } from './evidence.js';

// The gate applies these numbers, so the task states them to the model and a
// rejected structured_output call is told which one it missed. One note is one rule.
export const LIMITS = Object.freeze({ textMin: 4, textMax: 480, tagsMin: 1, tagsMax: 6, tagMax: 32, sourcesMin: 1, sourcesMax: 4, quoteMin: 4, quoteMax: 240 });
export const limitsText = `text: one note of ${LIMITS.textMin}-${LIMITS.textMax} characters, trimmed, describing the rule in words: no runnable commands (such as \`git push\`, \`node --test\`, \`npm run build\`, \`&&\`, \`./script\`), credentials, or private-file references (such as .env or .ssh); tags: ${LIMITS.tagsMin}-${LIMITS.tagsMax}, each 1-${LIMITS.tagMax} characters; sources: ${LIMITS.sourcesMin}-${LIMITS.sourcesMax}, each a literal quote of ${LIMITS.quoteMin}-${LIMITS.quoteMax} characters copied from a row opened in this session; never include scope or scopeSource.`;

const fields = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
const note = s => isSafe(s) && s === s.trim() && s.length >= LIMITS.textMin && s.length <= LIMITS.textMax;
// Why a note fails, in the order a model can act on: shape first, then content.
// isEvidenceText for non-assistant text applies only the safety and private-label
// rules, so the remaining assistant-only difference is the runnable-command filter.
const noteIssue = s => {
  if (typeof s !== 'string' || s !== s.trim() || s.length < LIMITS.textMin || s.length > LIMITS.textMax) return 'length';
  if (!isSafe(s)) return 'credential';
  if (!isEvidenceText('user', s)) return 'private';
  if (!isEvidenceText('assistant', s)) return 'command';
  return undefined;
};
const tagPattern = new RegExp(`^[\\p{L}\\p{M}\\p{N}][\\p{L}\\p{M}\\p{N} _+#.-]{0,${LIMITS.tagMax - 1}}$`, 'u');
const tags = a => Array.isArray(a) && a.length >= LIMITS.tagsMin && a.length <= LIMITS.tagsMax && a.every(s => isSafe(s) && tagPattern.test(s));
const key = s => s.normalize('NFKC').toLowerCase().replace(/[.!。！]+$/u, '').trim();
export const memory = n => n && typeof n.id === 'string' && /^[\w-]{1,64}$/u.test(n.id) && Number.isSafeInteger(n.version) && n.version > 0 && note(n.text) && tags(n.tags);

// What a rejection should tell the model, by check. The structured_output guard
// returns it as the tool error so the same agent corrects and calls again.
const hints = {
  'response-shape': `use only action, text, tags and sources (plus id and expectedVersion for an update); leave other fields out rather than null`,
  'scope-forbidden': 'never include scope or scopeSource; the host decides the scope',
  'note-text': {
    length: `text must be one concise note of ${LIMITS.textMin}-${LIMITS.textMax} characters without leading or trailing spaces, not a list`,
    command: 'text must not contain a runnable command (a shell or tool name followed by arguments such as `git push` or `node --test`, `npm run ...`, `&&`, `||`, `./path`, or an indented code line); describe the step in words, for example "push the tag" instead of the command',
    private: 'text must not mention private or confidential material (.env, .ssh, private/sensitive/confidential labels); state the rule without naming it',
    credential: 'text must not contain a credential, token or key-like value',
  },
  'note-tags': `tags must be ${LIMITS.tagsMin}-${LIMITS.tagsMax} short labels of at most ${LIMITS.tagMax} characters`,
  'sources-count': `cite ${LIMITS.sourcesMin}-${LIMITS.sourcesMax} sources`,
  'update-target-mismatch': 'id and expectedVersion must name a known memory at its current version',
  'source-not-read': {
    shape: 'each source must be exactly an object with id and quote, nothing else',
    unread: 'every source id must be a row returned by read_around in this session; open it with read_around first',
  },
  'quote-unsafe': 'quotes must be plain text',
  'quote-length': `quotes must be ${LIMITS.quoteMin}-${LIMITS.quoteMax} characters`,
  'quote-not-found': 'each quote must be copied character for character from its cited row, including punctuation and spacing',
  'duplicate-not-known': 'a duplicate must name a known memory id',
  'skip-reason': 'skip needs reason no-evidence, non-durable or duplicate',
  'clarify-question': 'clarify needs a non-empty question of at most 240 characters',
};
export const hint = (check, detail) => { const h = hints[check]; return (typeof h === 'string' ? h : h?.[detail]) ?? 'the proposal does not match the required format'; };
// A structured_output call that fails the gate is returned to the same agent as a
// tool error this many times; then the call goes through and the worker reports it.
export const MAX_REJECTIONS = 3;

// Schema validation at the host is structural. This final gate ties every citation
// to the exact content returned by a read tool in this activation. It runs twice
// on purpose: in the child's structured_output guard, where a rejection goes back
// to the same agent as a tool error, and after the child settles, for the verdict.
export function validate(a, { opened, known = [], shown = known, alias = new Map() } = {}) {
  // `check` is the stable journal vocabulary; `detail` only selects the hint for the model.
  const reject = (check, detail) => ({ ok: false, check, ...(detail && { detail }) });
  if (!a || typeof a !== 'object' || Array.isArray(a)) return reject('response-shape');
  if ('scope' in a || 'scopeSource' in a) return reject('scope-forbidden');
  // The output schema is flat, so models often echo text/tags/sources on a skip or
  // clarify. Those extras commit nothing and are dropped; only the decisive fields count.
  if (a.action === 'skip') {
    if (a.reason === 'duplicate') return shown.some(n => n.id === a.id) ? { ok: true, value: { action: 'skip', reason: 'duplicate' } } : reject('duplicate-not-known');
    return ['no-evidence', 'non-durable'].includes(a.reason) ? { ok: true, value: { action: 'skip', reason: a.reason } } : reject('skip-reason');
  }
  if (a.action === 'clarify') return typeof a.question === 'string' && isSafe(a.question) && a.question.trim() && a.question.length <= 240 ? { ok: true, value: { action: 'clarify', question: a.question.trim() } } : reject('clarify-question');
  const update = a.action === 'update';
  if (!update && a.action !== 'save') return reject('response-shape');
  // Structured output fills the flat schema's other fields with null; only the
  // decisive fields count, so null extras are dropped like echoes on a skip.
  a = { ...a };
  for (const k of ['reason', 'question', ...(update ? [] : ['id', 'expectedVersion'])]) if (a[k] === null || a[k] === undefined) delete a[k];
  if (!fields(a, ['action', 'text', 'tags', 'sources', ...(update ? ['id', 'expectedVersion'] : [])])) return reject('response-shape');
  const textIssue = noteIssue(a.text);
  if (textIssue) return reject('note-text', textIssue);
  if (!tags(a.tags)) return reject('note-tags');
  // Extra citations are trimmed, not rejected: the first ones still face every check.
  if (!Array.isArray(a.sources) || a.sources.length < LIMITS.sourcesMin) return reject('sources-count');
  if (update && !shown.some(n => n.id === a.id && n.version === a.expectedVersion)) return reject('update-target-mismatch');
  const ids = new Set(), sources = [];
  for (const ref of a.sources.slice(0, LIMITS.sourcesMax)) {
    if (!fields(ref, ['id', 'quote'])) return reject('source-not-read', 'shape');
    if (!opened.has(ref.id)) return reject('source-not-read', 'unread');
    if (!isSafe(ref.quote)) return reject('quote-unsafe');
    if (ref.quote.trim().length < LIMITS.quoteMin || ref.quote.length > LIMITS.quoteMax) return reject('quote-length');
    if (!opened.get(ref.id).text.includes(ref.quote)) return reject('quote-not-found');
    // Every citation is checked, but a row is cited once: a second quote from an
    // already-cited row adds a pointer, not evidence (the store keys rows, not quotes).
    if (ids.has(ref.id)) continue;
    ids.add(ref.id); sources.push({ id: alias.get(ref.id) ?? ref.id, quote: ref.quote });
  }
  if (known.some(n => memory(n) && key(n.text) === key(a.text))) return { ok: true, value: { action: 'skip', reason: 'duplicate' } };
  return { ok: true, value: { action: a.action, text: a.text, tags: [...new Set(a.tags)], sources, sourceIds: sources.map(r => r.id), ...(update ? { id: a.id, expectedVersion: a.expectedVersion } : {}) } };
}
// Shared with the Dream gate, which applies the same note rules to merged and rewritten text.
export { noteIssue, tags as validTags };
