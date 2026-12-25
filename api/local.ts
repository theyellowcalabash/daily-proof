import { readFileSync } from 'node:fs';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type { Db, Files } from './http.ts';

type Queryable = Pick<PGlite | Transaction, 'query'>;

/** A real Postgres that lives in memory, for the demo and the tests. */
export async function localDb(): Promise<Db & { close(): Promise<void> }> {
  const pg = await PGlite.create();
  await pg.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  const query = (on: Queryable): Db['query'] => async <T>(sql: string, params: unknown[] = []) => (await on.query<T>(sql, params)).rows;
  return {
    query: query(pg),
    transaction: (work) => pg.transaction((tx) => work({ query: query(tx), transaction: () => Promise.reject(new Error('Already in a transaction')) })) as Promise<any>,
    close: () => pg.close(),
  };
}

/** Video storage in memory, with the same rules as the real one: links are private and nothing is overwritten. */
export function localFiles() {
  const stored = new Map<string, Uint8Array>();
  const files: Files = {
    uploadUrl: async (path) => `/files/${path}`,
    watchUrl: async (path) => `/files/${path}`,
    inspect: async (path) => {
      const file = stored.get(path);
      return file ? { size: file.length, head: file.subarray(0, 32) } : null;
    },
    remove: async (paths) => { for (const p of paths) stored.delete(p); },
  };
  return { ...files, stored };
}
