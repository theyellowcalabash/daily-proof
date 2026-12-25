import { Link } from 'wouter';
import { addMonths, monthOf } from '../../shared/dates.ts';
import type { Nomination } from '../../shared/api.ts';
import { api, refreshGroup, useAction, useMonth, useVote } from './api.ts';
import { useApp, useParams } from './App.tsx';
import { Avatar, firstName, Icon, Loading, monthName, plural, Segmented, shortMonth } from './ui.tsx';

export function Vote() {
  const { me, group } = useApp();
  const [params, setParams] = useParams();
  const current = monthOf(group.today);
  const next = addMonths(current, 1);
  const thisMonth = useMonth(group.id, current);
  // Go straight to the month that still needs a decision.
  const month = params.get('month') === current || params.get('month') === next ? params.get('month')! : thisMonth.data && !thisMonth.data.challenge ? current : next;
  const vote = useVote(group.id, month);
  const [run, busy] = useAction();
  const change = (fn: () => Promise<unknown>) => run(async () => { await fn(); await refreshGroup(group.id); });
  const base = `/groups/${group.id}/votes/${month}`;

  if (!thisMonth.data || !vote.data) return <Loading error={vote.error ?? thisMonth.error} retry={() => { void vote.refetch(); void thisMonth.refetch(); }} />;
  const { status, nominations, closesOn, winnerId, canReopen } = vote.data;
  const open = status === 'open';
  const leader = nominations[0];
  const most = Math.max(1, ...nominations.map((n) => n.voters.length));
  const mine = nominations.filter((n) => n.userId === me.id).length;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{monthName(month)}</h1>
          <p className="muted">
            {!open ? 'Voting has closed and the challenge is set.'
              : closesOn ? `Voting closes when ${shortMonth(month)} begins. The most votes wins, and the earlier nomination wins a tie.`
              : `${shortMonth(month)} has already begun, so ${group.role === 'admin' ? 'you choose' : 'an admin chooses'} when to start. The challenge will run from that day.`}
          </p>
        </div>
        <Segmented label="Month" value={month} onChange={(m) => setParams({ month: m })} options={[{ value: current, label: shortMonth(current) }, { value: next, label: shortMonth(next) }]} />
      </header>

      {!nominations.length && <p className="notice">{open ? 'No nominations yet. Be the first.' : 'There were no nominations.'}</p>}
      <ul className="nominations">
        {nominations.map((n) => (
          <NominationCard key={n.id} nomination={n} share={n.voters.length / most} open={open} won={n.id === winnerId} busy={busy}
            onVote={() => change(() => api('PUT', base, { nominationId: n.id }))}
            onRemove={() => confirm(`Remove the nomination "${n.title}"?${n.voters.length ? ' Its votes will be lost.' : ''}`) && void change(() => api('DELETE', `${base}/nominations/${n.id}`))} />
        ))}
      </ul>

      {open && (
        <div className="row">
          {mine < 3 ? <Link className={`button ${nominations.length ? '' : 'primary'}`} href={`/vote/new?month=${month}`}><Icon name="plus" />Nominate a challenge</Link> : <p className="muted">You have made all 3 of your nominations.</p>}
          {group.role === 'admin' && leader && (
            <button className="button" disabled={busy}
              onClick={() => confirm(closesOn ? `Close voting now and choose "${leader.title}" for ${shortMonth(month)}?` : `Start "${leader.title}" today?`) && void change(() => api('POST', `${base}/close`))}>
              {closesOn ? 'Close voting early' : `Start "${leader.title}" today`}
            </button>
          )}
        </div>
      )}
      {canReopen && group.role === 'admin' && (
        <button className="link-button" disabled={busy} onClick={() => confirm('Reopen voting? The chosen challenge will be cleared until voting closes again.') && void change(() => api('POST', `${base}/reopen`))}>Reopen voting</button>
      )}
    </div>
  );
}

function NominationCard({ nomination: n, share, open, won, busy, onVote, onRemove }: { nomination: Nomination; share: number; open: boolean; won: boolean; busy: boolean; onVote: () => void; onRemove: () => void }) {
  const { me, group } = useApp();
  const voted = n.voters.includes(me.id);
  const by = group.members.find((m) => m.id === n.userId);
  const voters = n.voters.flatMap((id) => group.members.find((m) => m.id === id) ?? []);
  return (
    <li className="nomination" data-won={won || undefined}>
      <div className="nomination-main">
        <h2>{n.title}{won && <span className="tag">Chosen</span>}</h2>
        <p>{n.description}</p>
        <p className="muted small">Nominated by {n.userId === me.id ? 'you' : by ? firstName(by.name) : 'a former member'}</p>
      </div>
      <div className="tally">
        <span className="tally-bar"><i style={{ width: `${share * 100}%` }} /></span>
        <span className="faces" title={voters.map((v) => v.name).join(', ')}>{voters.slice(0, 6).map((v) => <Avatar key={v.id} person={v} size={24} />)}</span>
        <span>{plural(n.voters.length, 'vote')}</span>
      </div>
      {open && (
        <div className="nomination-actions">
          <button className={`button ${voted ? 'voted' : ''}`} disabled={busy || voted} aria-pressed={voted} onClick={onVote}>{voted ? <><Icon name="check" />Your vote</> : 'Vote'}</button>
          {(n.userId === me.id || group.role === 'admin') && <button className="icon-button" disabled={busy} aria-label={`Remove ${n.title}`} title="Remove this nomination" onClick={onRemove}><Icon name="trash" /></button>}
        </div>
      )}
    </li>
  );
}
