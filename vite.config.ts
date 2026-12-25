import { copyFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const root = new URL('./web/', import.meta.url).pathname;

export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  const supabase = demo ? '' : loadEnv(mode, root).VITE_SUPABASE_URL ?? '';
  // GitHub Pages can't send headers, so the page carries its own security policy.
  const policy = {
    'default-src': `'self'`,
    'script-src': `'self' https://accounts.google.com/gsi/client`,
    'style-src': `'self' 'unsafe-inline' https://accounts.google.com/gsi/style`,
    'frame-src': 'https://accounts.google.com/gsi/',
    'connect-src': `'self' ${supabase} ${supabase.replace(/^http/, 'ws')} https://accounts.google.com/gsi/`,
    'img-src': `'self' data:`,
    'media-src': `'self' ${supabase}`,
    'object-src': `'none'`,
    'base-uri': `'none'`,
  };
  return {
    root,
    base: demo ? '/' : '/daily-proof/', // the name of the repository
    plugins: [
      react(),
      {
        name: 'pages',
        apply: 'build',
        transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: Object.entries(policy).map(([k, v]) => `${k} ${v}`).join('; ').replace(/ +/g, ' ') }, injectTo: 'head-prepend' }],
        // GitHub Pages shows 404.html for addresses it doesn't know, and the app then opens the right page.
        writeBundle: ({ dir }) => copyFileSync(`${dir}/index.html`, `${dir}/404.html`),
      },
    ],
    build: { outDir: demo ? '../dist-demo' : '../dist', emptyOutDir: true },
    server: { port: 5173, proxy: Object.fromEntries(['/api', '/demo', '/files'].map((path) => [path, 'http://localhost:3000'])) },
  };
});
