// Bundles the function into one file, so Supabase has nothing to download or resolve when it starts.
import { build } from 'esbuild';

const builtins = ['crypto', 'diagnostics_channel', 'fs', 'net', 'os', 'perf_hooks', 'stream', 'tls', 'util'];
await build({
  entryPoints: ['api/edge.ts'],
  outfile: 'supabase/functions/api/index.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  external: ['node:*'],
  alias: Object.fromEntries(builtins.map((b) => [b, `node:${b}`])), // Deno needs the full name
  // Things Node always has, and Supabase's runtime only has when asked.
  banner: {
    js: `import { Buffer } from 'node:buffer'; import process from 'node:process'; import * as timers from 'node:timers';
globalThis.Buffer ??= Buffer; globalThis.process ??= process; globalThis.setImmediate ??= timers.setImmediate; globalThis.clearImmediate ??= timers.clearImmediate;`,
  },
  logLevel: 'warning',
});
