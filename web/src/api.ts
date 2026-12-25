import { keepPreviousData, QueryClient, useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import type { Config, Group, Me, MonthView, Report, VoteView } from '../../shared/api.ts';
import type { ExerciseSummary } from '../../shared/plan.ts';
import { toast } from './toast.tsx';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const raw = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'x-daily-proof': '1', ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}) },
      body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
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

export const useConfig = () => useQuery({ queryKey: ['config'], queryFn: () => api<Config>('GET', '/config'), staleTime: Infinity });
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
export const useExercises = () => useQuery({ queryKey: ['exercises'], queryFn: () => api<ExerciseSummary[]>('GET', '/exercises'), staleTime: Infinity });
export const useExercise = (id: string | null) =>
  useQuery({ queryKey: ['exercise', id], queryFn: () => api<ExerciseSummary & { how: string[] }>('GET', `/exercises/${id}`), enabled: !!id, staleTime: Infinity });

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
