import { createHmac, randomBytes } from 'node:crypto';
import { isJevDiagnosticLabel } from './jev.js';

import { safeReaderFailure } from './session-reader.js';
import { isInvalidCheck } from './memory-worker.js';

// The only journal writer for intent events. Never spread caller data into a record.
export const PREFIX = '[memory-intent] ';
export const POLICY = 'intent-v2';
export const SCOPE_KEYS = Object.freeze(['session', 'project', 'system', 'unspecified']);
export const SCORE_KEYS = Object.freeze(['maintain', 'forget', 'lookup', 'none']);
export const GUARD_KEYS = Object.freeze(['private', 'no_store']);
// Explicit @memory operation axes and the assent axes; both are vetoes or deciders worth auditing.
export const OPERATION_KEYS = Object.freeze(['save', 'withdraw', 'read_only']);
export const ASSENT_KEYS = Object.freeze(['dependent_assent', 'memory_offer']);
const MEMO_KEYS = ['explicit_memory', 'auto_memo'];
const autoRoute = r => r.stage === 'route' && r.outcome === 'classified' && !r.addressed && r.action === 'maintain' && r.scope === 'session' && r.scopeSource === 'default';
const OUTCOMES = {
  route: ['fast-path', 'filtered', 'classified', 'busy', 'interrupted'],
  classify: ['classified', 'failed', 'filtered'],
  lookup: ['found', 'no-match', 'failed'],
  maintain: ['inspecting', 'saved', 'updated', 'skipped', 'clarify', 'failed', 'retired'],
  selection: ['candidates', 'offered', 'suppressed'], feedback: ['selected', 'confirmed', 'cancelled', 'expired'],
  final: ['success', 'failed'],
};
const ENUMS = {
  action: [...SCORE_KEYS, 'ambiguous', 'unavailable'], scope: ['session', 'project', 'system'],
  reason: ['local_skip','accepted','below_threshold','close_scores','insufficient_signal','service_unavailable','aborted','duplicate','no-evidence','non-durable','policy-blocked','model-invalid','model-unavailable','storage-failed','version-conflict','committed','scope-unavailable','handoff-error','stale'],
  path: ['local', 'fast-path', 'semantic', 'jev', 'pending'],
};
export const validPair = (stage, outcome) => typeof stage === 'string' && Object.hasOwn(OUTCOMES, stage) && OUTCOMES[stage].includes(outcome);
const whole = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const V2_ENUMS = { ...ENUMS, action: [...ENUMS.action, 'scope-clarify', 'no-store', 'confirm-maintenance'], reason: [...ENUMS.reason, 'ambiguous_scope', 'private', 'no_store', 'dependent_assent', 'safer_operation', 'memo-empty'],
  intent: ['maintain', 'forget', 'lookup'], scope: SCOPE_KEYS, scopeSource: ['explicit', 'default', 'uncertain', 'confirmed'] };
const validScores = (x, keys) => plain(x) && keys.every(k => Object.hasOwn(x, k) && Number.isFinite(x[k]) && x[k] >= 0 && x[k] <= 1);
const numeric = { count: 1000000, elapsedMs: 86400000, steps: 1000, calls: 1000, rejections: 1000 };
// Why a semantic extraction failed (the sidecar receipt code); never model text.
export const MAINTAIN_CODES = Object.freeze(['transport','empty-output','timeout','truncated','invalid-json','unsupported-action','invalid','activation-error','worker-error','unavailable']);
const isRef = s => typeof s === 'string' && s.length === 24 && /^[0-9a-f]+$/.test(s);
const failures = ['timeout','aborted','http','network','invalid_response','configuration','unknown'];
const diagnosticEvent = r => r.stage === 'route' && r.outcome === 'classified' && r.action === 'unavailable';
const readerFailureEvent = r => r.stage === 'maintain' && r.outcome === 'failed' && r.reason === 'no-evidence';
const extractionEvent = r => r.stage === 'maintain' && r.outcome === 'failed' && r.reason === 'model-invalid';
const codeEvent = r => r.stage === 'maintain' && r.outcome === 'failed' && ['model-invalid','model-unavailable'].includes(r.reason);
function validExtraction(d) {
  return plain(d) && Object.keys(d).length === 3 && ['round','action','check'].every(k => Object.hasOwn(d,k)) &&
    whole(d.round,8) && ['list','read','search_session','read_around','save','update','skip','clarify','unknown'].includes(d.action) && isInvalidCheck(d.check);
}
function validDiagnostic(d) {
  return plain(d) && failures.includes(d.failure) && Object.keys(d).every(k => {
    if (k === 'failure') return true;
    if (k === 'host' || k === 'model') return isJevDiagnosticLabel(d[k], k);
    if (k === 'timeoutMs') return whole(d[k], 86400000) && d[k] > 0;
    return k === 'httpStatus' && d.failure === 'http' && whole(d[k], 599) && d[k] >= 300;
  });
}
// The CLI revalidates the entire untrusted envelope; not even unknown property names reach output.
export function validRecord(r) {
  if (!plain(r) || !validPair(r.stage, r.outcome)) return false;
  const v2 = r.v === 2 && r.policy === POLICY;
  if (!v2 && !(r.v === 1 && r.policy === 'intent-v1')) return false;
  const enums = v2 ? V2_ENUMS : ENUMS;
  if (v2 && Object.hasOwn(r, 'scores') !== Object.hasOwn(r, 'scopeScores')) return false;
  if (v2 && r.scores && !(r.stage === 'route' && r.outcome === 'classified')) return false;
  if (r.stage === 'route' && r.outcome === 'filtered') return Object.keys(r).length === 8 && whole(r.samples, 128) && r.samples > 0 && r.path === 'local' && r.action === 'none' && r.reason === 'local_skip';
  if (!isRef(r.ref)) return false;
  return Object.keys(r).every(k => {
    if (['v','policy','stage','outcome','ref'].includes(k)) return true;
    if (k === 'root') return isRef(r.root);
    if (k === 'readerFailure') return v2 && readerFailureEvent(r) && !!safeReaderFailure(r.readerFailure);
    if (k === 'extraction') return v2 && extractionEvent(r) && validExtraction(r.extraction);
    if (k === 'code') return v2 && codeEvent(r) && MAINTAIN_CODES.includes(r.code);
    if (k === 'diagnostic') return v2 && diagnosticEvent(r) && validDiagnostic(r.diagnostic);
    if (k === 'autoMemo') return v2 && r.autoMemo === true && autoRoute(r);
    if (k === 'addressed') return v2 && r.addressed === true && r.stage === 'route' && r.outcome === 'classified';
    if (Object.hasOwn(enums, k)) return enums[k].includes(r[k]);
    if (Object.hasOwn(numeric, k)) return whole(r[k], numeric[k]);
    const keys = k === 'scores' ? SCORE_KEYS : v2 && k === 'scopeScores' ? SCOPE_KEYS : v2 && k === 'guardScores' && r.scores ? GUARD_KEYS :
      v2 && k === 'memoScores' && r.scores && !r.addressed ? MEMO_KEYS :
      v2 && k === 'assentScores' && r.scores ? ASSENT_KEYS : v2 && k === 'operationScores' && r.scores && r.addressed === true ? OPERATION_KEYS : null;
    return keys !== null && validScores(r[k], keys) && Object.keys(r[k]).length === keys.length;
  });
}

export function createIntentAnalysis(ctx) {
  const key = randomBytes(32); // instance-local, never persisted; no reverse lookup table
  const ref = id => (typeof id === 'string' && id.length > 0 && id.length <= 512 || whole(id, Number.MAX_SAFE_INTEGER))
    ? createHmac('sha256', key).update(String(id)).digest('hex').slice(0, 24) : undefined;
  const emit = r => { try { ctx.logger.info(PREFIX + JSON.stringify(r)); } catch { /* telemetry is non-critical */ } };
  let filtered = 0, timer;
  const flush = () => {
    clearTimeout(timer); timer = undefined;
    if (filtered) emit({ v: 2, policy: POLICY, stage: 'route', outcome: 'filtered', samples: filtered, path: 'local', action: 'none', reason: 'local_skip' });
    filtered = 0;
  };
  if (ctx?.effect) ctx.effect(() => flush); else ctx?.on?.('dispose', flush);
  return input => {
    try {
      const { stage, outcome } = input;
      if (!validPair(stage, outcome)) return;
      if (stage === 'route' && outcome === 'filtered') {
        if (++filtered === 128) flush();
        else if (!timer) { timer = setTimeout(flush, 60000); timer.unref(); }
        return;
      }
      const r = { v: 2, policy: POLICY, stage, outcome, ref: ref(input.mid) };
      if (!r.ref) return;
      const root = ref(input.rootMid);
      if (root) r.root = root;
      if (input.addressed === true && stage === 'route' && outcome === 'classified') r.addressed = true;
      for (const [k, vals] of Object.entries(V2_ENUMS)) if (vals.includes(input[k])) r[k] = input[k];
      if (input.autoMemo === true && autoRoute(r)) r.autoMemo = true;
      if (!r.path && stage === 'route') r.path = ({ 'fast-path': 'fast-path', classified: 'semantic' })[outcome];
      if (!r.action && ['maintain','lookup'].includes(stage)) r.action = stage;
      for (const [k, max] of Object.entries(numeric)) if (Number.isFinite(input[k]) && input[k] >= 0 && input[k] <= max) r[k] = Math.round(input[k]);
      // A single completed JEV response, never a partial vector or a later dialog event.
      if (stage === 'route' && outcome === 'classified' && validScores(input.scores, SCORE_KEYS) && validScores(input.scopeScores, SCOPE_KEYS)) {
        r.scores = Object.fromEntries(SCORE_KEYS.map(k => [k, input.scores[k]]));
        r.scopeScores = Object.fromEntries(SCOPE_KEYS.map(k => [k, input.scopeScores[k]]));
        if (validScores(input.guardScores, GUARD_KEYS)) r.guardScores = Object.fromEntries(GUARD_KEYS.map(k => [k, input.guardScores[k]]));
        if (validScores(input.assentScores, ASSENT_KEYS)) r.assentScores = Object.fromEntries(ASSENT_KEYS.map(k => [k, input.assentScores[k]]));
        if (!r.addressed && validScores(input.memoScores, MEMO_KEYS)) r.memoScores = Object.fromEntries(MEMO_KEYS.map(k => [k, input.memoScores[k]]));
        if (input.addressed === true && validScores(input.operationScores, OPERATION_KEYS)) r.operationScores = Object.fromEntries(OPERATION_KEYS.map(k => [k, input.operationScores[k]]));
      }
      if (readerFailureEvent(r)) {
        const d = safeReaderFailure(input.readerFailure);
        if (d) r.readerFailure = d;
      }
      if (extractionEvent(r) && validExtraction(input.extraction)) {
        const {round,action,check} = input.extraction;
        r.extraction = {round,action,check};
      }
      if (codeEvent(r) && MAINTAIN_CODES.includes(input.code)) r.code = input.code;
      if (diagnosticEvent(r) && validDiagnostic(input.diagnostic)) {
        // Copy known primitive fields only; never invoke caller-supplied serializers.
        const d = input.diagnostic;
        r.diagnostic = Object.fromEntries(['failure','model','host','timeoutMs','httpStatus']
          .filter(k => Object.hasOwn(d,k)).map(k => [k,d[k]]));
      }
      emit(r);
    } catch { /* do not log the input or exception */ }
  };
}
