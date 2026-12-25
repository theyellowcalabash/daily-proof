import { useMemo, useRef, type CSSProperties } from 'react';
import { Link } from 'wouter';
import { addMonths, datesInMonth, dayOf, daysBetween, isDate, isMonth, monthOf, WEEKDAYS, weekdayOf, type ISODate } from '../../shared/dates.ts';
import { formatGoal, type ChallengeDay } from '../../shared/plan.ts';
import type { Completion, Group, Member, MonthView } from '../../shared/api.ts';
import { api, refreshGroup, useAction, useExercise, useExercises, useMonth } from './api.ts';
import { useApp, useParams } from './App.tsx';
import { DayPanel } from './DayPanel.tsx';
import { Avatar, firstName, Icon, Loading, longDate, monthName, percent, plural, shortDate, wasMember } from './ui.tsx';

export type PersonDay = 'done' | 'pending' | 'open' | 'missed' | 'future';

export function personDay(group: Group, date: ISODate, completion: Completion | undefined): PersonDay {
  if (completion?.done) return 'done';
  if (date > group.today) return 'future';
  const age = daysBetween(date, group.today);
  if (completion && age <= Math.max(7, group.lateDays)) return 'pending';
  return age <= group.lateDays ? 'open' : 'missed';
}

/**
 * Green in proportion to the share of the group that finished. The colour blends smoothly between
 * the ramp's first four steps, and the fifth and deepest is kept for days everyone finished.
 */
function shade(done: number, total: number): CSSProperties {
  if (!done || !total) return {};
  if (done >= total) return { background: 'var(--l5)', color: 'var(--on5)' };
  const at = (done / total) * 3;
  const step = Math.floor(at) + 1;
  return {
    background: `color-mix(in oklab, var(--l${step + 1}) ${Math.round((at - step + 1) * 100)}%, var(--l${step}))`,
    color: `var(--on${at > 2 ? 4 : Math.round(at) + 1})`,
  };
}

export function Home() {
  const { me, group } = useApp();
  const [params, setParams] = useParams();
  const wanted = params.get('month');
  const month = isMonth(wanted) ? wanted : monthOf(group.today);
  const view = useMonth(group.id, month);
  const members = group.members.filter((m) => !m.leftOn).sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id));
  const person = members.find((m) => m.id === params.get('person')) ?? null;
  const day = params.get('day');
  const selected = isDate(day) && monthOf(day) === month ? day : month === monthOf(group.today) ? group.today : null;

  const panel = useRef<HTMLElement>(null);

  const select = (date: ISODate) => {
    setParams({ day: date });
    // On phones the details sit below the calendar, so bring them into view.
    if (!matchMedia('(max-width: 860px)').matches) return;
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    requestAnimationFrame(() => panel.current?.scrollIntoView({ behavior, block: 'start' }));
  };

  const score = (m: Member) => {
    if (!view.data?.challenge) return null;
    const done = new Set(view.data.completions.filter((c) => c.userId === m.id && c.done).map((c) => c.date));
    // Like the reports, today only counts once it is done.
    const total = view.data.challenge.days.filter((d) => wasMember(m, d.date) && (d.date < group.today || done.has(d.date))).length;
    return { done: done.size, total };
  };

  return (
    <div className="home">
      <nav className="people" aria-label="Whose calendar to show">
        <h2 className="label">Show</h2>
        <ul>
          <li>
            <button aria-pressed={!person} onClick={() => setParams({ person: null })}>
              <span className="avatar all"><Icon name="people" /></span><span className="grow">Everyone</span>
            </button>
          </li>
          {members.map((m) => {
            const s = score(m);
            return (
              <li key={m.id}>
                <button aria-pressed={person?.id === m.id} onClick={() => setParams({ person: m.id })}>
                  <Avatar person={m} /><span className="grow">{m.name}{m.id === me.id && <span className="muted"> (you)</span>}</span>
                  {s && s.total > 0 && <span className="count" title={`${s.done} of ${plural(s.total, 'day')} done this month`}>{s.done}<span className="muted">/{s.total}</span></span>}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <label className="select people-select">
        <span className="sr-only">Whose calendar to show</span>
        <select value={person?.id ?? ''} onChange={(e) => setParams({ person: e.target.value || null })}>
          <option value="">Everyone</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === me.id ? ' (you)' : ''}</option>)}
        </select>
        <Icon name="down" />
      </label>

      <section className="board">
        <PendingRequests />
        {view.data && month === monthOf(group.today) && <TodayBar view={view.data} onOpen={() => { setParams({ person: null }); select(group.today); }} />}
        <header className="month-head">
          <div>
            <h1>{monthName(month)}</h1>
            <p className="muted">{view.data?.challenge ? <><strong>{view.data.challenge.title}</strong>, {view.data.challenge.description}</> : '\u00a0'}</p>
          </div>
          <div className="month-nav">
            {month !== monthOf(group.today) && <button className="button" onClick={() => setParams({ month: null, day: null })}>Today</button>}
            <button className="icon-button" aria-label="Previous month" onClick={() => setParams({ month: addMonths(month, -1), day: null })}><Icon name="left" /></button>
            <button className="icon-button" aria-label="Next month" onClick={() => setParams({ month: addMonths(month, 1), day: null })}><Icon name="right" /></button>
          </div>
        </header>
        {!view.data ? <Loading error={view.error} retry={() => view.refetch()} /> : (
          <>
            <Calendar view={view.data} person={person} selected={selected} onSelect={select} />
            {view.data.challenge ? <Legend person={person} /> : <NoChallenge month={month} />}
          </>
        )}
      </section>

      <aside className="day" aria-label="Selected day" ref={panel}>
        {view.data?.challenge && (selected ? <DayPanel key={selected} date={selected} view={view.data} person={person} /> : <p className="muted hint">Choose a day to see who finished it.</p>)}
      </aside>
    </div>
  );
}

/** On phones only: a shortcut to today's challenge until it is done. */
function TodayBar({ view, onOpen }: { view: MonthView; onOpen: () => void }) {
  const { me, group } = useApp();
  const day = view.challenge?.days.find((d) => d.date === group.today);
  const exercise = useExercise(day?.exerciseId ?? null).data;
  if (!day || !exercise || view.completions.some((c) => c.userId === me.id && c.date === group.today)) return null;
  return (
    <div className="today-bar">
      <p className="grow"><span className="muted small">Today</span><br /><strong>{exercise.name}</strong>, {formatGoal(day.goal)}</p>
      <button className="button primary" onClick={onOpen}>Log it</button>
    </div>
  );
}

function NoChallenge({ month }: { month: string }) {
  const { group } = useApp();
  const current = monthOf(group.today);
  if (month < current) return <p className="notice">There was no challenge this month.</p>;
  if (month > addMonths(current, 1)) return <p className="notice">Voting for this month has not opened yet.</p>;
  return (
    <div className="notice row">
      <p className="grow">No challenge has been chosen yet. Nominate one or cast your vote.</p>
      <Link className="button primary" href={`/vote?month=${month}`}>Go to the vote</Link>
    </div>
  );
}

function PendingRequests() {
  const { group } = useApp();
  const [run, busy] = useAction();
  if (!group.pending.length) return null;
  return (
    <section className="requests" aria-label="Waiting for you to verify">
      {group.pending.slice(0, 3).map((p) => {
        const who = group.members.find((m) => m.id === p.userId);
        if (!who) return null;
        return (
          <div key={p.completionId} className="request">
            <Avatar person={who} />
            <p className="grow"><strong>{firstName(who.name)}</strong> says {shortDate(p.date)} is done. Can you confirm it?</p>
            <button className="button" disabled={busy} onClick={() => run(async () => { await api('POST', `/groups/${group.id}/days/${p.date}/verify`, { userId: p.userId }); await refreshGroup(group.id); })}>Verify</button>
          </div>
        );
      })}
      {group.pending.length > 3 && <p className="muted small">And {group.pending.length - 3} more waiting.</p>}
    </section>
  );
}

function Calendar({ view, person, selected, onSelect }: { view: MonthView; person: Member | null; selected: ISODate | null; onSelect: (d: ISODate) => void }) {
  const { group } = useApp();
  const exercises = useExercises().data;
  const dates = datesInMonth(view.month);
  const days = useMemo(() => new Map(view.challenge?.days.map((d) => [d.date, d])), [view]);
  const varied = new Set(view.challenge?.days.map((d) => d.exerciseId)).size > 1;
  const nameOf = (d: ChallengeDay) => exercises?.find((x) => x.id === d.exerciseId)?.name ?? '';

  return (
    <div className="calendar">
      {WEEKDAYS.map((w) => <div key={w} className="weekday" aria-hidden="true"><span className="wide">{w.slice(0, 3)}</span><span className="narrow">{w[0]}</span></div>)}
      {dates.map((date, i) => {
        const day = days.get(date);
        const today = date === group.today;
        const place: CSSProperties | undefined = i === 0 ? { gridColumnStart: weekdayOf(date) + 1 } : undefined;
        const number = <span className="number">{dayOf(date)}</span>;
        if (!day) {
          const rest = view.challenge && date >= view.challenge.startsOn;
          return <div key={date} className="cell off" data-today={today || undefined} style={place}>{number}{rest && <span className="goal">Rest</span>}</div>;
        }
        const goal = <span className="goal">{varied && <b>{nameOf(day)}</b>}{formatGoal(day.goal)}</span>;
        const common = { className: 'cell', 'data-today': today || undefined, 'aria-pressed': date === selected, onClick: () => onSelect(date), style: place };
        const prefix = `${longDate(date)}${today ? ', today' : ''}`;

        if (person) {
          const inGroup = wasMember(person, date);
          const status = inGroup ? personDay(group, date, view.completions.find((c) => c.userId === person.id && c.date === date)) : 'future';
          const words = { done: 'done', pending: 'waiting for someone to verify it', open: 'not done yet', missed: 'missed', future: inGroup ? 'still to come' : 'before joining' }[status];
          return (
            <button key={date} {...common} data-status={status} data-full={status === 'done' || undefined} aria-label={`${prefix}: ${words}`}>
              {number}
              <span className="mark">{status === 'done' ? <Icon name="check" /> : status === 'pending' ? <Icon name="clock" /> : null}</span>
              {goal}
            </button>
          );
        }
        const eligible = group.members.filter((m) => wasMember(m, date));
        const done = eligible.filter((m) => view.completions.some((c) => c.userId === m.id && c.date === date && c.done)).length;
        const future = date > group.today;
        return (
          <button key={date} {...common} data-status={future ? 'future' : 'counted'} data-full={(!future && done === eligible.length && done > 0) || undefined} style={{ ...place, ...(future ? {} : shade(done, eligible.length)) }}
            aria-label={future ? `${prefix}: still to come` : `${prefix}: ${done} of ${eligible.length} done, ${percent(done, eligible.length)}%`} title={future ? undefined : `${percent(done, eligible.length)}% done`}>
            {number}
            {!future && <span className="mark">{done}/{eligible.length}</span>}
            {goal}
          </button>
        );
      })}
    </div>
  );
}

function Legend({ person }: { person: Member | null }) {
  if (!person) {
    return (
      <div className="legend">
        <span className="legend-title">Share of the group that finished</span>
        <span><i className="swatch" data-status="counted" />Nobody</span>
        <span className="ramp" aria-hidden="true" />
        <span><i className="swatch" data-status="done" />Everyone</span>
      </div>
    );
  }
  return (
    <div className="legend">
      <span><i className="swatch" data-status="done" />Done</span>
      <span><i className="swatch" data-status="pending" />Waiting to be verified</span>
      <span><i className="swatch" data-status="open" />Can still be logged</span>
      <span><i className="swatch" data-status="missed" />Missed</span>
    </div>
  );
}
