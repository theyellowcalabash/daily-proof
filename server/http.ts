import type { Request, Response } from 'express';

/** An error whose message is safe and useful to show to the person using the app. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim());
  }
  return null;
}

export function text(value: unknown, label: string, max: number): string {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!s) throw new HttpError(400, `${label} can't be empty.`);
  if (s.length > max) throw new HttpError(400, `${label} can be at most ${max} characters.`);
  return s;
}

export interface GroupEvent {
  kind: 'done' | 'request' | 'update';
  userId?: string;
  date?: string;
}

/** Live updates over server-sent events, one channel per group. */
export class Hub {
  #channels = new Map<string, Set<{ res: Response; userId: string }>>();
  #timer = setInterval(() => {
    for (const id of this.#channels.keys()) this.#write(id, ': keep-alive\n\n');
  }, 25_000).unref();

  #write(groupId: string, text: string): void {
    for (const { res } of this.#channels.get(groupId) ?? []) if (!res.writableEnded && !res.destroyed) res.write(text);
  }

  join(groupId: string, userId: string, res: Response): void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    const entry = { res, userId };
    const set = this.#channels.get(groupId) ?? new Set();
    this.#channels.set(groupId, set.add(entry));
    // A phone dropping off the network is routine and must never take the server down.
    res.on('error', () => {});
    res.on('close', () => {
      set.delete(entry);
      if (!set.size && this.#channels.get(groupId) === set) this.#channels.delete(groupId);
    });
  }

  send(groupId: string, event: GroupEvent): void {
    this.#write(groupId, `data: ${JSON.stringify(event)}\n\n`);
  }

  /** Ends the live connection of someone who has left the group. */
  drop(groupId: string, userId: string): void {
    for (const { res, userId: id } of this.#channels.get(groupId) ?? []) if (id === userId) res.end();
  }

  close(): void {
    clearInterval(this.#timer);
    for (const set of this.#channels.values()) for (const { res } of set) res.end();
  }
}
