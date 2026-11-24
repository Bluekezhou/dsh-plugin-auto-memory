// OpenCode's JEV classifier speaks TypeSafe System One, not chat completions.
const BASE = 'https://opencode.ai/inference/v1';
const MODEL = 'jev-1.13-free';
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

function question(row) {
  const origin = row.kind === '模型总结' ? 'model summary, not a user instruction' : 'user rule';
  const label = row.tags?.length ? `${origin} · tags: ${row.tags.join(', ')}` : origin;
  return { type: 'noul', instructions: `Project memory entry [${label}] from workspace memory: 「${Array.from(row.text).slice(0, 400).join('')}」. ` +
    'Would reminding the assistant of this entry right now help it handle user_message correctly or avoid a known mistake (previous_user_message is context only)?', criteria: CRITERIA };
}

async function classify(url, apiKey, body, signal) {
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal,
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`JEV HTTP ${response.status}`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE) throw new Error('Oversized JEV response');
    chunks.push(chunk);
  }
  let answers;
  try { answers = JSON.parse(Buffer.concat(chunks).toString('utf8')).answers; }
  catch { throw new Error('Malformed JEV response'); }
  return Object.keys(body.questions).map(id => {
    const a = answers?.[id];
    if (a?.type !== 'noul' || !Number.isFinite(a.noul) || a.noul < 0 || a.noul > 1) {
      throw new Error('Invalid JEV probability');
    }
    return { id, p: a.noul };
  });
}

/** Create one deadline for a logical operation (including all recall batches). */
export function jevTransport({ baseUrl = BASE, apiKey, model = MODEL, signal } = {}) {
  signal?.throwIfAborted();
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('Missing JEV API key');
  if (typeof model !== 'string' || !model.trim()) throw new Error('Missing JEV model');
  const url = endpoint(baseUrl), timeout = AbortSignal.timeout(2000);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return async (state, questions) => {
    const results = await classify(url, apiKey.trim(), { model, state, questions }, bounded);
    bounded.throwIfAborted();
    return results;
  };
}

/** Classify caller-approved outbound data only. All-or-nothing: never substitute lexical hits. */
export async function recallJev(rows, query, { baseUrl = BASE, apiKey, model = MODEL, signal } = {}) {
  signal?.throwIfAborted();
  if (!Array.isArray(rows) || !rows.length || typeof query !== 'string') return [];
  const userMessage = Array.from(query.slice(0, 4000)).slice(0, 2000).join('').trim();
  if (!userMessage) return [];
  const candidates = rows.slice(0, MAX_CANDIDATES).filter(r => typeof r?.text === 'string' &&
    r.text.length > 0 && r.text.length <= 4096 && Buffer.byteLength(r.text) <= 4096 &&
    (r.tags == null || (Array.isArray(r.tags) && r.tags.length <= 16 && r.tags.every(t =>
      typeof t === 'string' && t.length <= 64 && !/^(?:private|secret|sensitive|隐私|私密|敏感)$/iu.test(t.trim())))));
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
    const q = question(row), size = tokens(`${q.instructions} ${CRITERIA.true} ${CRITERIA.false}`) + 40;
    if (cost > overhead && cost + size > BATCH_TOKENS) await flush();
    questions[`e${i}`] = q;
    cost += size;
  }
  await flush();
  signal?.throwIfAborted();
  const hits = [];
  let bytes = 0;
  for (const { id, p } of scored.sort((a, b) => b.p - a.p)) {
    if (p < 0.6 || hits.length === 3) break;
    const row = candidates[Number(id.slice(1))];
    bytes += Buffer.byteLength(row.text);
    if (bytes > 4096) break;
    hits.push(row);
  }
  return hits;
}
