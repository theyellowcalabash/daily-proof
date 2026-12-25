import type { ReactNode } from 'react';
import { addMonths, monthOf, WEEKDAYS } from '../../shared/dates.ts';
import { formatDuration, formatTarget } from '../../shared/plan.ts';
import type { Member, Report } from '../../shared/api.ts';
import { useReport } from './api.ts';
import { useApp, useParams } from './App.tsx';
import { ProgressChart, type Series } from './ProgressChart.tsx';
import { Avatar, firstName, Icon, Loading, monthName, percent, plural } from './ui.tsx';

export function Reports() {
  const { me, group } = useApp();
  const [params, setParams] = useParams();
  const members = group.members.filter((m) => !m.leftOn);
  const a = members.find((m) => m.id === params.get('person')) ?? members.find((m) => m.id === me.id)!;
  const b = members.find((m) => m.id === params.get('with') && m.id !== a.id) ?? null;
  const current = monthOf(group.today);
  const range = params.get('range') ?? current;
  const first = useReport(group.id, a.id, range);
  const second = useReport(group.id, b?.id ?? null, range);
  const started = monthOf(group.members.reduce((min, m) => (m.joinedOn < min ? m.joinedOn : min), group.today));
  const months: string[] = [];
  for (let m = current; m >= started && months.length < 24; m = addMonths(m, -1)) months.push(m);

  const pick = (label: string, value: string, onChange: (id: string) => void, skip?: string, none?: string) => (
    <label className="field inline"><span>{label}</span>
      <span className="select"><select value={value} onChange={(e) => onChange(e.target.value)}>
        {none && <option value="">{none}</option>}
        {members.filter((m) => m.id !== skip).map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === me.id ? ' (you)' : ''}</option>)}
      </select><Icon name="down" /></span>
    </label>
  );
  const ready = first.data?.userId === a.id && (!b || second.data?.userId === b.id);

  return (
    <div className="page">
      <header className="filters">
        <label className="field inline"><span>Period</span>
          <span className="select"><select value={range} onChange={(e) => setParams({ range: e.target.value })}>
            {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            <option value="all">All time</option>
          </select><Icon name="down" /></span>
        </label>
        {pick('Person', a.id, (id) => setParams({ person: id, ...(id === b?.id ? { with: null } : {}) }))}
        {pick('Compare with', b?.id ?? '', (id) => setParams({ with: id || null }), a.id, 'Nobody')}
      </header>
      {!ready ? <Loading error={first.error ?? second.error} retry={() => { void first.refetch(); if (b) void second.refetch(); }} />
        : b ? <Comparison a={{ member: a, report: first.data! }} b={{ member: b, report: second.data! }} />
        : <Single member={a} report={first.data!} />}
    </div>
  );
}

interface Side { member: Member; report: Report }

const clock = (minute: number | null) => (minute === null ? '–' : `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`);
const persistence = (r: Report) => (r.misses ? percent(r.missesFollowedUp, r.misses) : null);

function Single({ member, report: r }: Side) {
  const { today } = useApp().group;
  if (!r.elapsed) return <><Title members={[member]} /><p className="notice">{r.days.length ? 'No challenge days have passed yet in this period.' : 'There was no challenge in this period.'}</p></>;
  const bounce = persistence(r);
  return (
    <>
      <Title members={[member]} />
      <dl className="tiles">
        <Tile label="Days completed" value={r.done} note={`of ${plural(r.elapsed, 'day')} so far, ${percent(r.done, r.elapsed)}%`} lead />
        <Tile label="Persistence" value={bounce === null ? '100%' : `${bounce}%`} note={bounce === null ? 'No missed days to come back from' : `Back the next day after ${r.missesFollowedUp} of ${plural(r.misses, 'miss', 'misses')}`} lead />
        <Tile label="Current streak" value={r.currentStreak} note={r.currentStreak === 1 ? 'day in a row' : 'days in a row'} />
        <Tile label="Longest streak" value={r.longestStreak} note={r.longestStreak === 1 ? 'day in a row' : 'days in a row'} />
      </dl>
      <Card title="Days completed over time"><ProgressChart today={today} series={[{ name: member.name, slot: 'a', days: r.days }]} /></Card>
      <div className="two">
        <Card title="Completion by weekday"><Weekdays sides={[{ member, report: r }]} /></Card>
        <Card title="Habits">
          <dl className="facts">
            <Fact label="Proved by video" value={plural(r.byVideo, 'day')} />
            <Fact label="Verified by someone else" value={plural(r.byPeer, 'day')} />
            <Fact label="Logged late" value={plural(r.late, 'day')} />
            <Fact label="Usually logs at" value={clock(r.usualMinute)} />
            <Fact label="Verified for others" value={plural(r.verifiedOthers, 'time')} />
          </dl>
        </Card>
      </div>
      {!!r.totals.length && (
        <Card title="Work done">
          <table className="data"><thead><tr><th>Exercise</th><th className="num">Days</th><th className="num">Total</th></tr></thead>
            <tbody>{r.totals.map((t) => <tr key={t.exerciseId + t.type}><td>{t.name}</td><td className="num">{t.days}</td><td className="num">{t.type === 'time' ? formatDuration(t.amount) : t.type === 'weight' ? `up to ${formatTarget('weight', t.amount)}` : formatTarget('reps', t.amount)}</td></tr>)}</tbody>
          </table>
        </Card>
      )}
    </>
  );
}

function Comparison({ a, b }: { a: Side; b: Side }) {
  const { today } = useApp().group;
  const rows: { label: string; of: (r: Report) => number | null; show: (r: Report) => string; neutral?: boolean }[] = [
    { label: 'Days completed', of: (r) => r.done, show: (r) => String(r.done) },
    { label: 'Completion rate', of: (r) => (r.elapsed ? percent(r.done, r.elapsed) : null), show: (r) => (r.elapsed ? `${percent(r.done, r.elapsed)}%` : '–') },
    { label: 'Persistence', of: (r) => (r.elapsed ? persistence(r) ?? 100 : null), show: (r) => (r.elapsed ? `${persistence(r) ?? 100}%` : '–') },
    { label: 'Current streak', of: (r) => r.currentStreak, show: (r) => String(r.currentStreak) },
    { label: 'Longest streak', of: (r) => r.longestStreak, show: (r) => String(r.longestStreak) },
    { label: 'Proved by video', of: (r) => r.byVideo, show: (r) => String(r.byVideo), neutral: true },
    { label: 'Logged late', of: (r) => r.late, show: (r) => String(r.late), neutral: true },
    { label: 'Verified for others', of: (r) => r.verifiedOthers, show: (r) => String(r.verifiedOthers) },
    { label: 'Usually logs at', of: (r) => r.usualMinute, show: (r) => clock(r.usualMinute), neutral: true },
  ];
  const both = a.report.days.filter((d) => d.status === 'done' && b.report.days.some((e) => e.date === d.date && e.status === 'done')).length;
  const series: Series[] = [{ name: a.member.name, slot: 'a', days: a.report.days }, { name: b.member.name, slot: 'b', days: b.report.days }];
  return (
    <>
      <Title members={[a.member, b.member]} />
      <Card title="Side by side">
        <table className="versus">
          <thead><tr><th scope="col"><Key slot="a" name={firstName(a.member.name)} /></th><td /><th scope="col"><Key slot="b" name={firstName(b.member.name)} /></th></tr></thead>
          <tbody>
            {rows.map((row) => {
              const [x, y] = [row.of(a.report), row.of(b.report)];
              const lead = row.neutral || x === null || y === null || x === y ? null : x > y ? 'a' : 'b';
              const cell = (slot: 'a' | 'b', r: Report) => <td data-lead={lead === slot || undefined}>{row.show(r)}{lead === slot && <span className="sr-only"> (ahead)</span>}</td>;
              return <tr key={row.label}>{cell('a', a.report)}<th scope="row">{row.label}</th>{cell('b', b.report)}</tr>;
            })}
          </tbody>
        </table>
        <p className="muted">They both finished on {plural(both, 'day')}.</p>
      </Card>
      <Card title="Days completed over time"><ProgressChart today={today} series={series} /></Card>
      <Card title="Completion by weekday"><Weekdays sides={[a, b]} /></Card>
    </>
  );
}

const Title = ({ members }: { members: Member[] }) => (
  <h1 className="report-title">{members.map((m, i) => <span key={m.id}>{i > 0 && <span className="muted">and</span>}<Avatar person={m} size={40} />{m.name}</span>)}</h1>
);

const Card = ({ title, children }: { title: string; children: ReactNode }) => <section className="card"><h2>{title}</h2>{children}</section>;

const Tile = ({ label, value, note, lead }: { label: string; value: ReactNode; note: string; lead?: boolean }) => (
  <div className="tile" data-lead={lead || undefined}><dt>{label}</dt><dd className="value">{value}</dd><dd className="muted small">{note}</dd></div>
);

const Fact = ({ label, value }: { label: string; value: string }) => <div><dt>{label}</dt><dd>{value}</dd></div>;

export const Key = ({ slot, name }: { slot: 'a' | 'b'; name: string }) => <span className="key"><i data-slot={slot} />{name}</span>;

function Weekdays({ sides }: { sides: Side[] }) {
  return (
    <div>
      {sides.length > 1 && <p className="keys">{sides.map((s, i) => <Key key={s.member.id} slot={i ? 'b' : 'a'} name={firstName(s.member.name)} />)}</p>}
      <table className="bars">
        <thead className="sr-only"><tr><th>Weekday</th>{sides.map((s) => <th key={s.member.id}>{s.member.name}</th>)}</tr></thead>
        <tbody>
          {WEEKDAYS.map((name, w) => (
            <tr key={name}>
              <th scope="row">{name.slice(0, 3)}</th>
              {sides.map((s, i) => {
                const { done, total } = s.report.weekdays[w]!;
                return (
                  <td key={s.member.id} title={total ? `${firstName(s.member.name)}: ${done} of ${total}` : undefined}>
                    <span className="bar-row"><span className="bar"><i data-slot={i ? 'b' : 'a'} style={{ width: `${percent(done, total)}%` }} /></span><span className="bar-value">{total ? `${percent(done, total)}%` : <span className="muted">No days</span>}</span></span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

