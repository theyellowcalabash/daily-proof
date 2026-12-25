import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createApp } from './app.ts';
import { googleVerifier } from './auth.ts';
import { openDb } from './db.ts';
import { seedDemo } from './seed.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

const env = process.env;
const production = env.NODE_ENV === 'production';
const demo = process.argv.includes('--demo');
if (production && demo) {
  console.error('Demo mode lets anyone sign in as anyone, so it is disabled when NODE_ENV=production.');
  process.exit(1);
}

const number = (name: string, fallback: number): number => {
  const value = env[name] ? Number(env[name]) : fallback;
  if (!Number.isFinite(value) || value < 0) {
    console.error(`${name} must be a number.`);
    process.exit(1);
  }
  return value;
};

const port = number('PORT', 3000);
const dataDir = path.resolve(demo ? 'data-demo' : (env.DATA_DIR ?? 'data'));
mkdirSync(dataDir, { recursive: true });
const db = openDb(path.join(dataDir, 'app.db'));
if (demo) await seedDemo(db, dataDir);

const googleClientId = env.GOOGLE_CLIENT_ID?.trim() || null;
if (!googleClientId && !demo) console.warn('GOOGLE_CLIENT_ID is not set, so nobody can sign in yet. See README.md, or run "npm run demo" to try the app.');

const { app, hub, media } = createApp({
  db,
  dataDir,
  googleClientId,
  verifyGoogle: googleClientId ? googleVerifier(googleClientId) : null,
  devLogin: demo,
  secureCookies: production,
  trustProxy: number('TRUST_PROXY', production ? 1 : 0),
  maxUploadBytes: number('MAX_UPLOAD_MB', 500) * 1048576,
  compressVideos: env.COMPRESS_VIDEOS !== 'false',
  webDir: 'dist',
});

const server = app.listen(port, (error?: Error) => {
  if (error) {
    console.error(`Could not start on port ${port}: ${error.message}`);
    process.exit(1);
  }
  console.log(`Daily Proof is running at http://localhost:${port}${demo ? ' (demo data)' : ''}`);
  if (!media.compresses) console.log('Videos are stored as uploaded. Install ffmpeg to shrink them and remove location data.');
});
// Long enough for a large video on a slow phone connection. Node's default is 5 minutes.
server.requestTimeout = 60 * 60_000;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    hub.close();
    media.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
