// Preset-level contribution of auto-memory-dreamer. Agents of this preset inherit
// nothing: not even host tools, and also when a blank session selects the preset in
// place. The Dream tools themselves are registered on each agent's own scope by the
// main entry (dream.js), which a plugin reload can replace.
export const inject=['tools'];
export function apply(ctx){ ctx.get('tools').restrict({ allow: [] }); }
