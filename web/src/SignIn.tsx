import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import type { Me } from '../../shared/api.ts';
import { api, queries, useAction } from './api.ts';
import { backend, isDemo, supabase } from './backend.ts';
import { ProfileForm } from './Profile.tsx';
import { ThemeToggle, useTheme } from './theme.tsx';
import { toast } from './toast.tsx';
import { Avatar, Brand } from './ui.tsx';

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
      <main className="front-card"><p className="brand"><Brand /></p>{children}</main>
    </div>
  );
}

export function SignIn({ invited }: { invited: boolean }) {
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  return (
    <Front>
      <h1>One challenge a month. Proof every day.</h1>
      <p className="muted">{invited ? 'You have been invited to a group. Sign in to join it.' : 'Pick an exercise with your group, log each day and watch the calendar light up.'}</p>
      {isDemo ? <DemoSignIn />
        : clientId ? <GoogleButton clientId={clientId} />
        : <p className="notice">Google sign-in has not been set up yet. The README explains how.</p>}
    </Front>
  );
}

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

function GoogleButton({ clientId }: { clientId: string }) {
  const theme = useTheme();
  const holder = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const google = await loadGoogle();
      // Google sees only a fingerprint of this secret, so a sign-in meant for another page can't be used here.
      const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
      const fingerprint = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))));
      if (!live) return;
      google.initialize({
        client_id: clientId,
        nonce: fingerprint,
        callback: async ({ credential }) => {
          const { error } = await supabase.auth.signInWithIdToken({ provider: 'google', token: credential, nonce });
          if (!error) return void queries.resetQueries();
          console.warn(error);
          toast('Google sign-in did not work. Please try again.', 'error');
          setAttempt((n) => n + 1); // each attempt needs a fresh nonce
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
  const people = useQuery({ queryKey: ['demo'], queryFn: async () => (await fetch('/demo/people')).json() as Promise<{ id: string; name: string }[]> });
  return (
    <div className="stack">
      <p className="notice">Demo mode, with invented people. Choose who to be.</p>
      <ul className="choice-list">
        {people.data?.map((p) => (
          <li key={p.id}>
            <button onClick={() => { sessionStorage.setItem('demo-person', p.id); void queries.resetQueries(); }}>
              <Avatar person={{ ...p, avatar: null }} /> {p.name}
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
    const typed = String(new FormData(e.currentTarget).get('code')).trim();
    const code = /join=(\w+)/.exec(typed)?.[1] ?? typed;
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
      <h1>Join your group</h1>
      <GroupForms />
      <SignOutButton />
    </Front>
  );
}

export function SignOutButton() {
  const [run, busy] = useAction();
  return <button className="link-button" disabled={busy} onClick={() => run(async () => { await backend.signOut(); await queries.resetQueries(); })}>Sign out</button>;
}

export function JoinPage({ code, me }: { code: string; me: Me }) {
  const [, navigate] = useLocation();
  const [run, busy] = useAction();
  return (
    <Front>
      <h1>You're invited, {me.name.split(' ')[0]}</h1>
      <p className="muted">Everyone in the group can see each other's calendars, reports and proof videos.</p>
      <button className="button primary" disabled={busy} onClick={() => run(async () => { await openGroup((await api<{ id: string }>('POST', '/groups/join', { code })).id); navigate('/', { replace: true }); })}>Join the group</button>
      <button className="link-button" onClick={() => navigate('/', { replace: true })}>Not now</button>
    </Front>
  );
}
