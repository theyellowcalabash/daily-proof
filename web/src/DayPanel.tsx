import { useRef, useState } from 'react';
import { addDays, daysBetween, type ISODate } from '../../shared/dates.ts';
import { formatGoal } from '../../shared/plan.ts';
import { useQuery } from '@tanstack/react-query';
import { VIDEO_DAYS, type Completion, type Member, type MonthView } from '../../shared/api.ts';
import { api, refreshGroup, useAction, useExercise } from './api.ts';
import { useApp } from './App.tsx';
import { backend } from './backend.ts';
import { personDay } from './Home.tsx';
import { Avatar, firstName, Icon, Loading, longDate, percent, shortDate, wasMember } from './ui.tsx';
import { useUpload } from './upload.tsx';

export function DayPanel({ date, view, person }: { date: ISODate; view: MonthView; person: Member | null }) {
  const { me, group } = useApp();
  const day = view.challenge!.days.find((d) => d.date === date);
  const exercise = useExercise(day?.exerciseId ?? null);
  const heading = (
    <p className="label">{longDate(date)}{date === group.today && <span className="tag">Today</span>}</p>
  );
  if (!day) {
    return (
      <div className="panel">
        {heading}
        <h2 className="exercise">{date < view.challenge!.startsOn ? 'Not started yet' : 'Rest day'}</h2>
        <p className="muted">{date < view.challenge!.startsOn ? `This challenge began on ${shortDate(view.challenge!.startsOn)}.` : 'Nothing to log. Rest days never break a streak.'}</p>
      </div>
    );
  }
  const people = group.members
    .filter((m) => wasMember(m, date) && (!person || m.id === person.id))
    .sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id));
  const completionOf = (id: string) => view.completions.find((c) => c.userId === id && c.date === date);
  const done = people.filter((m) => completionOf(m.id)?.done).length;
  const meHere = group.members.find((m) => m.id === me.id && wasMember(m, date));

  return (
    <div className="panel">
      {heading}
      <h2 className="exercise">{exercise?.name ?? '\u00a0'}</h2>
      <p className="target">{formatGoal(day.goal)}</p>
      {!!exercise?.how.length && (
        <details className="how">
          <summary>How to do it</summary>
          <ol>{exercise.how.map((step, i) => <li key={i}>{step}</li>)}</ol>
        </details>
      )}
      {meHere && (!person || person.id === me.id) && <MyProof date={date} completion={completionOf(me.id)} />}
      {date <= group.today && (
        <>
          {!person && <h3 className="label people-head">People<span className="count">{done} of {people.length}, {percent(done, people.length)}%</span></h3>}
          <ul className="statuses">{people.map((m) => <PersonStatus key={m.id} member={m} date={date} completion={completionOf(m.id)} />)}</ul>
        </>
      )}
    </div>
  );
}

function MyProof({ date, completion }: { date: ISODate; completion: Completion | undefined }) {
  const { group } = useApp();
  const { upload, start, cancel } = useUpload();
  const [run, busy] = useAction();
  const [asking, setAsking] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const status = personDay(group, date, completion);
  const open = date <= group.today && daysBetween(date, group.today) <= group.lateDays;
  const change = (fn: () => Promise<unknown>) => run(async () => { await fn(); await refreshGroup(group.id); });

  if (upload?.date === date) {
    const value = Math.round(upload.progress * 100);
    return (
      <div className="proof">
        <div className="progress-row"><span>{upload.preparing ? 'Preparing your video' : value < 100 ? 'Uploading your video' : 'Finishing up'}</span><span className="count">{value}%</span></div>
        <progress value={value} max="100" aria-label="Upload progress" />
        <p className="muted small">Keep this page open until it is done.</p>
        <button className="link-button" onClick={cancel}>Cancel upload</button>
      </div>
    );
  }
  if (status === 'future') return <p className="notice">You can log this from {shortDate(date)}.</p>;
  if (status === 'missed') return <p className="notice">This day is closed. {group.lateDays ? `Proof was due by ${shortDate(addDays(date, group.lateDays))}.` : 'Proof is due on the day itself.'}</p>;

  const picker = (
    <input ref={file} type="file" accept="video/*" hidden aria-label="Proof video"
      onChange={(e) => { const chosen = e.target.files?.[0]; e.target.value = ''; if (chosen) start(date, chosen); }} />
  );
  if (status === 'done') {
    return (
      <div className="proof done">
        {picker}
        <p className="done-line"><Icon name="check" />You did it</p>
        {open && !completion!.hasVideo && <button className="link-button" onClick={() => file.current?.click()}>Add a video as well</button>}
      </div>
    );
  }
  return (
    <div className="proof">
      {picker}
      {status === 'pending' && <p><Icon name="clock" /> Waiting for someone in the group to verify this.</p>}
      {open && <button className={`button ${status === 'pending' ? '' : 'primary'} large`} disabled={!!upload} onClick={() => file.current?.click()}><Icon name="video" />{status === 'pending' ? 'Upload a video instead' : 'Upload video proof'}</button>}
      {status === 'pending' && <button className="link-button" disabled={busy} onClick={() => change(() => api('DELETE', `/groups/${group.id}/completions/${completion!.id}`))}>Cancel request</button>}
      {status === 'open' && !asking && <button className="button large" onClick={() => setAsking(true)}><Icon name="people" />Ask someone to verify</button>}
      {status === 'open' && asking && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); const note = new FormData(e.currentTarget).get('note'); void change(() => api('POST', `/groups/${group.id}/days/${date}/request`, { note })); }}>
          <label className="field"><span>Who saw you, or where? (optional)</span><input name="note" maxLength={200} autoFocus placeholder="Priya was with me at the gym" /></label>
          <div className="row"><button className="button primary" disabled={busy}>Send request</button><button type="button" className="link-button" onClick={() => setAsking(false)}>Cancel</button></div>
        </form>
      )}
      {open && <p className="muted small">Videos are deleted after {VIDEO_DAYS} days. The day stays done.</p>}
      {status === 'open' && date < group.today && <p className="muted small">You can still log this until {shortDate(addDays(date, group.lateDays))}.</p>}
    </div>
  );
}

function PersonStatus({ member, date, completion }: { member: Member; date: ISODate; completion: Completion | undefined }) {
  const { me, group } = useApp();
  const [run, busy] = useAction();
  const [playing, setPlaying] = useState(false);
  const status = personDay(group, date, completion);
  const mine = member.id === me.id;
  const verifier = completion?.verifiedBy && group.members.find((m) => m.id === completion.verifiedBy);
  const change = (fn: () => Promise<unknown>) => run(async () => { await fn(); await refreshGroup(group.id); });
  const words =
    status === 'done' ? (completion!.hasVideo ? (completion!.canWatch ? 'Video proof' : 'Video proof, since deleted') : verifier ? `Verified by ${verifier.id === me.id ? 'you' : firstName(verifier.name)}` : 'Verified')
    : { pending: 'Asked for someone to verify', open: 'Not done yet', missed: 'Missed', future: '' }[status];

  return (
    <li>
      <div className="status">
        <Avatar person={member} />
        <div className="grow">
          <p>{member.name}{mine && <span className="muted"> (you)</span>}</p>
          <p className="muted small">{status === 'done' && <Icon name="check" />}{words}</p>
        </div>
        {status === 'done' && completion!.canWatch && <button className="button" aria-expanded={playing} onClick={() => setPlaying(!playing)}><Icon name={playing ? 'x' : 'play'} />{playing ? 'Close' : 'Watch'}</button>}
        {!mine && (status === 'pending' || status === 'open') && (
          <button className={status === 'pending' ? 'button' : 'link-button'} disabled={busy} title={`Confirm that you saw ${firstName(member.name)} do it`}
            onClick={() => change(() => api('POST', `/groups/${group.id}/days/${date}/verify`, { userId: member.id }))}>Verify</button>
        )}
        {status === 'done' && !completion!.hasVideo && completion!.verifiedBy === me.id && (
          <button className="link-button" disabled={busy} onClick={() => change(() => api('DELETE', `/groups/${group.id}/completions/${completion!.id}/verification`))}>Undo</button>
        )}
        {status === 'done' && (mine || group.role === 'admin') && (
          <button className="icon-button small" disabled={busy} aria-label={`Remove ${mine ? 'your' : `${member.name}'s`} proof`} title="Remove this proof"
            onClick={() => confirm(`Remove ${mine ? 'your' : `${member.name}'s`} proof for ${shortDate(date)}? The day will no longer count as done.`) && void change(() => api('DELETE', `/groups/${group.id}/completions/${completion!.id}`))}><Icon name="trash" /></button>
        )}
      </div>
      {completion?.note && <p className="note">“{completion.note}”</p>}
      {playing && completion?.canWatch && <Player groupId={group.id} completionId={completion.id} />}
    </li>
  );
}

function Player({ groupId, completionId }: { groupId: string; completionId: string }) {
  // Links to videos work for an hour. A fresh one is fetched each time, and never while the video is playing.
  const link = useQuery({ queryKey: ['video', completionId], queryFn: () => api<{ url: string }>('GET', `/groups/${groupId}/completions/${completionId}/video`), staleTime: Infinity, gcTime: 0 });
  const [failed, setFailed] = useState(false);
  if (!link.data) return <Loading error={link.error} retry={() => link.refetch()} />;
  if (failed) return <p className="notice">This browser can't play that video. Try another browser or device.</p>;
  return <video controls autoPlay playsInline src={backend.files + link.data.url} onError={() => setFailed(true)} />;
}
