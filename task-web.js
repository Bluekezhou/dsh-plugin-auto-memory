const path = '/api/auto-memory/tasks';
const maxBody = 16 * 1024;
const validId = s => typeof s === 'string' && s.length > 0 && s.length <= 256 && !/[\s\x00-\x1f\x7f]/u.test(s);
export class HttpError extends Error { constructor(status) { super(); this.status = status; } }
export function reply(res, status, data) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff', ...(status === 405 && { allow: 'GET, POST' }), ...(status === 413 && { connection: 'close' }) });
  res.end(data === undefined ? undefined : JSON.stringify(data));
}
export function checkWrite(h, header = 'x-auto-memory-task') {
  // Connection admission validates the Host. Also require a matching browser Origin
  // and a non-simple custom header; fetch metadata is absent on some LAN HTTP clients.
  let same = false;
  try { const u = new URL(h.origin); same = ['https:', 'http:'].includes(u.protocol) && u.origin === h.origin &&
    new URL(`${u.protocol}//${h.host}`).origin === u.origin; } catch { /* reject */ }
  if (!same || h[header] !== '1' || (h['sec-fetch-site'] !== undefined && h['sec-fetch-site'] !== 'same-origin')) throw new HttpError(403);
  if (h['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415);
}
async function readAction(req) {
  if (Number(req.headers['content-length']) > maxBody) throw new HttpError(413);
  const chunks = []; let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBody) throw new HttpError(413);
    chunks.push(chunk);
  }
  let a;
  try { a = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400); }
  if (!a || !validId(a.sessionId) || !validId(a.id) || !Number.isSafeInteger(a.version) || a.version < 0 || typeof a.value !== 'string' ||
      !a.value.trim() || a.value.length > 2048 || Object.keys(a).length !== 4) throw new HttpError(400);
  return a;
}
function publicCard({ id, version, text, options, input, autoDismiss }) {
  return { id, version, text, options: options.map(({ label, value }) => ({ label, value })), ...(input === true && { input }), ...(autoDismiss === true && { autoDismiss }) };
}
export function installTaskWeb(ctx, tasks) {
  return ctx.inject(['webServer', 'connection'], scope => scope.effect(() => scope.webServer.register({
    kind: 'exact', path, async handler(req, res) {
      try {
        const { peer, rejection } = scope.connection.admit(req);
        if (rejection === 401) throw new HttpError(401);
        if (rejection || peer?.principal?.kind !== 'owner') throw new HttpError(403);
        if (!['GET', 'POST'].includes(req.method)) throw new HttpError(405);
        if (req.method === 'GET') {
          const q = new URL(req.url, 'http://localhost').searchParams, sessionId = q.get('sessionId');
          if (!validId(sessionId) || q.size !== 1) throw new HttpError(400);
          return reply(res, 200, (await tasks.list(sessionId)).map(publicCard));
        }
        checkWrite(req.headers);
        if (req.url !== path) throw new HttpError(400);
        const { sessionId, id, version, value } = await readAction(req);
        if (res.destroyed || req.aborted) return;
        // The service owns atomic version checks across all channels. Never replay a POST.
        const result = await tasks.act(sessionId, id, version, value, 'web');
        if (result !== true) throw new HttpError(409);
        reply(res, 204);
      } catch (error) { reply(res, error instanceof HttpError ? error.status : 503, { error: 'Task request failed' }); }
    },
  }), 'auto-memory: owner task route'));
}
