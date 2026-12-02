// Stable diagnostic vocabulary: old journals remain readable after native spawn migration.
const checks = new Set(['known-not-array','response-shape','scope-forbidden','list-repeated','read-not-listed','read-repeated','session-arguments','duplicate-not-known','skip-reason','clarify-question','note-text','note-tags','sources-count','source-not-read','source-repeated','quote-unsafe','quote-length','quote-not-found','save-target-forbidden','update-target-mismatch']);
export const isInvalidCheck = value => checks.has(value);
