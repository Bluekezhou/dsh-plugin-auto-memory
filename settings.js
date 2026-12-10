import { createProbe } from './probe.js';
import { readDream } from './dream-settings.js';

// One atomic Host-only record binds each secret to its exact provider URL.
export const RECORD = 'dsh-plugin-auto-memory/model-settings';
const PATH = '/api/auto-memory/settings';
const MAX_BODY = 16 * 1024;
const defaults = {
  TAG: { mode: 'follow' },
  JEV: { baseUrl: 'https://opencode.ai/inference/v1', model: 'jev-1.13-free', apiKey: '' },
};
function options(record, stage) {
  if (!Object.hasOwn(defaults, stage)) throw new Error('Unknown model stage');
  if (record == null) return { ...defaults[stage] };
  if (record.kind !== 'grant' || record.payload?.version !== 1) throw new Error('Unknown model settings format');
  const saved = record.payload[stage];
  if (!Object.hasOwn(record.payload, stage)) return { ...defaults[stage] };
  if (!saved || typeof saved !== 'object') throw new Error('Invalid saved settings');
  if (stage === 'TAG') {
    // Old nonempty routes are consent to tag, not permission to reuse that endpoint.
    if (Object.hasOwn(saved, 'mode')) {
      if (!['follow', 'off'].includes(saved.mode)) throw new Error('Invalid saved tagging mode');
      return { mode: saved.mode };
    }
    if (Object.hasOwn(saved, 'provider')) {
      if (!validPair(saved.provider, saved.model)) throw new Error('Invalid saved model route');
      return { mode: saved.provider ? 'follow' : 'off' };
    }
    if (![saved.baseUrl, saved.model, saved.apiKey].every(s => typeof s === 'string') ||
        Boolean(saved.baseUrl) !== Boolean(saved.model)) throw new Error('Invalid saved settings');
    return { mode: saved.model ? 'follow' : 'off' };
  }
  const { baseUrl, model, apiKey } = saved;
  if (![baseUrl, model, apiKey].every(s => typeof s === 'string')) throw new Error('Invalid saved settings');
  return { baseUrl, model, apiKey };
}
export async function getModelOptions(ctx, stage) {
  const store = ctx.get?.('credentials');
  if (!store) throw new Error('Model settings unavailable');
  return options(await store.readRecord(RECORD), stage);
}
// No saved passive-tagging preference follows the triggering session. A deliberately
// saved empty route is an opt-out, not permission to silently re-enable tagging.
export async function getTagRoute(ctx, sessionRoute) {
  const tag = await getModelOptions(ctx, 'TAG');
  const { provider, model } = sessionRoute ?? {};
  return tag.mode === 'follow' && provider && validPair(provider, model) ? { provider, model } : { provider: '', model: '' };
}
async function readStorageHealth(getHealth) {
  // Never serialize Host diagnostics, filesystem locations or arbitrary error codes.
  try {
    const { ready, code } = await getHealth?.() ?? {};
    if ((ready === true && code === 'ready') || (ready === false &&
        ['profile_unavailable', 'unsafe_store', 'storage_permission', 'storage_unavailable'].includes(code))) return { ready, code };
  } catch { /* An unknown state must not block settings or imply a storage failure. */ }
}
function view(record, storage) {
  const { baseUrl, model, apiKey } = options(record, 'JEV');
  return { TAG: options(record, 'TAG'), JEV: { baseUrl, model, hasApiKey: Boolean(apiKey) }, ...(storage && { storage }) };
}
function validPair(provider, model) {
  return [provider, model].every(s => typeof s === 'string' && !/[\x00-\x1f\x7f]/u.test(s)) &&
    Boolean(provider) === Boolean(model);
}
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = () => { throw new RequestError(400, 'Invalid settings'); };
function parseUpdate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad();
  const { stage, baseUrl, model, apiKey } = input;
  if (stage === 'TAG') {
    if (!['follow', 'off'].includes(input.mode) || Object.keys(input).length !== 2) bad();
    return { stage, mode: input.mode };
  }
  if (Object.keys(input).some(k => !['stage', 'baseUrl', 'model', 'apiKey'].includes(k))) bad();
  if (stage !== 'JEV' || typeof model !== 'string' || model.length > 256 ||
      typeof baseUrl !== 'string' || baseUrl.length > 2048 || /[\x00-\x1f\x7f]/u.test(model + baseUrl) ||
      (apiKey != null && (typeof apiKey !== 'string' || apiKey.length > 4096 || /[^\x21-\x7e]/u.test(apiKey)))) bad();
  const base = baseUrl.trim(), name = model.trim();
  // Clearing both fields and the key disables a stage without relying on process env.
  if (!base || !name) {
    if (base || name || apiKey) bad();
  } else {
    let url;
    try { url = new URL(base); } catch { bad(); }
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) ||
        url.username || url.password || /[?#\\\s]/u.test(base)) bad();
  }
  return { stage, baseUrl: base, model: name, apiKey };
}
async function readInput(req) {
  if (Number(req.headers['content-length']) > MAX_BODY) throw new RequestError(413, 'Body too large');
  const chunks = []; let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RequestError(413, 'Body too large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { bad(); }
}
function checkWrite(headers) {
  // DSH admission checked Host and Origin, including the authority when behind an HTTPS proxy.
  // Require a real browser Origin and a non-simple request as well (even on plain HTTP LANs,
  // where browsers omit Fetch Metadata). Never trust X-Forwarded-* from the request.
  let sameAuthority = false;
  try {
    const origin = new URL(headers.origin);
    sameAuthority = ['https:', 'http:'].includes(origin.protocol) && headers.origin === origin.origin &&
      new URL(`${origin.protocol}//${headers.host}`).origin === origin.origin;
  } catch { /* no usable browser Origin */ }
  if (!sameAuthority || headers['x-auto-memory-settings'] !== '1' ||
      (headers['sec-fetch-site'] !== undefined && headers['sec-fetch-site'] !== 'same-origin')) {
    throw new RequestError(403, 'Forbidden');
  }
  if (headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Expected JSON');
  }
}
function reply(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...(status === 413 && { connection: 'close' }),
    ...(status === 405 && { allow: 'GET, POST' }) });
  res.end(JSON.stringify(data));
}
export function installSettings(ctx, getHealth) {
  return ctx.inject(['webServer', 'connection', 'credentials'], scope => {
    const probe = createProbe(async stage => options(await scope.credentials.readRecord(RECORD), stage));
    scope.effect(() => scope.webServer.register({ kind: 'exact', path: PATH, async handler(req, res) {
      try {
        const admission = scope.connection.admit(req);
        if (admission.rejection === 401) throw new RequestError(401, 'Authentication required');
        if (admission.rejection || admission.peer?.principal?.kind !== 'owner') throw new RequestError(403, 'Forbidden');
        const store = scope.credentials;
        if (req.method === 'GET') return reply(res, 200, view(await store.readRecord(RECORD), await readStorageHealth(getHealth)));
        if (req.method !== 'POST') throw new RequestError(405, 'Method not allowed');
        checkWrite(req.headers);
        const input = await readInput(req);
        if (input?.action === 'test') {
          if (!['TAG', 'JEV'].includes(input.stage) || Object.keys(input).some(k => k !== 'action' && k !== 'stage')) bad();
          return reply(res, 200, await probe(input.stage));
        }
        const { stage, mode, baseUrl, model, apiKey } = parseUpdate(input);
        const record = await store.modifyRecord(RECORD, async current => {
          const old = options(current, stage);
          const payload = { ...current?.payload, version: 1 };
          // Scrub obsolete TAG credentials on any successful write. Keep JEV untouched on TAG writes.
          const passiveMode = stage === 'TAG' ? mode : options(current, 'TAG').mode;
          if (passiveMode === 'follow') delete payload.TAG;
          else payload.TAG = { mode: 'off' };
          if (stage === 'JEV') {
            const keep = baseUrl && baseUrl === old.baseUrl && apiKey !== null;
            payload.JEV = { baseUrl, model, apiKey: apiKey || (keep ? old.apiKey : '') };
          }
          return { kind: 'grant', payload };
        });
        reply(res, 200, view(record, await readStorageHealth(getHealth)));
      } catch (error) {
        if (error instanceof RequestError) reply(res, error.status, { error: error.message });
        else reply(res, 503, { error: 'Settings unavailable' }); // never forward credential-provider errors
      }
    } }), 'auto-memory: owner settings route');
  });
}

// Dream settings live in the same owner-only record as the model stages, so a
// write to one never drops the other. The callback returns the next settings and
// task registry together; its result is what was stored.
export async function readDreamSettings(ctx) {
  const store = ctx.get?.('credentials');
  if (!store) throw new Error('Model settings unavailable');
  return readDream(await store.readRecord(RECORD));
}
export async function modifyDreamSettings(ctx, change) {
  const store = ctx.get?.('credentials');
  if (!store) throw new Error('Model settings unavailable');
  const record = await store.modifyRecord(RECORD, async current => {
    if (current != null && (current.kind !== 'grant' || current.payload?.version !== 1)) throw new Error('Unknown model settings format');
    const payload = { ...current?.payload, version: 1 };
    const next = await change(readDream({ payload }));
    payload.DREAM = { ...next.config, tasks: next.tasks };
    return { kind: 'grant', payload };
  });
  return readDream(record);
}
