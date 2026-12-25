import { keepPreviousData, QueryClient, useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import type { Group, Me, MonthView, Report, VoteView } from '../../shared/api.ts';
import { backend } from './backend.ts';
import { toast } from './toast.tsx';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    const token = await backend.token();
    if (!token) throw new ApiError(401, 'Please sign in.');
    res = await fetch(backend.api + path, {
      method,
      headers: { ...backend.headers, authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'Something went wrong. Please try again.');
  return data as T;
}

export const queries = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: (count, e) => count < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500) } },
});

/** Refetches everything about a group. */
export const refreshGroup = (groupId: string) => queries.invalidateQueries({ queryKey: ['g', groupId] });

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/me') });
export const useGroup = (id: string) => useQuery({ queryKey: ['g', id, 'group'], queryFn: () => api<Group>('GET', `/groups/${id}`) });
export const useMonth = (id: string, month: string) =>
  useQuery({ queryKey: ['g', id, 'month', month], queryFn: () => api<MonthView>('GET', `/groups/${id}/months/${month}`) });
export const useVote = (id: string, month: string) => useQuery({ queryKey: ['g', id, 'vote', month], queryFn: () => api<VoteView>('GET', `/groups/${id}/votes/${month}`) });
export const useReport = (id: string, userId: string | null, range: string) =>
  useQuery({
    queryKey: ['g', id, 'report', userId, range],
    queryFn: () => api<Report>('GET', `/groups/${id}/reports/${userId}?range=${range}`),
    enabled: !!userId,
    placeholderData: keepPreviousData,
  });
// The exercise list is large, so it is only fetched once something needs it.
export const useExercises = () => useQuery({ queryKey: ['exercises'], queryFn: async () => (await import('../../shared/exercises.ts')).exercises, staleTime: Infinity });
export const useExercise = (id: string | null) => useExercises().data?.find((x) => x.id === id);
/** Pictures are private to the group, so they are fetched like everything else rather than by their address. */
export const usePicture = (id: string | null) =>
  useQuery({ queryKey: ['picture', id], queryFn: async () => (await api<{ image: string }>('GET', `/avatars/${id}`)).image, enabled: !!id, staleTime: Infinity, gcTime: Infinity });

/** Runs a change, shows any error as a message, and reports whether one is in progress. */
export function useAction(): [run: (fn: () => Promise<unknown>) => Promise<boolean>, busy: boolean] {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong. Please try again.', 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return [run, busy];
}
