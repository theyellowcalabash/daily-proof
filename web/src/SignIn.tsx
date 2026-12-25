import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import type { Me } from '../../shared/api.ts';
import { api, queries, useAction, useConfig } from './api.ts';
import { ProfileForm } from './Profile.tsx';
import { ThemeToggle, useTheme } from './theme.tsx';
import { toast } from './toast.tsx';
import { Avatar, Loading } from './ui.tsx';
import { useQuery } from '@tanstack/react-query';

interface GoogleId {
  initialize(o: { client_id: string; nonce: string; callback: (r: { credential: string }) => void }): void;
  renderButton(el: HTMLElement, o: Record<string, unknown>): void;
}
declare global {
  interface Window { google?: { accounts: { id: GoogleId } } }
}

let script: Promise<GoogleId> | null = null;
const loadGoogle = () =>
  (script ??= new Promise<GoogleId>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = () => (window.google ? resolve(window.google.accounts.id) : reject());
    s.onerror = () => { script = null; s.remove(); reject(); };
    document.head.append(s);
  }));

function Front({ children }: { children: ReactNode }) {
  return (
    <div className="front">
      <div className="front-theme"><ThemeToggle /></div>
      <main className="front-card">{children}</main>
    </div>
  );
}

const Brand = () => <p className="brand"><img src="/icon.svg" alt="" width="28" height="28" /><span>Daily Proof</span></p>;

export function SignIn() {
  const config = useConfig();
  const [path] = useLocation();
  return (
    <Front>
      <Brand />
      <h1>One challenge a month. Proof every day.</h1>
      <p className="muted">{path.startsWith('/join/') ? 'You have been invited to a group. Sign in to join it.' : 'Pick an exercise with your group, log each day and watch the calendar light up.'}</p>
      {!config.data ? <Loading error={config.error} retry={() => config.refetch()} />
        : config.data.devLogin ? <DemoSignIn />
        : config.data.googleClientId ? <GoogleButton clientId={config.data.googleClientId} />
        : <p className="notice">Google sign-in has not been set up yet. Add a GOOGLE_CLIENT_ID on the server, as described in the README.</p>}
    </Front>
  );
}

function GoogleButton({ clientId }: { clientId: string }) {
  const theme = useTheme();
  const holder = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const [google, { nonce }] = await Promise.all([loadGoogle(), api<{ nonce: string }>('POST', '/auth/nonce')]);
      if (!live) return;
      google.initialize({
        client_id: clientId,
        nonce,
        callback: async ({ credential }) => {
          try {
            await api('POST', '/auth/google', { credential });
            await queries.resetQueries();
          } catch (e) {
            toast((e as Error).message, 'error');
            setAttempt((n) => n + 1); // each attempt needs a fresh nonce
          }
        },
      });
      holder.current!.replaceChildren();
      google.renderButton(holder.current!, { theme: theme === 'dark' ? 'filled_black' : 'outline', size: 'large', shape: 'pill', text: 'continue_with', width: 280 });
      setFailed(false);
    })().catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [clientId, theme, attempt]);

  return (
    <>
      <div ref={holder} className="google-button" />
      {failed && (
        <div className="notice">
          <p>Google sign-in could not load. An ad blocker or a poor connection may be stopping it.</p>
          <button className="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      )}
    </>
  );
}

function DemoSignIn() {
  const people = useQuery({ queryKey: ['demo'], queryFn: () => api<{ id: string; name: string; avatar: string | null }[]>('GET', '/auth/dev') });
  const [run, busy] = useAction();
  return (
    <div className="stack">
      <p className="notice">Demo mode, with invented people. Choose who to be.</p>
      <ul className="choice-list">
        {people.data?.map((p) => (
          <li key={p.id}>
            <button disabled={busy} onClick={() => run(async () => { await api('POST', '/auth/dev', { userId: p.id }); await queries.resetQueries(); })}>
              <Avatar person={p} /> {p.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Welcome({ me }: { me: Me }) {
  return (
    <Front>
      <Brand />
      <h1>How should people see you?</h1>
      <p className="muted">You can change this later.</p>
      <ProfileForm me={me} submitLabel="Continue" />
    </Front>
  );
}

const openGroup = async (id: string) => {
  try { localStorage.setItem('group', id); } catch { /* private browsing */ }
  await queries.invalidateQueries({ queryKey: ['me'] });
};

export function GroupForms({ onDone }: { onDone?: () => void }) {
  const [run, busy] = useAction();
  const join = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Accept a pasted invite link as well as a bare code.
    const code = String(new FormData(e.currentTarget).get('code')).trim().split('/').at(-1);
    void run(async () => { await openGroup((await api<{ id: string }>('POST', '/groups/join', { code })).id); onDone?.(); });
  };
  const create = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get('name');
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    void run(async () => { await openGroup((await api<{ id: string }>('POST', '/groups', { name, timezone: timeZone })).id); onDone?.(); });
  };
  return (
    <div className="stack loose">
      <form className="stack" onSubmit={join}>
        <label className="field"><span>Invite link or code</span><input name="code" required autoComplete="off" autoCapitalize="characters" spellCheck={false} /></label>
        <button className="button primary" disabled={busy}>Join group</button>
      </form>
      <div className="or"><span>or start a new one</span></div>
      <form className="stack" onSubmit={create}>
        <label className="field"><span>Group name</span><input name="name" required maxLength={60} placeholder="Morning Movers" /></label>
        <button className="button" disabled={busy}>Create group</button>
      </form>
    </div>
  );
}

export function StartGroup() {
  return (
    <Front>
      <Brand />
      <h1>Join your group</h1>
      <GroupForms />
      <SignOutButton />
    </Front>
  );
}

export function SignOutButton() {
  const [run, busy] = useAction();
  return <button className="link-button" disabled={busy} onClick={() => run(async () => { await api('POST', '/auth/logout'); await queries.resetQueries(); })}>Sign out</button>;
}

export function JoinPage({ code, me }: { code: string; me: Me }) {
  const [, navigate] = useLocation();
  const [run, busy] = useAction();
  return (
    <Front>
      <Brand />
      <h1>You're invited, {me.name.split(' ')[0]}</h1>
      <p className="muted">Everyone in the group can see each other's calendars, reports and proof videos.</p>
      <button className="button primary" disabled={busy} onClick={() => run(async () => { await openGroup((await api<{ id: string }>('POST', '/groups/join', { code })).id); navigate('/', { replace: true }); })}>Join the group</button>
      <button className="link-button" onClick={() => navigate('/', { replace: true })}>Not now</button>
    </Front>
  );
}
