#!/usr/bin/env node
// journalctl -u <DSH unit> -o cat | node intent-report.js
import { pathToFileURL } from 'node:url';
import { PREFIX, POLICY, SCORE_KEYS, SCOPE_KEYS, OPERATION_KEYS, ASSENT_KEYS, validRecord } from './intent-analysis.js';

// Historical definitions: add a new schema/version rather than changing these thresholds.
const actionV1 = { minimum: { maintain: .8, forget: .88, lookup: .72, none: .7 },
  margin: { maintain: .15, forget: .20, lookup: .12, none: .10 }, floor: .45 };
const scopeV2 = { minimum: { session:.75, project:.75, system:.90, unspecified:.75 },
  margin: { session:.15, project:.15, system:.20, unspecified:.15 }, systemConcern: .60 };
const policies = { 'intent-v1': {action:actionV1}, 'intent-v2': {action:actionV1, scope:scopeV2} };
const MAX_LINE = 8192, MAX_ROOTS = 8192, DREAM_PREFIX = '[memory-dream] ';
const DREAM_TOTALS = ['applied', 'pending', 'dropped', 'rejections', 'undone', 'kept', 'accepted', 'declined'];
const inc = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };
const obj = () => Object.create(null);
const fraction = (n, d) => d ? n / d : null;
// Quarter-octave bins after 1024ms; percentiles are reported as inclusive upper bounds.
const latencyBins = Array.from({length:1025}, (_, i) => i);
while (latencyBins.at(-1) < 86400000) latencyBins.push(Math.min(86400000, Math.ceil(latencyBins.at(-1) * 2 ** .25)));
function latencyBucket(n) {
  let lo = 0, hi = latencyBins.length - 1;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (latencyBins[m] < n) lo = m + 1; else hi = m; }
  return lo;
}
function quantiles(hist) {
  const samples = hist.reduce((a,b) => a+b, 0);
  function q(p) { let rank = Math.ceil(p * samples); for (let i=0; i<hist.length; i++) if ((rank -= hist[i]) <= 0) return latencyBins[i]; }
  return { samples, p50UpperMs: q(.5), p95UpperMs: q(.95) };
}
function edge(delta) { return Math.abs(delta) <= .05 + 1e-12 ? 'within_0.05' : delta < 0 ? 'below' : 'above'; }

function dimension(keys, policy) {
  return { histogram: Object.fromEntries(keys.map(k => [k, Array(10).fill(0)])),
    boundaries: { ...structuredClone(policy), band:.05, topMinusMinimum:obj(), leadMinusMargin:obj(),
      ...(policy.floor !== undefined ? {topMinusFloor:obj()} : {systemMinusConcern:obj()}) } };
}
function observe({histogram, boundaries:b}, scores) {
  const keys = Object.keys(histogram);
  for (const k of keys) histogram[k][Math.min(9, Math.floor(scores[k]*10))]++;
  const [first,second] = keys.sort((a,c) => scores[c]-scores[a]);
  inc(b.topMinusMinimum, `${first}/${edge(scores[first]-b.minimum[first])}`);
  inc(b.leadMinusMargin, `${first}/${edge(scores[first]-scores[second]-b.margin[first])}`);
  if (b.topMinusFloor) inc(b.topMinusFloor, edge(scores[first]-b.floor));
  if (b.systemMinusConcern) inc(b.systemMinusConcern, edge(scores.system-b.systemConcern));
}
function policyStats(id) {
  const {action,scope} = policies[id];
  return {records:0, events:0, scored:0, action:dimension(SCORE_KEYS,action),
    ...(scope ? {scope:dimension(SCOPE_KEYS,scope), decisions:obj()} : {})};
}

export async function intentReport(input) {
  const stats = { currentPolicy: POLICY, records: 0, events: 0, invalidRecords: 0, oversizedLinesSkipped: 0,
    byStage: obj(), byOutcome: obj(), byAction: obj(), byReason: obj(), byScope: obj(), byScopeSource:obj(), byPath: obj(), byPolicy:obj(),
    scoreBins: 'index 0..9: [0,.1), ... [.9,1]',
    addressed: { classified: 0, byAction: obj(), byReason: obj(), operationHistogram: Object.fromEntries(OPERATION_KEYS.map(k => [k, Array(10).fill(0)])) },
    assentHistogram: Object.fromEntries(ASSENT_KEYS.map(k => [k, Array(10).fill(0)])),
    byExtractionCheck: obj(), byMaintainCode: obj(), byJevFailure: obj(), byJevHttpStatus: obj(), candidates: obj(), latency: obj(), feedback: null,
    dream: { records: 0, byOutcome: obj(), byGate: obj(), byTrigger: obj(), byScope: obj(), byChannel: obj(), operations: obj(), totals: obj() } };
  const latency = new Map(), roots = new Map(); let untrackedEvents = 0;
  // [memory-dream] lines are counted on their own: only short labels and small integers are kept.
  function dream(line, at) {
    let d;
    try { d = JSON.parse(line.slice(at + DREAM_PREFIX.length)); } catch { return; }
    if (!d || typeof d !== 'object' || Array.isArray(d)) return;
    const s = stats.dream, word = v => (typeof v === 'string' && /^[\w-]{1,40}$/u.test(v) ? v : null), small = v => Number.isSafeInteger(v) && v >= 0 && v <= 1000;
    s.records++;
    for (const [field, key] of [['outcome', 'byOutcome'], ['gate', 'byGate'], ['trigger', 'byTrigger'], ['scope', 'byScope'], ['channel', 'byChannel']]) if (word(d[field])) inc(s[key], word(d[field]));
    for (const [k, v] of Object.entries(d.ops ?? {})) if (word(k) && small(v)) inc(s.operations, k, v);
    for (const k of DREAM_TOTALS) if (small(d[k])) s.totals[k] = (s.totals[k] ?? 0) + d[k];
    if (small(d.elapsedMs)) { if (!latency.has('dream')) latency.set('dream', new Float64Array(latencyBins.length)); latency.get('dream')[latencyBucket(d.elapsedMs)]++; }
  }
  function consume(line) {
    const dreamAt = line.indexOf(DREAM_PREFIX); if (dreamAt >= 0) { dream(line, dreamAt); return; }
    const at = line.indexOf(PREFIX); if (at < 0) return;
    // Accept the bare journal MESSAGE or a short log-level/plugin header, never a quoted
    // chat transcript containing a lookalike marker. This is input validation, not signing.
    if (at && (at > 160 || !/^(?:[\dT:.+Z -]+\s+)?(?:\[?(?:info|i)\]?\s+)?\[?(?:(?:dsh-plugin-|workspace-)?auto-memory)\]?:?\s+$/i.test(line.slice(0,at)))) return;
    let r;
    try { r = JSON.parse(line.slice(at + PREFIX.length)); } catch { stats.invalidRecords++; return; }
    if (!validRecord(r)) { stats.invalidRecords++; return; }
    const n = r.samples ?? 1, pair = `${r.stage}/${r.outcome}`;
    const cohort = stats.byPolicy[r.policy] ??= policyStats(r.policy);
    stats.records++; stats.events += n; cohort.records++; cohort.events += n;
    inc(stats.byStage, r.stage, n); inc(stats.byOutcome, pair, n);
    for (const [field, key] of [['action','byAction'],['reason','byReason'],['scope','byScope'],['scopeSource','byScopeSource'],['path','byPath']]) if (r[field]) inc(stats[key], r[field], n);
    if (r.addressed) {
      const a = stats.addressed; a.classified++;
      inc(a.byAction, r.intent ? `${r.action}/${r.intent}` : r.action); inc(a.byReason, r.reason);
      if (r.operationScores) for (const k of OPERATION_KEYS) a.operationHistogram[k][Math.min(9, Math.floor(r.operationScores[k]*10))]++;
    }
    if (r.assentScores) for (const k of ASSENT_KEYS) stats.assentHistogram[k][Math.min(9, Math.floor(r.assentScores[k]*10))]++;
    if (r.extraction) inc(stats.byExtractionCheck, r.extraction.check, n);
    if (r.code) inc(stats.byMaintainCode, r.code, n);
    if (r.diagnostic) {
      inc(stats.byJevFailure, r.diagnostic.failure);
      if (r.diagnostic.httpStatus !== undefined) inc(stats.byJevHttpStatus, r.diagnostic.httpStatus);
    }
    if (r.count !== undefined) {
      const c = stats.candidates[pair] ??= { observations: 0, total: 0, zero: 0, max: 0 };
      c.observations++; c.total += r.count; c.zero += Number(!r.count); c.max = Math.max(c.max, r.count);
    }
    if (r.elapsedMs !== undefined) {
      if (!latency.has(r.stage)) latency.set(r.stage, new Float64Array(latencyBins.length));
      latency.get(r.stage)[latencyBucket(r.elapsedMs)]++;
    }
    if (r.scores) {
      cohort.scored++;
      observe(cohort.action, r.scores);
      if (r.scopeScores) observe(cohort.scope, r.scopeScores);
    }
    if (cohort.decisions && r.scopeSource && (pair === 'route/classified' || pair === 'feedback/selected')) {
      inc(cohort.decisions, `${pair}/${r.intent ?? r.action ?? 'unknown'}/${r.scope ?? 'undecided'}/${r.scopeSource}`);
    }
    if (pair === 'selection/offered' || ['feedback/confirmed','feedback/cancelled','feedback/expired'].includes(pair)) {
      const ref = r.root ?? r.ref;
      if (!roots.has(ref) && roots.size >= MAX_ROOTS) { untrackedEvents++; return; }
      const mask = { offered: 1, confirmed: 2, cancelled: 4, expired: 8 }[r.outcome];
      roots.set(ref, (roots.get(ref) || 0) | mask);
    }
  }
  // Bounded byte framing, including a journal stream with no newline for many megabytes.
  const line = Buffer.alloc(MAX_LINE); let used = 0, skip = false;
  for await (const chunk of input) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    for (let start = 0; start < buf.length;) {
      const nl = buf.indexOf(10, start), end = nl < 0 ? buf.length : nl;
      if (!skip && end-start+used > MAX_LINE) { skip = true; stats.oversizedLinesSkipped++; }
      if (!skip) { buf.copy(line, used, start, end); used += end-start; }
      if (nl < 0) break;
      if (!skip) consume(line.toString('utf8',0,used));
      skip = false; used = 0; start = end+1;
    }
  }
  if (!skip && used) consume(line.toString('utf8',0,used));
  for (const [k,h] of latency) stats.latency[k] = quantiles(h);
  // First bounded cohort only; orphan feedback and terminal conflicts never inflate rates.
  const f = { trackedRootLimit: MAX_ROOTS, untrackedEvents, offered: 0, confirmed: 0, cancelled: 0, expired: 0, noFeedback: 0, conflicts: 0, missingOffer: 0 };
  for (const bits of roots.values()) {
    if (!(bits & 1)) { f.missingOffer++; continue; }
    f.offered++;
    const feedback = bits & 6;
    if (feedback === 6) f.conflicts++;
    else if (feedback === 2) f.confirmed++;
    else if (feedback === 4) f.cancelled++;
    else { f.noFeedback++; if (bits & 8) f.expired++; }
  }
  stats.feedback = { ...f, confirmationRateOfOffers: fraction(f.confirmed, f.offered), cancellationRateOfOffers: fraction(f.cancelled, f.offered),
    noFeedbackRateOfOffers: fraction(f.noFeedback, f.offered), confirmedAmongResponded: fraction(f.confirmed, f.confirmed + f.cancelled),
    cancelledAmongResponded: fraction(f.cancelled, f.confirmed + f.cancelled) };
  return stats;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await intentReport(process.stdin), null, 2)); }
  catch { console.error('Unable to read intent event stream'); process.exitCode = 1; }
}
