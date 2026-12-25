// The whole app on this computer with invented people, for trying it out and for working on it. Nothing is kept.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { createApi } from './app.ts';
import type { GroupEvent } from './http.ts';
import { localDb, localFiles } from './local.ts';
import { seedDemo } from './seed.ts';

const PORT = Number(process.env.PORT ?? 3000);
const SITE = new URL('../dist-demo/', import.meta.url).pathname;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };

const db = await localDb();
const files = localFiles();
const video = readFileSync(new URL('./demo.mp4', import.meta.url));
await seedDemo(db, (path) => { files.stored.set(path, video); return video.length; });

const listeners = new Map<ServerResponse, string>();
const api = createApi({
  db,
  files,
  // There are no passwords here. You are whoever you pick.
  identify: async (id) => (await db.query<{ id: string; email: string; name: string }>('SELECT id, email, name FROM users WHERE id = $1', [id]))[0] ?? null,
  notify: async (groupId: string, event: GroupEvent) => {
    for (const [res, id] of listeners) if (id === groupId) res.write(`data: ${JSON.stringify(event)}\n\n`);
  },
});

const read = async (req: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part);
  return Buffer.concat(parts);
};

async function respond(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url!, 'http://localhost');
  const path = decodeURIComponent(url.pathname);
  if (path.startsWith('/api/')) {
    const body = req.method === 'GET' ? undefined : new Uint8Array(await read(req));
    const answer = await api.handle(new Request(url, { method: req.method, headers: { authorization: req.headers.authorization ?? '' }, body }));
    return void res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(await answer.text());
  }
  if (path === '/demo/people') {
    return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await db.query('SELECT id, name FROM users ORDER BY created_at')));
  }
  if (path.startsWith('/demo/events/')) {
    listeners.set(res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }), path.slice('/demo/events/'.length));
    res.write(':\n\n');
    return void res.on('close', () => listeners.delete(res));
  }
  if (path.startsWith('/files/')) {
    const key = path.slice('/files/'.length);
    if (req.method === 'PUT') {
      files.stored.set(key, await read(req));
      return void res.writeHead(200).end();
    }
    const file = files.stored.get(key);
    if (!file) return void res.writeHead(404).end();
    // Browsers ask for videos in parts, so that they can skip around.
    const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '') ?? [];
    const start = Number(from ?? 0);
    const end = Math.min(Number(to || Infinity), file.length - 1);
    return void res.writeHead(from ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': end - start + 1, ...(from ? { 'content-range': `bytes ${start}-${end}/${file.length}` } : {}) }).end(file.subarray(start, end + 1));
  }
  let page = join(SITE, normalize(path));
  if (!existsSync(page) || !statSync(page).isFile()) page = join(SITE, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(page)] ?? 'application/octet-stream' });
  createReadStream(page).pipe(res);
}

createServer((req, res) => {
  respond(req, res).catch((e: unknown) => {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Daily Proof demo: http://localhost:${PORT}`));
