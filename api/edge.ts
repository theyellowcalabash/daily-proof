// Runs the app's rules inside Supabase, as an Edge Function called "api".
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import postgres from 'postgres';
import { createApi } from './app.ts';
import type { Db, Files, Identity } from './http.ts';

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };
declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

const url = Deno.env.get('SUPABASE_URL')!;
const secret = (JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>).default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

// ───────────────────────────── Database ─────────────────────────────

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 3, idle_timeout: 20, connect_timeout: 10, prepare: false, connection: { search_path: 'app' }, onnotice: () => {} });
const query = (on: Pick<typeof sql, 'unsafe'>): Db['query'] => async <T>(text: string, params: unknown[] = []) => [...(await on.unsafe(text, params as any[]))] as T[];
const db: Db = {
  query: query(sql),
  transaction: (work) => sql.begin((tx) => work({ query: query(tx), transaction: () => Promise.reject(new Error('Already in a transaction')) })) as Promise<any>,
};

// ───────────────────────────── Storage ─────────────────────────────

const storage = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> => {
  const res = await fetch(`${url}/storage/v1/object/${path}`, {
    method,
    headers: { apikey: secret, authorization: `Bearer ${secret}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok && res.status !== 404 && res.status !== 400) throw new Error(`Storage answered ${res.status} to ${method} ${path.split('/')[0]}: ${await res.text()}`);
  return res;
};
const link = async (res: Response, key: 'url' | 'signedURL'): Promise<string> => {
  const body = (await res.json()) as Record<string, string>;
  if (!body[key]) throw new Error(`Storage gave no link: ${JSON.stringify(body)}`);
  return `/storage/v1${body[key]}`;
};
const files: Files = {
  uploadUrl: async (path) => link(await storage('POST', `upload/sign/videos/${path}`, {}), 'url'),
  watchUrl: async (path) => link(await storage('POST', `sign/videos/${path}`, { expiresIn: 3600 }), 'signedURL'),
  inspect: async (path) => {
    const res = await storage('GET', `authenticated/videos/${path}`, undefined, { range: 'bytes=0-31' });
    const size = Number(res.headers.get('content-range')?.split('/')[1]);
    const head = new Uint8Array(await res.arrayBuffer());
    return res.status === 206 && size ? { size, head } : null;
  },
  remove: async (paths) => {
    const res = await storage('DELETE', 'videos', { prefixes: paths });
    if (!res.ok) throw new Error(`Storage could not delete: ${await res.text()}`);
  },
};

// ───────────────────────────── Signing in ─────────────────────────────

const keys = createRemoteJWKSet(new URL(`${url}/auth/v1/.well-known/jwks.json`));

/** Accepts only people who came through Google, even if another way to sign up is switched on by mistake. */
async function identify(token: string): Promise<Identity | null> {
  let person: { id?: string; sub?: string; email?: string; app_metadata?: { providers?: string[] }; user_metadata?: { full_name?: string; name?: string } };
  try {
    if (decodeProtectedHeader(token).alg?.startsWith('HS')) {
      // Older projects sign with a shared secret, so only Supabase itself can check these.
      const res = await fetch(`${url}/auth/v1/user`, { headers: { apikey: secret, authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      person = await res.json();
    } else {
      person = (await jwtVerify(token, keys, { audience: 'authenticated' })).payload as typeof person;
    }
  } catch (e) {
    console.warn(`Sign-in refused: ${(e as Error).message}`);
    return null;
  }
  const id = person.sub ?? person.id;
  if (!id || !person.email || !person.app_metadata?.providers?.includes('google')) return null;
  return { id, email: person.email, name: (person.user_metadata?.full_name ?? person.user_metadata?.name ?? '').trim() || person.email.split('@')[0]! };
}

const { handle } = createApi({
  db,
  files,
  identify,
  // Only members of the group can listen, as set in supabase.sql.
  notify: async (groupId, event) => { await db.query('SELECT realtime.send($1::text::jsonb, $2, $3, TRUE)', [JSON.stringify(event), 'change', `group:${groupId}`]); },
  background: (work) => EdgeRuntime.waitUntil(work),
});
Deno.serve(handle);
