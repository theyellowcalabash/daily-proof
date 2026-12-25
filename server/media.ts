import { execFile, spawnSync, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { constants, setPriority } from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request } from 'express';
import { newId, type DB } from './db.ts';
import { HttpError } from './http.ts';

type Sniffer = (head: Buffer) => string | null;

/** Identifies a video by its contents, because file names and declared types can't be trusted. */
export const sniffVideo: Sniffer = (head) => {
  if (head.length < 12) return null;
  if (head.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
  const box = head.toString('latin1', 4, 8);
  if (box === 'ftyp') {
    const brand = head.toString('latin1', 8, 12);
    if (/^(hei|hev|mif1|msf1|avi[fs]|M4A)/.test(brand)) return null; // HEIC/AVIF photos and audio
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  return ['moov', 'mdat', 'wide', 'free', 'skip'].includes(box) ? 'video/quicktime' : null;
};

/** Profile pictures are always sent as JPEG, because the web app crops and shrinks them first. */
export const sniffJpeg: Sniffer = (head) => (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff ? 'image/jpeg' : null);

const megabytes = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;

export class Media {
  readonly videos: string;
  readonly avatars: string;
  #tmp: string;
  #db: DB;
  #ffmpeg: boolean;
  #queue: string[] = [];
  #running: Promise<void> | null = null;
  #child: ChildProcess | null = null;
  #stopped = false;
  /** Videos that were being converted when the server died, so converting them again could kill it again. */
  #risky = new Set<string>();

  constructor(dataDir: string, db: DB, compress: boolean) {
    this.videos = path.join(dataDir, 'videos');
    this.avatars = path.join(dataDir, 'avatars');
    this.#tmp = path.join(dataDir, 'tmp');
    for (const dir of [this.videos, this.avatars, this.#tmp]) mkdirSync(dir, { recursive: true });
    for (const file of readdirSync(this.#tmp)) {
      if (file.endsWith('.mp4')) this.#risky.add(file.slice(0, -4));
      rmSync(path.join(this.#tmp, file), { force: true });
    }
    this.#db = db;
    this.#ffmpeg = compress && spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
    // Pick up anything that was waiting when the server last stopped.
    if (this.#ffmpeg) {
      const waiting = db.prepare('SELECT video FROM completions WHERE video IS NOT NULL AND video_ready = 0').all() as { video: string }[];
      for (const { video } of waiting) this.compress(video);
    }
  }

  get compresses(): boolean {
    return this.#ffmpeg;
  }

  /** Streams a request body to disk, enforcing the size limit and checking the real file type. */
  async receive(req: Request, dir: string, maxBytes: number, sniff: Sniffer, wrongType: string): Promise<{ file: string; type: string }> {
    const tooLarge = () => new HttpError(413, `That file is too large. The limit is ${megabytes(maxBytes)}.`);
    if (Number(req.headers['content-length'] ?? 0) > maxBytes) throw tooLarge();
    const file = newId();
    const tmp = path.join(this.#tmp, file);
    let size = 0;
    let head = Buffer.alloc(0);
    let type: string | null = null;
    const check = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        if (size > maxBytes) return done(tooLarge());
        if (!type) {
          head = Buffer.concat([head, chunk.subarray(0, 32)]);
          if (head.length >= 12 && !(type = sniff(head))) return done(new HttpError(415, wrongType));
        }
        done(null, chunk);
      },
    });
    try {
      await pipeline(req, check, createWriteStream(tmp, { flags: 'wx' }));
      if (!type) throw new HttpError(415, wrongType);
      await rename(tmp, path.join(dir, file));
      return { file, type };
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  async discard(dir: string, file: string | null): Promise<void> {
    if (file) await rm(path.join(dir, file), { force: true });
  }

  /**
   * Queues a video to be converted to a 720p MP4 that plays in every browser.
   * This also strips metadata, which on phones includes the place it was filmed.
   */
  compress(file: string): void {
    if (!this.#ffmpeg) return;
    this.#queue.push(file);
    this.#running ??= this.#work().finally(() => (this.#running = null));
  }

  /** Resolves once the queue is empty. */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  /** Ends a conversion cleanly when the server is told to stop. It starts over next time. */
  stop(): void {
    this.#stopped = true;
    this.#queue = [];
    this.#child?.kill('SIGKILL');
    for (const file of readdirSync(this.#tmp)) if (file.endsWith('.mp4')) rmSync(path.join(this.#tmp, file), { force: true });
  }

  #ffmpegRun(args: string[]): Promise<Error | null> {
    return new Promise((resolve) => {
      this.#child = execFile('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file', ...args], { timeout: 60 * 60_000 }, (e) => {
        this.#child = null;
        resolve(e);
      });
      try {
        // Keep the site quick while a video converts.
        if (this.#child.pid) setPriority(this.#child.pid, constants.priority.PRIORITY_LOW);
      } catch {
        // It already finished, or the system doesn't allow it.
      }
    });
  }

  async #work(): Promise<void> {
    for (let file; !this.#stopped && (file = this.#queue.shift()); ) {
      const input = path.join(this.videos, file);
      const output = path.join(this.#tmp, `${file}.mp4`);
      const from = ['-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1'];
      const to = ['-movflags', '+faststart', output];
      // One thread each, because every extra thread holds more frames and small servers run out of memory.
      const convert = ['-filter_threads', '1', '-threads', '1', ...from,
        '-vf', "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30",
        '-c:v', 'libx264', '-threads', '1', '-preset', 'veryfast', '-crf', '27', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', ...to];
      let error = this.#risky.delete(file) ? new Error('The server stopped during the last attempt.') : await this.#ffmpegRun(convert);
      if (this.#stopped) return;
      if (error) {
        console.warn(`Could not compress video ${file}: ${error.message.split('\n').at(1) ?? error.message}`);
        // Removing the location data alone takes very little work.
        error = await this.#ffmpegRun([...from, '-c', 'copy', ...to]);
        if (this.#stopped) return;
      }
      if (error) {
        // Keep the original so the proof is never lost.
        await rm(output, { force: true });
        this.#db.prepare('UPDATE completions SET video_ready = 1 WHERE video = ?').run(file);
        continue;
      }
      const stored = newId();
      await rename(output, path.join(this.videos, stored));
      const { changes } = this.#db.prepare("UPDATE completions SET video = ?, video_type = 'video/mp4', video_ready = 1 WHERE video = ?").run(stored, file);
      await rm(input, { force: true });
      if (!changes) await rm(path.join(this.videos, stored), { force: true }); // removed while converting
    }
  }
}
