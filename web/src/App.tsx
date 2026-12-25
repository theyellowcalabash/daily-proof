import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Redirect, Route, Router, Switch, useLocation, useSearch } from 'wouter';
import type { Group, Me } from '../../shared/api.ts';
import { api, ApiError, queries, refreshGroup, useGroup, useMe } from './api.ts';
import { backend } from './backend.ts';
import { celebrate } from './celebrate.ts';
import { Home } from './Home.tsx';
import { Nominate } from './Nominate.tsx';
import { Reports } from './Reports.tsx';
import { Settings } from './Settings.tsx';
import { JoinPage, SignIn, StartGroup, Welcome } from './SignIn.tsx';
import { ThemeToggle } from './theme.tsx';
import { toast } from './toast.tsx';
import { Avatar, Brand, firstName, Icon, Loading, shortDate, type IconName } from './ui.tsx';
import { UploadProvider } from './upload.tsx';
import { Vote } from './Vote.tsx';

interface GroupContext { me: Me; group: Group; switchGroup: (id: string) => void }
const Context = createContext<GroupContext | null>(null);
export const useApp = () => useContext(Context)!;

/** Reads and changes the values after "?" in the address, so views can be bookmarked and shared. */
export function useParams(): [URLSearchParams, (changes: Record<string, string | null>) => void] {
  const search = useSearch();
  const [path, navigate] = useLocation();
  const params = new URLSearchParams(search);
  return [
    params,
    (changes) => {
      const next = new URLSearchParams(search);
      for (const [k, v] of Object.entries(changes)) v === null ? next.delete(k) : next.set(k, v);
      const query = next.toString();
      navigate(path + (query ? `?${query}` : ''), { replace: true });
    },
  ];
}

export const App = () => <Router base={import.meta.env.BASE_URL.slice(0, -1)}><Start /></Router>;

function Start() {
  const me = useMe();
  const invite = new URLSearchParams(useSearch()).get('join');
  if (me.error instanceof ApiError && me.error.status === 401) return <SignIn invited={!!invite} />;
  if (!me.data) return <Loading error={me.error} retry={() => me.refetch()} />;
  if (!me.data.welcomed) return <Welcome me={me.data} />;
  if (invite) return <JoinPage code={invite} me={me.data} />;
  return me.data.groups.length ? <InGroup me={me.data} /> : <StartGroup />;
}

function InGroup({ me }: { me: Me }) {
  const [chosen, setChosen] = useState(() => {
    try { return localStorage.getItem('group'); } catch { return null; }
  });
  const id = me.groups.find((g) => g.id === chosen)?.id ?? me.groups[0]!.id;
  const group = useGroup(id);
  const switchGroup = (next: string) => {
    try { localStorage.setItem('group', next); } catch { /* private browsing */ }
    setChosen(next);
  };
  const removed = group.error instanceof ApiError && group.error.status === 404;
  useEffect(() => { if (removed) void queries.invalidateQueries({ queryKey: ['me'] }); }, [removed]);
  if (!group.data) return <Loading error={group.error} retry={() => group.refetch()} />;
  return (
    <Context value={{ me, group: group.data, switchGroup }}>
      <UploadProvider key={id}>
        <LiveUpdates />
        <Shell>
          <Switch>
            <Route path="/"><Home /></Route>
            <Route path="/vote"><Vote /></Route>
            <Route path="/vote/new"><Nominate /></Route>
            <Route path="/reports"><Reports /></Route>
            <Route path="/settings"><Settings /></Route>
            <Route><Redirect to="/" replace /></Route>
          </Switch>
        </Shell>
      </UploadProvider>
    </Context>
  );
}

/** Keeps the screen in step with what the rest of the group is doing. */
function LiveUpdates() {
  const { me, group } = useApp();
  const latest = useRef(group);
  latest.current = group;

  useEffect(() => backend.listen(group.id, (event) => {
    void refreshGroup(group.id);
    if (event.kind !== 'done' || event.userId === me.id || !event.date) return;
    const name = firstName(latest.current.members.find((m) => m.id === event.userId)?.name ?? 'Someone');
    toast(`${name} finished ${shortDate(event.date)}`, 'success');
  }, () => void refreshGroup(group.id)), [group.id, me.id]);

  // Someone verified one of your days, perhaps while you were away.
  const waiting = group.uncelebrated.join();
  useEffect(() => {
    if (!waiting) return;
    const dates = waiting.split(',');
    void celebrate(dates.length > 2);
    toast(dates.length === 1 ? `${shortDate(dates[0]!)} has been verified. Nice work!` : `${dates.length} of your days have been verified. Nice work!`, 'success');
    api('POST', `/groups/${group.id}/celebrated`).then(() => refreshGroup(group.id), () => {});
  }, [waiting, group.id]);
  return null;
}

const TABS: { href: string; label: string; icon: IconName }[] = [
  { href: '/', label: 'Calendar', icon: 'calendar' },
  { href: '/vote', label: 'Vote', icon: 'vote' },
  { href: '/reports', label: 'Reports', icon: 'chart' },
];

function Shell({ children }: { children: ReactNode }) {
  const { me, group, switchGroup } = useApp();
  const [path] = useLocation();
  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="topbar">
        <div className="topbar-inner">
          <Link href="/" className="brand"><Brand /></Link>
          {me.groups.length > 1 ? (
            <label className="select group-select">
              <span className="sr-only">Group</span>
              <select value={group.id} onChange={(e) => switchGroup(e.target.value)}>
                {me.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <Icon name="down" />
            </label>
          ) : (
            <span className="group-name">{group.name}</span>
          )}
          <nav className="tabs" aria-label="Main">
            {TABS.map((t) => (
              <Link key={t.href} href={t.href} aria-current={(t.href === '/' ? path === '/' : path.startsWith(t.href)) ? 'page' : undefined}>
                <Icon name={t.icon} />{t.label}
                {t.href === '/' && group.pending.length > 0 && <span className="badge">{group.pending.length}<span className="sr-only"> waiting for you to verify</span></span>}
              </Link>
            ))}
          </nav>
          <div className="topbar-end">
            <ThemeToggle />
            <Link href="/settings" className="me-link" aria-label="Your profile and group settings" title="Profile and settings" aria-current={path === '/settings' ? 'page' : undefined}>
              <Avatar person={me} size={36} />
            </Link>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>{children}</main>
    </>
  );
}
