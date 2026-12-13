import {DREAM_PRESET, scopeKeys} from './scopes.js';
import {HttpError, checkWrite, reply} from './task-web.js';
import {createFeature as library} from './library/index.js';
import {createFeature as workspaces} from './workspaces/index.js';
import {createFeature as policy} from './policy/index.js';
import {createFeature as feedback} from './feedback/index.js';
import {createFeature as reflection} from './reflection/index.js';
import {createFeature as transfer} from './transfer/index.js';
import {createFeature as evaluation} from './evaluation/index.js';

const path = '/api/auto-memory/center';
const maxBytes = 4 * 1024 * 1024;
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const validId = v => typeof v === 'string' && v.length > 0 && v.length <= 256 && !/[\s\x00-\x1f\x7f]/u.test(v);

export function createCenter(ctx, storage, optionsFor, now = Date.now) {
  const features = Object.create(null);
  const env = {ctx, store:storage.store, listKeys:storage.listKeys, features, optionsFor, now};
  for (const [name, create] of Object.entries({library,workspaces,policy,feedback,reflection,transfer,evaluation})) features[name] = create(env);
  return features;
}

async function readBody(req) {
  if (Number(req.headers['content-length']) > maxBytes) throw new HttpError(413);
  const chunks = []; let size = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400); }
}

// Viewing a saved conversation after a restart does not necessarily activate
// its agent. Read the host's projected identity without resuming it or reading text.
async function resolveSession(ctx,id) {
  const live=()=>ctx.get('agents')?.get(id)?.session ?? ctx.get('sessions')?.get(id);
  let session=live();
  if(!session){
    const query=ctx.get('sessionQuery');
    if(!query?.observeSession || !Array.isArray(ctx.get('workspaceRegistry')?.archivedSessionIds))return;
    let observation;
    try {
      observation=await query.observeSession(id);
      const {header,projections}=observation;
      if(header?.id!==id || !projections?.values)return;
      const agentPreset=projections.values.agentPreset ?? header.agentPreset;
      if(agentPreset===DREAM_PRESET)return;
      session=live();
      if(!session)return {id,header:{...header,agentPreset}};
    } catch(error) {
      if(error?.code==='SESSION_QUERY_SESSION_NOT_FOUND')return;
      throw new HttpError(503);
    } finally { observation?.[Symbol.dispose]?.(); }
  }
  if(ctx.get('agentPresets')?.presetForSession?.(session)===DREAM_PRESET)return;
  return session;
}

// Resolve scope on every request. Never accept a database key, directory or
// profile from a browser, even for the owner. Session slots can be embedded.
export function installCenter(ctx, features) {
  return ctx.inject(['webServer','connection'], scope => scope.effect(() => scope.webServer.register({
    kind:'exact', path, async handler(req,res) {
      try {
        const {peer,rejection} = scope.connection.admit(req);
        if (rejection || peer?.principal?.kind !== 'owner') throw new HttpError(rejection === 401 ? 401 : 403);
        if (req.method !== 'POST') throw new HttpError(405);
        checkWrite(req.headers, 'x-auto-memory-center');
        const body = await readBody(req);
        if (!object(body) || !validId(body.sessionId) || !validId(body.action) || !validId(body.feature) ||
            !object(body.input) || !['session','project','system','workspace'].includes(body.scope) ||
            Object.keys(body).length !== 5) throw new HttpError(400);
        const session = await resolveSession(ctx,body.sessionId);
        const keys = scopeKeys(session);
        if (!keys?.project || session.id !== body.sessionId || ctx.get('workspaceRegistry')?.archivedSessionIds?.includes(session.id)) throw new HttpError(404);
        const workspace = features.workspaces.keyFor(keys.project);
        if (workspace) keys.workspace = workspace;
        const key = keys[body.scope];
        if (!key) throw new HttpError(409);
        if (body.feature === 'center' && body.action === 'open') return reply(res,200,{scopes:Object.keys(keys),mode:features.policy.mode(session)});
        if (!Object.hasOwn(features,body.feature)) throw new HttpError(400);
        const result = await features[body.feature].handle(body.action,body.input,{session,keys,scope:body.scope,key});
        reply(res,200,result ?? {});
      } catch (error) { reply(res,error instanceof HttpError ? error.status : 503); }
    },
  })));
}
