// Sets up or updates the Supabase side of the app: database, video storage, function and sign-in.
// Safe to run again at any time.
//
//   SUPABASE_ACCESS_TOKEN=... npm run deploy
//
// The token comes from https://supabase.com/dashboard/account/tokens.
import { readFileSync } from 'node:fs';

process.loadEnvFile('web/.env.production');
const { SUPABASE_ACCESS_TOKEN: token, VITE_SUPABASE_URL: url, VITE_GOOGLE_CLIENT_ID: google, SITE_URL: site } = process.env;
if (!token) throw new Error('Set SUPABASE_ACCESS_TOKEN first.');
const ref = new URL(url).hostname.split('.')[0];

async function call(method, path, body) {
  const form = body instanceof FormData;
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body && !form ? { 'content-type': 'application/json' } : {}) },
    body: form ? body : body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} gave ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

const sql = (file) => readFileSync(`api/${file}`, 'utf8').replaceAll('PROJECT_URL', url);
await call('POST', 'database/query', { query: `BEGIN;\n${sql('schema.sql')}\nCOMMIT;` });
await call('POST', 'database/query', { query: `BEGIN;\n${sql('supabase.sql')}\nCOMMIT;` });
console.log('Database and storage are ready.');

const form = new FormData();
form.set('metadata', JSON.stringify({ name: 'api', entrypoint_path: 'index.js', verify_jwt: false }));
form.set('file', new Blob([readFileSync('supabase/functions/api/index.js')], { type: 'application/javascript' }), 'index.js');
const { version } = await call('POST', 'functions/deploy?slug=api', form);
console.log(`Function "api" is live, version ${version}.`);

// Google is the only way in. The app needs just the client ID, because Google's button signs people in without a secret.
await call('PATCH', 'config/auth', {
  site_url: site,
  external_email_enabled: false,
  external_phone_enabled: false,
  external_anonymous_users_enabled: false,
  external_google_enabled: !!google,
  ...(google ? { external_google_client_id: google } : {}),
});
console.log(google ? 'Google sign-in is on.' : 'Google sign-in still needs VITE_GOOGLE_CLIENT_ID in web/.env.production.');
