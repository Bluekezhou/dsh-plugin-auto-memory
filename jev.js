// OpenCode's JEV classifier speaks TypeSafe System One, not chat completions.
const BASE = 'https://opencode.ai/inference/v1';
const MODEL = 'jev-1.13-free';
const RECALL_TIMEOUT_MS = 2000;
class JevError extends Error {
  constructor(failure, message, httpStatus) {
    super(message);
    this.failure = failure;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
    if (failure === 'timeout') this.name = 'TimeoutError';
    if (failure === 'aborted') this.name = 'AbortError';
  }
}
// Log only bounded identifiers, never provider paths, credentials, payloads or exceptions.
export function isJevDiagnosticLabel(value, kind) {
  if (typeof value !== 'string' || !value || value.length > (kind === 'model' ? 96 : 253)) return false;
  if (/(?:sk[-_]|gh[pousr]_|github_pat_|glpat-|npm_|xox[baprs]-|(?:AKIA|ASIA)[A-Z0-9]|AIza|eyJ[a-z\d_-]+\.|Bearer|api[-_]?key|token|secret|[a-z\d]{28,})/i.test(value)) return false;
  if (kind === 'model') return /^[a-z\d][a-z\d._:-]*(?:\/[a-z\d][a-z\d._:-]*)?$/i.test(value) && !/\s/.test(value);
  return kind === 'host' && (/^\[[a-f\d:]+\]$/i.test(value) || value.split('.').every(s => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(s))) && !/\s/.test(value);
}
export function jevDiagnostic(error, { baseUrl = BASE, model = MODEL, apiKey } = {}, timeoutMs = RECALL_TIMEOUT_MS) {
  let host;
  try { if (typeof baseUrl === 'string') host = new URL(baseUrl).hostname; } catch { /* omit invalid identity */ }
  const key = typeof apiKey === 'string' ? apiKey.trim().toLowerCase() : '';
  const safe = (value, kind) => isJevDiagnosticLabel(value, kind) && !(key && value.toLowerCase().includes(key)) ? value : undefined;
  const failure = error instanceof JevError ? error.failure : 'unknown';
  return { failure, ...(safe(model,'model') && {model}), ...(safe(host,'host') && {host}), timeoutMs,
    ...(failure === 'http' && Number.isInteger(error.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599 && { httpStatus: error.httpStatus }) };
}
const MAX_CANDIDATES = 360, BATCH_TOKENS = 12000, MAX_RESPONSE = 64 * 1024;
const CRITERIA = {
  true: "Yes: this entry is relevant to the current request: it is a rule, pitfall or procedure to follow, or it explains the subsystem's design, boundaries, rationale or known limitations in a way that helps answer correctly or avoid misunderstanding, even if no action is required now",
  false: 'No: it is unrelated to the current request; sharing surface keywords or the same domain alone does not help answer it correctly or avoid a misunderstanding',
};
const tokens = text => Math.ceil(Buffer.byteLength(text) / 3);

function endpoint(base) {
  const url = new URL(base);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
      url.username || url.password || url.search || url.hash) throw new Error('Invalid JEV base URL');
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/systemone')) url.pathname = url.pathname.replace(/\/$/, '') + '/systemone';
  return url;
}

const tierLabel = { session: 'Session', project: 'Project', system: 'Cross-project' };
function question(row) {
  const origin = row.kind === '模型总结' ? 'model summary, not a user instruction' : 'user rule';
  const label = row.tags?.length ? `${origin} · tags: ${row.tags.join(', ')}` : origin;
  return { type: 'noul', instructions: `${tierLabel[row.scope] ?? 'Workspace'} memory entry [${label}] from workspace memory: 「${Array.from(row.text).slice(0, 400).join('')}」. ` +
    'Would reminding the assistant of this entry right now help it handle user_message correctly or avoid a known mistake?', criteria: CRITERIA };
}

async function classify(url, apiKey, body, signal) {
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal,
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new JevError('http', `JEV HTTP ${response.status}`, response.status);
  }
  if (!response.body) throw new JevError('invalid_response', 'Missing JEV response body');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE) throw new JevError('invalid_response', 'Oversized JEV response');
    chunks.push(chunk);
  }
  let answers;
  try { answers = JSON.parse(Buffer.concat(chunks).toString('utf8')).answers; }
  catch { throw new JevError('invalid_response', 'Malformed JEV response'); }
  return Object.keys(body.questions).map(id => {
    const a = answers?.[id];
    if (a?.type !== 'noul' || !Number.isFinite(a.noul) || a.noul < 0 || a.noul > 1) {
      throw new JevError('invalid_response', 'Invalid JEV probability');
    }
    return { id, p: a.noul };
  });
}

/** Create one deadline for a logical operation (including all recall batches). */
export function jevTransport({ baseUrl = BASE, apiKey, model = MODEL, signal } = {}, timeoutMs = RECALL_TIMEOUT_MS) {
  if (signal?.aborted) throw new JevError('aborted', 'JEV request aborted');
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new JevError('configuration', 'Missing JEV API key');
  if (typeof model !== 'string' || !model.trim()) throw new JevError('configuration', 'Missing JEV model');
  let url;
  try { url = endpoint(baseUrl); } catch { throw new JevError('configuration', 'Invalid JEV base URL'); }
  const timeout = AbortSignal.timeout(timeoutMs);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return async (state, questions) => {
    try {
      const results = await classify(url, apiKey.trim(), { model, state, questions }, bounded);
      bounded.throwIfAborted();
      return results;
    } catch (error) {
      if (bounded.aborted) {
        if (timeout.aborted && bounded.reason === timeout.reason) throw new JevError('timeout', 'JEV request timed out');
        throw new JevError('aborted', 'JEV request aborted');
      }
      if (error instanceof JevError) throw error;
      throw new JevError('network', 'JEV transport failed');
    }
  };
}

/** Classify caller-approved outbound data only. All-or-nothing: never substitute lexical hits. */
export async function recallJev(rows, query, { baseUrl = BASE, apiKey, model = MODEL, signal, adaptive = false, reserve = [], onScores } = {}) {
  signal?.throwIfAborted();
  if (!Array.isArray(rows) || !rows.length || typeof query !== 'string') return [];
  const userMessage = Array.from(query.slice(0, 4000)).slice(0, 2000).join('').trim();
  if (!userMessage) return [];
  const eligible = r => typeof r?.text === 'string' &&
    r.text.length > 0 && r.text.length <= 4096 && Buffer.byteLength(r.text) <= 4096 &&
    (r.tags == null || (Array.isArray(r.tags) && r.tags.length <= 16 && r.tags.every(t =>
      typeof t === 'string' && t.length <= 64 && !/^(?:private|secret|sensitive|隐私|私密|敏感)$/iu.test(t.trim()))));
  const candidates = rows.slice(0, MAX_CANDIDATES).filter(eligible);
  const firstCount = candidates.length;
  if (Array.isArray(reserve)) candidates.push(...reserve.slice(0, MAX_CANDIDATES - firstCount).filter(eligible));
  if (!candidates.length) return [];
  const score = jevTransport({ baseUrl, apiKey, model, signal });
  const state = { user_message: userMessage, session: 'main', today: new Date().toISOString().slice(0, 10) };
  const overhead = tokens(JSON.stringify(state));
  const scored = [];
  let questions = {}, cost = overhead;
  async function flush() {
    scored.push(...await score(state, questions));
    questions = {}; cost = overhead;
  }
  for (const [i, row] of candidates.entries()) {
    if (i === firstCount && i > 0) {
      await flush();
      if (scored.some(entry => entry.p >= 0.6)) break;
    }
    const q = question(row), size = tokens(`${q.instructions} ${CRITERIA.true} ${CRITERIA.false}`) + 40;
    if (cost > overhead && cost + size > BATCH_TOKENS) await flush();
    questions[`e${i}`] = q;
    cost += size;
  }
  if (cost > overhead) await flush();
  signal?.throwIfAborted();
  const hits = [];
  let bytes = 0;
  for (const { id, p } of scored.sort((a, b) => b.p - a.p)) {
    // Extra slots are reserved for strong semantic matches, not longer queries.
    if (p < 0.6 || hits.length >= (adaptive && p >= 0.85 ? 6 : 3)) break;
    const row = candidates[Number(id.slice(1))];
    const size = Buffer.byteLength(row.text);
    if (bytes + size > 4096) continue;
    bytes += size;
    hits.push(row);
  }
  // Publish only a complete classification; skipped reserve rows have no score.
  if (typeof onScores === 'function') {
    onScores(scored.map(({ id, p }) => ({ row: candidates[Number(id.slice(1))], p })));
  }
  return hits;
}
