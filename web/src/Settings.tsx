import { useState, type FormEvent } from 'react';
import type { Member } from '../../shared/api.ts';
import { api, queries, refreshGroup, useAction } from './api.ts';
import { useApp } from './App.tsx';
import { ProfileForm } from './Profile.tsx';
import { GroupForms, SignOutButton } from './SignIn.tsx';
import { toast } from './toast.tsx';
import { Avatar, Dialog, Icon, plural } from './ui.tsx';

export function Settings() {
  const { me, group } = useApp();
  const [adding, setAdding] = useState(false);
  const [run, busy] = useAction();
  const admin = group.role === 'admin';
  const link = `${location.origin}${import.meta.env.BASE_URL}?join=${group.inviteCode}`;
  const active = group.members.filter((m) => !m.leftOn);
  const change = (fn: () => Promise<unknown>) => run(async () => { await fn(); await refreshGroup(group.id); });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast('Invite link copied.', 'success');
    } catch {
      toast('Copying is blocked here. Select the link and copy it yourself.', 'error');
    }
  };
  const leave = async () => {
    if (!confirm(`Leave ${group.name}? Your past days stay in the group's calendar. You can rejoin with an invite.`)) return;
    await run(async () => { await api('DELETE', `/groups/${group.id}/members/${me.id}`); await queries.invalidateQueries({ queryKey: ['me'] }); });
  };

  return (
    <div className="page narrow-page">
      <section className="card">
        <h2>Your profile</h2>
        <ProfileForm me={me} submitLabel="Save name" onSaved={() => toast('Saved.', 'success')} />
        <p className="muted small">Signed in as {me.email}. Only group admins can see your email address.</p>
        <SignOutButton />
      </section>

      <section className="card">
        <h2>Invite people</h2>
        <p className="muted">Anyone with this link can join {group.name}.</p>
        <div className="copy-row"><input readOnly value={link} aria-label="Invite link" onFocus={(e) => e.target.select()} /><button className="button primary" onClick={copy}><Icon name="link" />Copy</button></div>
        {admin && <button className="link-button" disabled={busy} onClick={() => confirm('Make a new link? The old one will stop working.') && void change(() => api('POST', `/groups/${group.id}/invite`))}>Make a new link</button>}
      </section>

      <section className="card">
        <h2>{group.name}</h2>
        {admin ? <GroupSettings key={group.id} /> : <p className="muted">Days follow {group.timezone.replaceAll('_', ' ')} time. Proof can be added up to {plural(group.lateDays, 'day')} late.</p>}
        <h3 className="label">{plural(active.length, 'member')}</h3>
        <ul className="statuses">{active.map((m) => <MemberRow key={m.id} member={m} busy={busy} change={change} />)}</ul>
        <button className="link-button" disabled={busy} onClick={leave}>Leave this group</button>
      </section>

      <section className="card">
        <h2>Other groups</h2>
        <p className="muted">You can be in several groups, each with its own challenge.</p>
        <button className="button" onClick={() => setAdding(true)}>Join or start another group</button>
      </section>
      {adding && <Dialog title="Another group" onClose={() => setAdding(false)}><GroupForms onDone={() => location.assign(import.meta.env.BASE_URL)} /></Dialog>}
    </div>
  );
}

function GroupSettings() {
  const { group } = useApp();
  const [run, busy] = useAction();
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { name, timezone, lateDays } = Object.fromEntries(new FormData(e.currentTarget));
    void run(async () => {
      await api('PATCH', `/groups/${group.id}`, { name, timezone, lateDays: Number(lateDays) });
      await Promise.all([refreshGroup(group.id), queries.invalidateQueries({ queryKey: ['me'] })]);
    }).then((ok) => ok && toast('Saved.', 'success'));
  };
  const zones = Intl.supportedValuesOf('timeZone');
  if (!zones.includes(group.timezone)) zones.unshift(group.timezone);
  return (
    <form className="stack" onSubmit={save}>
      <label className="field"><span>Group name</span><input name="name" required maxLength={60} defaultValue={group.name} /></label>
      <label className="field"><span>Time zone, which decides when each day starts</span>
        <span className="select"><select name="timezone" defaultValue={group.timezone}>{zones.map((z) => <option key={z} value={z}>{z.replaceAll('_', ' ')}</option>)}</select><Icon name="down" /></span></label>
      <label className="field"><span>Late proof</span>
        <span className="select"><select name="lateDays" defaultValue={group.lateDays}>{[0, 1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n ? `Up to ${plural(n, 'day')} late` : 'On the day only'}</option>)}</select><Icon name="down" /></span></label>
      <button className="button" disabled={busy}>Save group</button>
    </form>
  );
}

function MemberRow({ member: m, busy, change }: { member: Member; busy: boolean; change: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const { me, group } = useApp();
  const path = `/groups/${group.id}/members/${m.id}`;
  return (
    <li className="status">
      <Avatar person={m} />
      <div className="grow"><p>{m.name}{m.id === me.id && <span className="muted"> (you)</span>}{m.role === 'admin' && <span className="tag">Admin</span>}</p>{m.email && <p className="muted small">{m.email}</p>}</div>
      {group.role === 'admin' && m.id !== me.id && (
        <>
          <button className="link-button" disabled={busy} onClick={() => change(() => api('PATCH', path, { role: m.role === 'admin' ? 'member' : 'admin' }))}>{m.role === 'admin' ? 'Remove as admin' : 'Make admin'}</button>
          <button className="icon-button small" disabled={busy} aria-label={`Remove ${m.name} from the group`} title="Remove from the group" onClick={() => confirm(`Remove ${m.name} from ${group.name}?`) && void change(() => api('DELETE', path))}><Icon name="trash" /></button>
        </>
      )}
    </li>
  );
}
