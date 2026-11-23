import { createProbe } from './probe.js';

// One atomic Host-only record binds each secret to its exact provider URL.
const RECORD = 'dsh-plugin-auto-memory/model-settings';
const PATH = '/api/auto-memory/settings';
const MAX_BODY = 16 * 1024;
const defaults = {
  TAG: { provider: '', model: '' },
  JEV: { baseUrl: 'https://opencode.ai/inference/v1', model: 'jev-1.13-free', apiKey: '' },
};
function options(record, stage) {
  if (!Object.hasOwn(defaults, stage)) throw new Error('Unknown model stage');
  if (!record) return { ...defaults[stage] };
  if (record.kind !== 'grant' || record.payload?.version !== 1) throw new Error('Unknown model settings format');
  const saved = record.payload[stage];
  if (!saved) return { ...defaults[stage] };
  if (stage === 'TAG' && Object.hasOwn(saved, 'provider')) {
    const { provider, model } = saved;
    if (!validPair(provider, model)) throw new Error('Invalid saved model route');
    return { provider, model };
  }
  const { baseUrl, model, apiKey } = saved;
  if (![baseUrl, model, apiKey].every(s => typeof s === 'string')) throw new Error('Invalid saved settings');
  return { baseUrl, model, apiKey };
}
export async function getModelOptions(ctx, stage) {
  return options(await ctx.get?.('credentials')?.readRecord(RECORD), stage);
}
function view(record, providers) {
  const safe = stage => {
    const settings = options(record, stage);
    if ('provider' in settings) return settings;
    const { baseUrl, model, apiKey } = settings;
    return { baseUrl, model, hasApiKey: Boolean(apiKey) };
  };
  return { TAG: safe('TAG'), JEV: safe('JEV'), providers };
}
async function modelDirectory(ctx) {
  // Use the same projection as the Session picker, not endpoint discovery or provider settings.
  const { groups } = await ctx.get('sessionController').modelCatalog();
  return groups.map(({ id, name, models }) => ({ id, name, models: models.map(({ id, name }) => ({ id, name })) }));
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
  const { stage, baseUrl, model, apiKey, provider } = input;
  if (stage === 'TAG') {
    if (Object.keys(input).some(k => !['stage', 'provider', 'model'].includes(k)) || !validPair(provider, model)) bad();
    return { stage, provider, model };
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
export function installSettings(ctx) {
  return ctx.inject(['webServer', 'connection', 'credentials'], scope => {
    const probe = createProbe(async stage => options(await scope.credentials.readRecord(RECORD), stage), () => ctx.get('llm'));
    scope.effect(() => scope.webServer.register({ kind: 'exact', path: PATH, async handler(req, res) {
      try {
        const admission = scope.connection.admit(req);
        if (admission.rejection === 401) throw new RequestError(401, 'Authentication required');
        if (admission.rejection || admission.peer?.principal?.kind !== 'owner') throw new RequestError(403, 'Forbidden');
        const store = scope.credentials;
        // A missing catalog must not prevent reading old settings, configuring JEV or disabling TAG.
        const directory = () => modelDirectory(ctx).catch(() => null);
        if (req.method === 'GET') return reply(res, 200, view(await store.readRecord(RECORD), await directory() ?? []));
        if (req.method !== 'POST') throw new RequestError(405, 'Method not allowed');
        checkWrite(req.headers);
        const input = await readInput(req);
        if (input?.action === 'test') {
          if (!['TAG', 'JEV'].includes(input.stage) || Object.keys(input).some(k => k !== 'action' && k !== 'stage')) bad();
          return reply(res, 200, await probe(input.stage));
        }
        const { stage, provider, baseUrl, model, apiKey } = parseUpdate(input);
        const providers = await directory();
        if (stage === 'TAG' && provider) {
          if (!providers) throw new RequestError(503, 'Model directory unavailable');
          if (!providers.some(group => group.id === provider && group.models.some(m => m.id === model))) {
            throw new RequestError(400, 'Model route is not in the current directory');
          }
        }
        const record = await store.modifyRecord(RECORD, async current => {
          const old = options(current, stage);
          const keep = baseUrl && baseUrl === old.baseUrl && apiKey !== null;
          const next = stage === 'TAG' ? { provider, model } : { baseUrl, model, apiKey: apiKey || (keep ? old.apiKey : '') };
          return { kind: 'grant', payload: { ...current?.payload, version: 1, [stage]: next } };
        });
        reply(res, 200, view(record, providers ?? []));
      } catch (error) {
        if (error instanceof RequestError) reply(res, error.status, { error: error.message });
        else reply(res, 503, { error: 'Settings unavailable' }); // never forward credential-provider errors
      }
    } }), 'auto-memory: owner settings route');
  });
}
