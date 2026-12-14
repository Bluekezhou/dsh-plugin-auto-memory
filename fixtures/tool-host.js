import { createRequire } from 'node:module';
import { join } from 'node:path';

// No profile or persistent provider: only the Cordis services needed by tools.
export async function toolHost(t) {
  const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const { Context } = require('@deepseek-ai/cordis');
  const ctx = new Context();
  const prompt = require('@deepseek-ai/dsh-system-prompt').default;
  const plugins = [];
  const mount = async plugin => {
    const handle = ctx.plugin(plugin);
    plugins.push(handle);
    await handle;
  };
  t.after(async () => { for (const handle of plugins.reverse()) await handle.dispose(); });
  const { SessionDataService } = require('@deepseek-ai/dsh-session-data');
  new SessionDataService(ctx);
  await mount(require('@deepseek-ai/dsh-session-projection').SessionProjectionRegistry);
  await mount(prompt);
  await mount(require('@deepseek-ai/dsh-tools').default);
  return { ctx, ...require('@deepseek-ai/dsh-scope') };
}
