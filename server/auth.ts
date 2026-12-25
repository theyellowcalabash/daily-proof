import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { DB } from './db.ts';
import { HttpError, readCookie } from './http.ts';

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
}
export type GoogleVerifier = (credential: string, nonce: string) => Promise<GoogleIdentity>;

const GOOGLE_KEYS = 'https://www.googleapis.com/oauth2/v3/certs';

/** Checks that an ID token was signed by Google, for this app, for this sign-in attempt. */
export function googleVerifier(clientId: string, keys: JWTVerifyGetKey = createRemoteJWKSet(new URL(GOOGLE_KEYS))): GoogleVerifier {
  return async (credential, nonce) => {
    const { payload } = await jwtVerify(credential, keys, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: clientId,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'exp', 'nonce'],
    });
    if (payload.nonce !== nonce) throw new Error('Nonce mismatch');
    if (payload.email_verified !== true || typeof payload.email !== 'string') throw new Error('Email not verified');
    const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : payload.email.split('@')[0]!;
    return { sub: payload.sub!, email: payload.email, name: name.slice(0, 40) };
  };
}

const SESSION_COOKIE = 'dp_session';
const NONCE_COOKIE = 'dp_nonce';
const SESSION_MS = 30 * 86_400_000;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export class Sessions {
  #db: DB;
  #secure: boolean;
  #now: () => number;
  constructor(db: DB, secure: boolean, now: () => number) {
    this.#db = db;
    this.#secure = secure;
    this.#now = now;
  }

  #cookie(maxAge: number) {
    return { httpOnly: true, sameSite: 'lax', secure: this.#secure, path: '/', maxAge } as const;
  }

  start(res: Response, userId: string): void {
    const token = randomBytes(32).toString('base64url');
    this.#db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(this.#now());
    this.#db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash(token), userId, this.#now() + SESSION_MS);
    res.cookie(SESSION_COOKIE, token, this.#cookie(SESSION_MS));
  }

  /** Who is signed in. Sessions last 30 days from the last visit, so regular users stay signed in. */
  userId(req: Request, res: Response): string | null {
    const token = readCookie(req, SESSION_COOKIE);
    if (!token) return null;
    const row = this.#db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?').get(hash(token), this.#now()) as { user_id: string; expires_at: number } | undefined;
    if (!row) return null;
    if (row.expires_at - this.#now() < SESSION_MS - 86_400_000) {
      this.#db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(this.#now() + SESSION_MS, hash(token));
      res.cookie(SESSION_COOKIE, token, this.#cookie(SESSION_MS));
    }
    return row.user_id;
  }

  end(req: Request, res: Response): void {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) this.#db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(token));
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  /** Ties a Google sign-in to the browser that started it, so a stolen token can't be replayed. */
  issueNonce(res: Response): string {
    const nonce = randomBytes(24).toString('base64url');
    res.cookie(NONCE_COOKIE, nonce, this.#cookie(3_600_000));
    return nonce;
  }

  takeNonce(req: Request, res: Response): string {
    const nonce = readCookie(req, NONCE_COOKIE);
    res.clearCookie(NONCE_COOKIE, { path: '/' });
    if (!nonce) throw new HttpError(400, 'That sign-in attempt expired. Please try again.');
    return nonce;
  }
}
