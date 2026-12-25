import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Report } from '../../shared/api.ts';
import type { ISODate } from '../../shared/dates.ts';
import { api, refreshGroup, useConfig } from './api.ts';
import { useApp } from './App.tsx';
import { celebrate, isMilestone } from './celebrate.ts';
import { toast } from './toast.tsx';
import { shortDate } from './ui.tsx';

interface Upload { date: ISODate; progress: number }
interface UploadContext { upload: Upload | null; start: (date: ISODate, file: File) => void; cancel: () => void }

const Context = createContext<UploadContext | null>(null);
export const useUpload = () => useContext(Context)!;

/** Holds the running upload above the pages, so moving around the app does not interrupt it. */
export function UploadProvider({ children }: { children: ReactNode }) {
  const { me, group } = useApp();
  const maxMb = useConfig().data?.maxUploadMb ?? 500;
  const [upload, setUpload] = useState<Upload | null>(null);
  const request = useRef<XMLHttpRequest | null>(null);

  useEffect(() => {
    if (!upload) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [upload]);

  useEffect(() => () => request.current?.abort(), []);

  const succeed = async (date: ISODate) => {
    void refreshGroup(group.id);
    const report = await api<Report>('GET', `/groups/${group.id}/reports/${me.id}?range=all`).catch(() => null);
    const streak = report?.currentStreak ?? 0;
    void celebrate(isMilestone(streak));
    toast(streak > 1 ? `${shortDate(date)} is done. That's ${streak} in a row!` : `${shortDate(date)} is done. Nice work!`, 'success');
  };

  const start = (date: ISODate, file: File) => {
    if (request.current) return toast('Wait for the current upload to finish first.', 'error');
    if (file.type && !file.type.startsWith('video/')) return toast('Please choose a video.', 'error');
    if (file.size > maxMb * 1048576) return toast(`That video is too large. The limit is ${maxMb} MB, so try a shorter clip.`, 'error');
    const xhr = new XMLHttpRequest();
    request.current = xhr;
    const finish = (error?: string) => {
      request.current = null;
      setUpload(null);
      if (error) toast(error, 'error');
    };
    xhr.open('PUT', `/api/groups/${group.id}/days/${date}/video`);
    xhr.setRequestHeader('x-daily-proof', '1');
    xhr.setRequestHeader('content-type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && setUpload({ date, progress: e.loaded / e.total });
    xhr.onload = () => {
      if (xhr.status < 300) {
        finish();
        void succeed(date);
        return;
      }
      let message = xhr.status === 413 ? 'That video is too large for this site. Try a shorter clip.' : 'The upload did not work. Please try again.';
      try { message = JSON.parse(xhr.responseText).error ?? message; } catch { /* not JSON */ }
      finish(message);
    };
    xhr.onerror = () => finish('The connection dropped before the video finished. Please try again.');
    xhr.onabort = () => finish();
    setUpload({ date, progress: 0 });
    xhr.send(file);
  };

  return <Context value={{ upload, start, cancel: () => request.current?.abort() }}>{children}</Context>;
}
