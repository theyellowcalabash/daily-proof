import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../server/app.ts';
import { googleVerifier } from '../server/auth.ts';
import { openDb } from '../server/db.ts';

export const CLIENT_ID = 'test-client.apps.googleusercontent.com';
export const video = readFileSync(new URL('../server/data/demo.mp4', import.meta.url));

const google = await generateKeyPair('RS256');
const stranger = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(google.publicKey)), kid: 'k1', alg: 'RS256' }] });

export interface TokenOptions { nonce: string; sub?: string; email?: string; name?: string; audience?: string; issuer?: string; verified?: boolean; expires?: string; forged?: boolean }

/** Signs a token the way Google would, using a test key. */
export const signToken = (o: TokenOptions) =>
  new SignJWT({ email: o.email ?? 'ada@example.com', email_verified: o.verified ?? true, name: o.name ?? 'Ada', nonce: o.nonce })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(o.sub ?? 'sub-ada')
    .setIssuer(o.issuer ?? 'https://accounts.google.com')
    .setAudience(o.audience ?? CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime(o.expires ?? '1h')
    .sign((o.forged ? stranger : google).privateKey);

export async function startServer(at = '2026-03-02T12:00:00Z', extra: { maxUploadBytes?: number; compressVideos?: boolean } = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'daily-proof-'));
  const db = openDb(path.join(dataDir, 'app.db'));
  const clock = { now: Date.parse(at) };
  const { app, hub, media } = createApp({ db, dataDir, googleClientId: CLIENT_ID, verifyGoogle: googleVerifier(CLIENT_ID, keys), now: () => clock.now, compressVideos: false, ...extra });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  class Client {
    cookies = new Map<string, string>();
    id = '';
    async send(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
      const raw = body instanceof Uint8Array;
      const res = await fetch(base + url, {
        method,
        headers: { 'x-daily-proof': '1', cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
        body: raw ? (body as Uint8Array<ArrayBuffer>) : body ? JSON.stringify(body) : undefined,
      });
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const [k, v] = pair!.split('=') as [string, string];
        if (v) this.cookies.set(k, v);
        else this.cookies.delete(k);
      }
      const isJson = res.headers.get('content-type')?.includes('json');
      return { status: res.status, headers: res.headers, body: isJson ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    }
    /** Like send, but fails the test if the server refuses. */
    async ok<T = any>(method: string, url: string, body?: unknown): Promise<T> {
      const r = await this.send(method, url, body);
      if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
      return r.body as T;
    }
    async signIn(name: string) {
      const { nonce } = await this.ok('POST', '/auth/nonce');
      const sub = `sub-${name}`;
      await this.ok('POST', '/auth/google', { credential: await signToken({ nonce, sub, name, email: `${name.toLowerCase()}@example.com` }) });
      this.id = (await this.ok('GET', '/me')).id;
      return this;
    }
  }

  return {
    db, clock, media, dataDir,
    client: () => new Client(),
    signIn: (name: string) => new Client().signIn(name),
    setTime: (iso: string) => { clock.now = Date.parse(iso); },
    async stop() {
      hub.close();
      await media.idle();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export const pushUps = (target = 50) => ({ plan: { format: 'same', exerciseId: 'push-ups', goal: { type: 'reps', target } } });

/** A group in UTC with an admin and members, and a push-up challenge running from today. */
export async function startGroup(server: Awaited<ReturnType<typeof startServer>>, month: string, ...names: string[]) {
  const admin = await server.signIn('Ada');
  const { id } = await admin.ok('POST', '/groups', { name: 'Test group', timezone: 'UTC' });
  const g = `/groups/${id}`;
  const { inviteCode } = await admin.ok('GET', g);
  const members = [];
  for (const name of names) {
    const c = await server.signIn(name);
    await c.ok('POST', '/groups/join', { code: inviteCode.toLowerCase() });
    members.push(c);
  }
  await admin.ok('POST', `${g}/votes/${month}/nominations`, pushUps());
  await admin.ok('POST', `${g}/votes/${month}/close`);
  return { g, admin, members, inviteCode: inviteCode as string };
}
