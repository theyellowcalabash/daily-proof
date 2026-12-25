import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Report, UploadTicket } from '../../shared/api.ts';
import type { ISODate } from '../../shared/dates.ts';
import { api, refreshGroup } from './api.ts';
import { useApp } from './App.tsx';
import { backend } from './backend.ts';
import { celebrate, isMilestone } from './celebrate.ts';
import { toast } from './toast.tsx';
import { shortDate } from './ui.tsx';

interface Upload { date: ISODate; preparing: boolean; progress: number }
interface UploadContext { upload: Upload | null; start: (date: ISODate, file: File) => void; cancel: () => void }

const ACCEPTED = ['video/mp4', 'video/quicktime', 'video/webm'];

const Context = createContext<UploadContext | null>(null);
export const useUpload = () => useContext(Context)!;

/** Holds the running upload above the pages, so moving around the app does not interrupt it. */
export function UploadProvider({ children }: { children: ReactNode }) {
  const { me, group } = useApp();
  const [upload, setUpload] = useState<Upload | null>(null);
  const job = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!upload) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [upload]);

  useEffect(() => () => job.current?.abort(), []);

  const succeed = async (date: ISODate) => {
    void refreshGroup(group.id);
    const report = await api<Report>('GET', `/groups/${group.id}/reports/${me.id}?range=all`).catch(() => null);
    const streak = report?.currentStreak ?? 0;
    void celebrate(isMilestone(streak));
    toast(streak > 1 ? `${shortDate(date)} is done. That's ${streak} in a row!` : `${shortDate(date)} is done. Nice work!`, 'success');
  };

  const start = async (date: ISODate, file: File) => {
    if (job.current) return toast('Wait for the current upload to finish first.', 'error');
    if (file.type && !file.type.startsWith('video/')) return toast('Please choose a video.', 'error');
    const current = new AbortController();
    const { signal } = current;
    job.current = current;
    setUpload({ date, preparing: true, progress: 0 });
    const awake = await navigator.wakeLock?.request('screen').catch(() => null); // phones stop working on it once the screen is off
    try {
      const { shrink } = await import('./shrink.ts');
      const video = await shrink(file, (progress) => !signal.aborted && setUpload({ date, preparing: true, progress }), signal);
      const day = `/groups/${group.id}/days/${date}`;
      const ticket = await api<UploadTicket>('POST', `${day}/upload`, { size: video.size });
      await send(ticket, video, (progress) => setUpload({ date, preparing: false, progress }), signal);
      await api('PUT', `${day}/video`, { path: ticket.path });
      void succeed(date);
    } catch (e) {
      if (!signal.aborted) toast((e as Error).message, 'error');
    } finally {
      void awake?.release();
      job.current = null;
      setUpload(null);
    }
  };

  return <Context value={{ upload, start, cancel: () => job.current?.abort() }}>{children}</Context>;
}

/** Sends a video straight to storage. */
const send = (ticket: UploadTicket, video: Blob, onProgress: (share: number) => void, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest(); // fetch can't report how much has been sent
    xhr.open('PUT', backend.files + ticket.url);
    xhr.setRequestHeader('content-type', ACCEPTED.includes(video.type) ? video.type : 'video/mp4');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error('The upload did not work. Please try again.')));
    xhr.onerror = () => reject(new Error('The connection dropped before the video finished. Please try again.'));
    xhr.onabort = () => reject(new Error('Cancelled.'));
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(video);
  });
