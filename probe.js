import { captureModel } from './engine.js';
import { recallJev } from './jev.js';

// These fixtures are the entire probe corpus. Never involve the memory DB or session history.
const preference = 'I always prefer two spaces for indentation.';
const query = 'How many spaces should I use for indentation?';

function failure(error) {
  if (['TimeoutError', 'AbortError'].includes(error?.name)) return 'TIMEOUT';
  if (/^JEV HTTP (401|403)$/u.test(error?.message)) return 'AUTH_FAILED';
  if (error?.message === 'JEV HTTP 429') return 'RATE_LIMITED';
  if (['Malformed JEV response', 'Oversized JEV response', 'Invalid JEV probability'].includes(error?.message)) return 'INVALID_RESPONSE';
  return 'UPSTREAM_ERROR';
}

// One in-flight probe across both stages per settings route, including the credential read.
export function createProbe(readSaved, getLlm) {
  let busy = false;
  return async stage => {
    const start = performance.now();
    const result = code => ({ ok: code === 'OK', stage, elapsedMs: Math.round(performance.now() - start), code });
    if (busy) return result('BUSY');
    busy = true;
    try {
      let config;
      try { config = await readSaved(stage); } catch { return result('SETTINGS_UNAVAILABLE'); }
      if (!config?.model || !(config.provider || config.baseUrl) || (stage === 'JEV' && !config.apiKey)) return result('NOT_CONFIGURED');
      if (stage === 'TAG') {
        const llm = config.provider ? getLlm() : undefined;
        if (config.provider && !llm) return result('UPSTREAM_ERROR');
        const signal = AbortSignal.timeout(15000);
        const hits = await captureModel(preference, { ...config, llm, signal });
        // captureModel fails closed: an empty result cannot distinguish rejection from invalid output.
        return result(signal.aborted ? 'TIMEOUT' : hits.length ? 'OK' : 'UPSTREAM_ERROR');
      }
      const hits = await recallJev([{ text: preference, tags: ['indentation'] }], query, config);
      return result(hits.length ? 'OK' : 'NO_MATCH');
    } catch (error) { return result(failure(error)); }
    finally { busy = false; }
  };
}
