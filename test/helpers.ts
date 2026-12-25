import { readFileSync } from 'node:fs';
import { createApi } from '../api/app.ts';
import type { GroupEvent } from '../api/http.ts';
import { localDb, localFiles } from '../api/local.ts';

export const video = readFileSync(new URL('../api/demo.mp4', import.meta.url));

// One database for the whole file, emptied for each test, because starting one takes most of a second.
const db = await localDb();
const tables = (await db.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'app'")).map((r) => r.t);

/** The real rules on an in-memory Postgres. The token "Ada" signs you in as Ada. */
export async function startServer(at = '2026-03-02T12:00:00Z') {
  await db.query(`TRUNCATE ${tables.join(', ')}`);
  const files = localFiles();
  const clock = { now: Date.parse(at) };
  const events: [string, GroupEvent][] = [];
  const api = createApi({
    db,
    files,
    now: () => clock.now,
    identify: async (token) => (/^[A-Z]/.test(token) ? { id: `id-${token}`, email: `${token.toLowerCase()}@example.com`, name: token } : null),
    notify: async (group, event) => void events.push([group, event]),
  });

  class Client {
    id = '';
    token: string;
    constructor(token: string) { this.token = token; }
    async send(method: string, url: string, body?: unknown) {
      const res = await api.handle(new Request(`http://test/api${url}`, { method, headers: { authorization: `Bearer ${this.token}` }, body: body ? JSON.stringify(body) : undefined }));
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
    }
    /** Like send, but fails the test if the server refuses. */
    async ok<T = any>(method: string, url: string, body?: unknown): Promise<T> {
      const r = await this.send(method, url, body);
      if (r.status >= 300) throw new Error(`${method} ${url} gave ${r.status}: ${JSON.stringify(r.body)}`);
      return r.body as T;
    }
    /** Both steps of proving a day with a video. Returns the status of whichever step ended it. */
    async upload(day: string, file: Uint8Array = video): Promise<number> {
      const ticket = await this.send('POST', `${day}/upload`, { size: file.length });
      if (ticket.status !== 200) return ticket.status;
      files.stored.set(ticket.body.path, file); // the browser sends the file straight to storage
      return (await this.send('PUT', `${day}/video`, { path: ticket.body.path })).status;
    }
  }

  return {
    db, clock, events, api,
    stored: files.stored,
    client: (token: string) => new Client(token),
    async signIn(name: string) {
      const c = new Client(name);
      c.id = (await c.ok('GET', '/me')).id;
      return c;
    },
    setTime: (iso: string) => { clock.now = Date.parse(iso); },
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
