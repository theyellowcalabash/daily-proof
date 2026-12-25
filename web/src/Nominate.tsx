import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { addMonths, dayOf, datesInMonth, isMonth, monthOf, weekdayOf, WEEKDAYS } from '../../shared/dates.ts';
import { formatGoal, formatTarget, parseScheduleCsv, type ExerciseSummary, type Goal, type GoalType, type Plan, type PlanDay, type PlanFormat } from '../../shared/plan.ts';
import { api, refreshGroup, useAction, useExercises } from './api.ts';
import { useApp, useParams } from './App.tsx';
import { toast } from './toast.tsx';
import { Dialog, Icon, Loading, monthName, Segmented, shortMonth } from './ui.tsx';

const FORMATS: { value: PlanFormat; title: string; text: string }[] = [
  { value: 'same', title: 'Same every day', text: 'One exercise with a fixed daily goal.' },
  { value: 'rising', title: 'Rising goal', text: 'One exercise that gets harder through the month.' },
  { value: 'daily', title: 'Different each day', text: 'A full schedule, with rest days if you want them.' },
];
const DEFAULT_TARGET: Record<GoalType, number> = { reps: 20, time: 60, weight: 20 };
const defaultGoal = (type: GoalType): Goal => (type === 'weight' ? { type, target: DEFAULT_TARGET.weight, reps: 10 } : { type, target: DEFAULT_TARGET[type] });

export function Nominate() {
  const { group } = useApp();
  const [params] = useParams();
  const [, navigate] = useLocation();
  const list = useExercises();
  const wanted = params.get('month');
  const month = isMonth(wanted) ? wanted : addMonths(monthOf(group.today), 1);

  const [format, setFormat] = useState<PlanFormat>('same');
  const [exercise, setExercise] = useState<ExerciseSummary | null>(null);
  const [goal, setGoal] = useState<Goal>(defaultGoal('reps'));
  const [endTarget, setEndTarget] = useState(40);
  const [title, setTitle] = useState('');
  const [days, setDays] = useState<(PlanDay | null)[]>(() => datesInMonth(month).map(() => null));
  const [picking, setPicking] = useState(false);
  const [run, busy] = useAction();

  if (!list.data) return <Loading error={list.error} retry={() => list.refetch()} />;
  const choose = (x: ExerciseSummary) => {
    if (x.goal !== goal.type || !exercise) {
      setGoal(defaultGoal(x.goal));
      setEndTarget(DEFAULT_TARGET[x.goal] * 2);
    }
    setExercise(x);
    setPicking(false);
  };
  const changeGoal = (next: Goal) => {
    if (next.type !== goal.type) setEndTarget(DEFAULT_TARGET[next.type] * 2);
    setGoal(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (format !== 'daily' && !exercise) return toast('Choose an exercise first.', 'error');
    const plan: Plan = format === 'daily' ? { format, days } : format === 'rising' ? { format, exerciseId: exercise!.id, goal, endTarget } : { format, exerciseId: exercise!.id, goal };
    void run(async () => {
      await api('POST', `/groups/${group.id}/votes/${month}/nominations`, { plan, title });
      await refreshGroup(group.id);
      navigate(`/vote?month=${month}`);
      toast('Your nomination is in.', 'success');
    });
  };

  return (
    <form className="page narrow-page" onSubmit={submit}>
      <header className="page-head"><div><h1>Nominate for {shortMonth(month)}</h1><p className="muted">Your group votes on these. The winner becomes everyone's challenge.</p></div></header>

      <fieldset className="formats">
        <legend className="label">Format</legend>
        {FORMATS.map((f) => (
          <label key={f.value} className="format">
            <input type="radio" name="format" checked={format === f.value} onChange={() => setFormat(f.value)} />
            <strong>{f.title}</strong><span className="muted">{f.text}</span>
          </label>
        ))}
      </fieldset>

      {format === 'daily' ? (
        <>
          <label className="field"><span>Challenge name</span><input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={60} placeholder="Full-body mix" /></label>
          <Schedule month={month} days={days} onChange={setDays} exercises={list.data} />
        </>
      ) : (
        <>
          <section className="stack">
            <h2 className="label">Exercise</h2>
            {exercise ? (
              <div className="chosen"><div className="grow"><strong>{exercise.name}</strong><p className="muted small">{exercise.group}, {exercise.equipment.toLowerCase()}</p></div><button type="button" className="button" onClick={() => setPicking(true)}>Change</button></div>
            ) : (
              <div className="row">
                <button type="button" className="button primary" onClick={() => setPicking(true)}><Icon name="search" />Choose from {list.data.length} exercises</button>
                <button type="button" className="button" onClick={() => { const pool = list.data.filter((x) => x.equipment === 'No equipment' && x.group !== 'Mobility'); choose(pool[Math.floor(Math.random() * pool.length)]!); }}><Icon name="dice" />Surprise me</button>
              </div>
            )}
          </section>
          {exercise && (
            <section className="stack">
              <h2 className="label">{format === 'rising' ? 'Goal on the first day' : 'Daily goal'}</h2>
              <GoalInput key={goal.type} goal={goal} onChange={changeGoal} />
              {format === 'rising' && (
                <>
                  <h2 className="label">Goal on the last day</h2>
                  <TargetInput key={`end-${goal.type}`} type={goal.type} value={endTarget} onChange={setEndTarget} />
                  <p className="muted">Climbs evenly from {formatTarget(goal.type, goal.target)} to {formatTarget(goal.type, endTarget)}.</p>
                </>
              )}
            </section>
          )}
        </>
      )}

      <div className="row">
        <button className="button primary" disabled={busy}>Nominate</button>
        <Link className="link-button" href={`/vote?month=${month}`}>Cancel</Link>
      </div>
      {picking && <Dialog title="Choose an exercise" onClose={() => setPicking(false)}><ExerciseSearch exercises={list.data} onPick={choose} /></Dialog>}
    </form>
  );
}

function NumberField({ label, unit, value, onChange, ...rest }: { label: string; unit: string; value: number; onChange: (n: number) => void; min?: number; max?: number; step?: number }) {
  const [text, setText] = useState(String(value));
  return (
    <label className="number-field">
      <span className="sr-only">{label}</span>
      <input type="number" inputMode="decimal" required value={text} {...rest} onChange={(e) => { setText(e.target.value); onChange(e.target.valueAsNumber || 0); }} />
      <span>{unit}</span>
    </label>
  );
}

function TargetInput({ type, value, onChange }: { type: GoalType; value: number; onChange: (n: number) => void }) {
  if (type === 'time') {
    const minutes = Math.floor(value / 60);
    const seconds = value % 60;
    return (
      <div className="row">
        <NumberField label="Minutes" unit="min" min={0} max={360} step={1} value={minutes} onChange={(m) => onChange(m * 60 + seconds)} />
        <NumberField label="Seconds" unit="s" min={0} max={59} step={1} value={seconds} onChange={(s) => onChange(minutes * 60 + s)} />
      </div>
    );
  }
  return type === 'reps'
    ? <NumberField label="Repetitions" unit="reps" min={1} max={10000} step={1} value={value} onChange={onChange} />
    : <NumberField label="Weight" unit="kg" min={0.5} max={1000} step={0.5} value={value} onChange={onChange} />;
}

function GoalInput({ goal, onChange }: { goal: Goal; onChange: (g: Goal) => void }) {
  return (
    <div className="stack">
      <Segmented label="Type of goal" value={goal.type} onChange={(type) => onChange(defaultGoal(type))} options={[{ value: 'reps', label: 'Repetitions' }, { value: 'time', label: 'Time' }, { value: 'weight', label: 'Weight' }]} />
      <div className="row">
        <TargetInput key={goal.type} type={goal.type} value={goal.target} onChange={(target) => onChange({ ...goal, target })} />
        {goal.type === 'weight' && <NumberField label="Repetitions at this weight" unit="reps" min={1} max={10000} step={1} value={goal.reps ?? 1} onChange={(reps) => onChange({ ...goal, reps })} />}
      </div>
    </div>
  );
}

const SHOWN = 60;

export function ExerciseSearch({ exercises, onPick }: { exercises: ExerciseSummary[]; onPick: (x: ExerciseSummary) => void }) {
  const [text, setText] = useState('');
  const [group, setGroup] = useState('');
  const [bodyweight, setBodyweight] = useState(false);
  const groups = useMemo(() => [...new Set(exercises.map((x) => x.group))].sort(), [exercises]);
  const words = text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(' ').filter(Boolean);
  const found = exercises
    .filter((x) => (!group || x.group === group) && (!bodyweight || x.equipment === 'No equipment'))
    .filter((x) => { const key = `${x.name} ${x.equipment}`.toLowerCase(); const joined = key.replace(/[^a-z0-9]/g, ''); return words.every((w) => key.includes(w) || joined.includes(w)); });
  // Names that begin with the search come first.
  if (words.length) found.sort((a, b) => Number(b.name.toLowerCase().startsWith(words[0]!)) - Number(a.name.toLowerCase().startsWith(words[0]!)) || a.name.length - b.name.length);
  return (
    <div className="exercise-search">
      <label className="search"><Icon name="search" /><span className="sr-only">Search exercises</span><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search, for example plank" autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && words.length && found[0]) onPick(found[0]); }} /></label>
      <div className="row">
        <label className="select"><span className="sr-only">Body area</span><select value={group} onChange={(e) => setGroup(e.target.value)}><option value="">All areas</option>{groups.map((g) => <option key={g}>{g}</option>)}</select><Icon name="down" /></label>
        <label className="check"><input type="checkbox" checked={bodyweight} onChange={(e) => setBodyweight(e.target.checked)} />No equipment</label>
      </div>
      <ul className="exercise-list">
        {found.slice(0, SHOWN).map((x) => (
          <li key={x.id}><button type="button" onClick={() => onPick(x)}><span className="grow">{x.name}</span><span className="muted small">{x.group}, {x.equipment.toLowerCase()}</span></button></li>
        ))}
      </ul>
      <p className="muted small" role="status">{!found.length ? 'Nothing matches. Try a shorter search.' : found.length > SHOWN ? `Showing ${SHOWN} of ${found.length}. Search to narrow it down.` : `${found.length} found`}</p>
    </div>
  );
}

function Schedule({ month, days, onChange, exercises }: { month: string; days: (PlanDay | null)[]; onChange: (d: (PlanDay | null)[]) => void; exercises: ExerciseSummary[] }) {
  const [editing, setEditing] = useState<number | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const dates = datesInMonth(month);
  const nameOf = (id: string) => exercises.find((x) => x.id === id)?.name ?? id;
  const set = (i: number, day: PlanDay | null) => onChange(days.map((d, j) => (j === i ? day : d)));

  const read = async (chosen: File) => {
    const result = parseScheduleCsv(await chosen.text(), month, exercises);
    setErrors(result.errors);
    if (result.errors.length) return;
    onChange(result.days);
    toast(`Schedule loaded for ${monthName(month)}.`, 'success');
  };
  const template = () => {
    const rows = dates.map((d) => (weekdayOf(d) === 6 ? `${dayOf(d)},rest,,,` : weekdayOf(d) % 2 ? `${dayOf(d)},Plank,time,1:30,` : `${dayOf(d)},Push-Ups,reps,30,`));
    const url = URL.createObjectURL(new Blob([['day,exercise,type,target,reps', ...rows].join('\n') + '\n'], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `schedule-${month}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className="stack">
      <h2 className="label">Schedule</h2>
      <p className="muted">Fill in the first week and repeat it, or upload the whole month as a CSV file.</p>
      <div className="row">
        <button type="button" className="button" disabled={!days.slice(0, 7).some(Boolean)} onClick={() => onChange(days.map((_, i) => days[i % 7]!))}>Repeat the first 7 days</button>
        <button type="button" className="button" onClick={() => file.current?.click()}><Icon name="upload" />Upload CSV</button>
        <button type="button" className="link-button" onClick={template}>Get a template</button>
        <input ref={file} type="file" accept=".csv,text/csv" hidden aria-label="Schedule file" onChange={(e) => { const chosen = e.target.files?.[0]; e.target.value = ''; if (chosen) void read(chosen); }} />
      </div>
      {!!errors.length && <div className="notice error" role="alert"><p><strong>That file needs fixing. Nothing was changed.</strong></p><ul>{errors.slice(0, 6).map((e) => <li key={e}>{e}</li>)}{errors.length > 6 && <li>And {errors.length - 6} more.</li>}</ul></div>}
      <ol className="schedule">
        {dates.map((date, i) => {
          const day = days[i];
          return (
            <li key={date}>
              <button type="button" onClick={() => setEditing(i)}>
                <span className="number">{dayOf(date)}</span><span className="muted weekday-name">{WEEKDAYS[weekdayOf(date)]!.slice(0, 3)}</span>
                {day ? <><span className="grow">{nameOf(day.exerciseId)}</span><span>{formatGoal(day.goal)}</span></> : <span className="grow muted">Rest day</span>}
              </button>
              {day && <button type="button" className="icon-button small" aria-label={`Make day ${i + 1} a rest day`} title="Make this a rest day" onClick={() => set(i, null)}><Icon name="x" /></button>}
            </li>
          );
        })}
      </ol>
      {editing !== null && (
        <Dialog title={`Day ${editing + 1}`} onClose={() => setEditing(null)}>
          <DayEditor day={days[editing] ?? null} exercises={exercises} onSave={(d) => { set(editing, d); setEditing(null); }} />
        </Dialog>
      )}
    </section>
  );
}

function DayEditor({ day, exercises, onSave }: { day: PlanDay | null; exercises: ExerciseSummary[]; onSave: (d: PlanDay) => void }) {
  const [exercise, setExercise] = useState(() => exercises.find((x) => x.id === day?.exerciseId) ?? null);
  const [goal, setGoal] = useState<Goal>(day?.goal ?? defaultGoal('reps'));
  if (!exercise) return <ExerciseSearch exercises={exercises} onPick={(x) => { setExercise(x); if (goal.type !== x.goal) setGoal(defaultGoal(x.goal)); }} />;
  const save = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // React would otherwise pass this on to the nomination form behind it
    onSave({ exerciseId: exercise.id, goal });
  };
  return (
    <form className="stack" onSubmit={save}>
      <div className="chosen"><strong className="grow">{exercise.name}</strong><button type="button" className="button" onClick={() => setExercise(null)}>Change</button></div>
      <GoalInput key={goal.type} goal={goal} onChange={setGoal} />
      <button className="button primary" disabled={!(goal.target > 0)}>Save day</button>
    </form>
  );
}
