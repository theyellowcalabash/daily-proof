import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { WEEKDAYS, dayOf, weekdayOf, type ISODate, type ISOMonth } from '../../shared/dates.ts';
import type { Member } from '../../shared/api.ts';
import { usePicture } from './api.ts';

const PATHS = {
  check: 'M5 12.5l4.5 4.5L19 7',
  x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  down: 'M6 9l6 6 6-6',
  clock: 'M12 7v5l3.5 2M12 21a9 9 0 100-18 9 9 0 000 18z',
  play: 'M8 5.5v13l10.5-6.5z',
  video: 'M3 7.5A1.5 1.5 0 014.5 6h9A1.5 1.5 0 0115 7.5v9a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 013 16.5zM15 10.5l6-3.5v10l-6-3.5',
  people: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.3a3.5 3.5 0 010 6.4M18 14.5c2.2.8 3.5 2.8 3.5 5.5',
  sun: 'M12 16.5a4.5 4.5 0 100-9 4.5 4.5 0 000 9zM12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8',
  moon: 'M20 14.5A8.5 8.5 0 019.5 4a8.5 8.5 0 1010.5 10.5z',
  calendar: 'M4 6.5A1.5 1.5 0 015.5 5h13A1.5 1.5 0 0120 6.5v12a1.5 1.5 0 01-1.5 1.5h-13A1.5 1.5 0 014 18.5zM4 10h16M8 3v4M16 3v4',
  vote: 'M4 13v6.5h16V13M7 13h10M9 9.5l2.2 2.2L16 6M4 13l2-3M20 13l-2-3',
  chart: 'M4 20h16M7 20v-7M12 20V5M17 20v-10',
  trash: 'M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.5 10.5v6M13.5 10.5v6',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.7l1-1',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v3.5h16V16',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4.5 4.5',
  dice: 'M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01',
  camera: 'M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 16.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

export const Brand = () => <><img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width="28" height="28" /><span>Daily Proof</span></>;

const initials = (name: string) => {
  const words = name.trim().split(/\s+/);
  return ((words[0]?.[0] ?? '') + (words.length > 1 ? words.at(-1)![0] : '')).toUpperCase();
};

export function Avatar({ person, size = 32 }: { person: { id: string; name: string; avatar: string | null }; size?: number }) {
  const picture = usePicture(person.avatar).data;
  if (person.avatar && picture) return <img className="avatar" src={picture} alt="" width={size} height={size} />;
  const hue = [...person.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4, ['--hue' as string]: hue }} aria-hidden="true">
      {initials(person.name)}
    </span>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
  }, []);
  // Placed outside the page's own forms, so pressing Enter in here never submits one of them.
  return createPortal(
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current.close()} aria-label={title}>
      <div className="dialog-body">
        <header className="dialog-head">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={() => ref.current?.close()} aria-label="Close"><Icon name="x" /></button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}

export function Loading({ error, retry }: { error?: Error | null; retry?: () => void }) {
  if (!error) return <div className="loading" role="status">Loading…</div>;
  return (
    <div className="loading">
      <p>{error.message}</p>
      {retry && <button className="button" onClick={retry}>Try again</button>}
    </div>
  );
}

const inUtc = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(date));
export const monthName = (month: ISOMonth) => inUtc(`${month}-01`, { month: 'long', year: 'numeric' });
export const shortMonth = (month: ISOMonth) => inUtc(`${month}-01`, { month: 'long' });
export const longDate = (date: ISODate) => `${WEEKDAYS[weekdayOf(date)]} ${dayOf(date)} ${inUtc(date, { month: 'long' })}`;
export const shortDate = (date: ISODate) => `${dayOf(date)} ${inUtc(date, { month: 'short' })}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
export const firstName = (name: string) => name.split(' ')[0] ?? name;

/** Whether someone was part of the group on a date. */
export const wasMember = (m: Member, date: ISODate) => m.joinedOn <= date && (!m.leftOn || m.leftOn > date);
