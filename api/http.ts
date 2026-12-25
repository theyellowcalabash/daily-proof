import type { ISODate } from '../shared/dates.ts';

/** An error whose message is safe and useful to show to the person using the app. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function text(value: unknown, label: string, max: number): string {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!s) throw new HttpError(400, `${label} can't be empty.`);
  if (s.length > max) throw new HttpError(400, `${label} can be at most ${max} characters.`);
  return s;
}

/** The parts of Postgres the app uses, so it runs on Supabase, in tests and in the demo alike. */
export interface Db {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(work: (db: Db) => Promise<T>): Promise<T>;
}

/** Private video storage. Browsers send and fetch files directly, using links that expire. */
export interface Files {
  uploadUrl(path: string): Promise<string>;
  watchUrl(path: string): Promise<string>;
  /** The size and first bytes of a stored file, or null if it isn't there. */
  inspect(path: string): Promise<{ size: number; head: Uint8Array } | null>;
  remove(paths: string[]): Promise<void>;
}

export interface GroupEvent {
  kind: 'done' | 'request' | 'update';
  userId?: string;
  date?: ISODate;
}

export interface Identity {
  id: string;
  email: string;
  name: string;
}

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

/** 24 random hexadecimal characters. */
export const newId = (): string => [...random(12)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Ten characters without look-alikes (no 0/O, 1/I/L), about 49 bits. */
export function newInviteCode(): string {
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  let code = '';
  while (code.length < 10) {
    for (const b of random(16)) if (b < 248 && code.length < 10) code += alphabet[b % 31];
  }
  return code;
}

/** Recognises a video by its contents, because file names and declared types can't be trusted. */
export function isVideo(head: Uint8Array): boolean {
  if (head.length < 12) return false;
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return true; // WebM
  const ascii = String.fromCharCode(...head.subarray(4, 12));
  if (ascii.startsWith('ftyp')) return !/^(hei|hev|mif1|msf1|avi[fs]|M4A)/.test(ascii.slice(4)); // not HEIC or AVIF photos, or audio
  return ['moov', 'mdat', 'wide', 'free', 'skip'].includes(ascii.slice(0, 4)); // older QuickTime files
}
