import { dayOf, daysInMonth, datesInMonth, type ISODate, type ISOMonth } from './dates.ts';

export type GoalType = 'reps' | 'time' | 'weight';

/** target is a count for reps, seconds for time and kilograms for weight. */
export interface Goal {
  type: GoalType;
  target: number;
  /** Repetitions to do at the set weight. Only used when type is 'weight'. */
  reps?: number;
}

export interface PlanDay {
  exerciseId: string;
  goal: Goal;
}

export type Plan =
  | { format: 'same'; exerciseId: string; goal: Goal }
  | { format: 'rising'; exerciseId: string; goal: Goal; endTarget: number }
  | { format: 'daily'; days: (PlanDay | null)[] };

export type PlanFormat = Plan['format'];

export interface ChallengeDay extends PlanDay {
  date: ISODate;
}

export interface ExerciseSummary {
  id: string;
  name: string;
  group: string;
  equipment: string;
  goal: GoalType;
}

export class PlanError extends Error {}

const LIMITS: Record<GoalType, { min: number; max: number; step: number; label: string }> = {
  reps: { min: 1, max: 10_000, step: 1, label: 'Repetitions must be a whole number from 1 to 10,000.' },
  time: { min: 5, max: 21_600, step: 1, label: 'Time must be between 5 seconds and 6 hours.' },
  weight: { min: 0.5, max: 1_000, step: 0.5, label: 'Weight must be between 0.5 kg and 1,000 kg, in steps of 0.5 kg.' },
};

/** Rounding applied to in-between days of a rising goal. */
const RISE_STEP: Record<GoalType, number> = { reps: 1, time: 5, weight: 0.5 };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkTarget(type: GoalType, value: unknown): number {
  const { min, max, step, label } = LIMITS[type];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || !Number.isInteger(value / step)) {
    throw new PlanError(label);
  }
  return value;
}

function parseGoal(value: unknown): Goal {
  if (!isObject(value) || !(value.type === 'reps' || value.type === 'time' || value.type === 'weight')) {
    throw new PlanError('Choose a goal: repetitions, time or weight.');
  }
  const goal: Goal = { type: value.type, target: checkTarget(value.type, value.target) };
  if (goal.type === 'weight' && value.reps !== undefined && value.reps !== null) goal.reps = checkTarget('reps', value.reps);
  return goal;
}

/** Validates untrusted input and returns a clean plan, or throws a PlanError with a message for the user. */
export function parsePlan(value: unknown, month: ISOMonth, hasExercise: (id: string) => boolean): Plan {
  if (!isObject(value)) throw new PlanError('The challenge is missing its details.');
  const exercise = (id: unknown): string => {
    if (typeof id !== 'string' || !hasExercise(id)) throw new PlanError('Choose an exercise from the list.');
    return id;
  };
  if (value.format === 'same') return { format: 'same', exerciseId: exercise(value.exerciseId), goal: parseGoal(value.goal) };
  if (value.format === 'rising') {
    const goal = parseGoal(value.goal);
    const endTarget = checkTarget(goal.type, value.endTarget);
    if (endTarget <= goal.target) throw new PlanError('The final goal must be higher than the starting goal.');
    return { format: 'rising', exerciseId: exercise(value.exerciseId), goal, endTarget };
  }
  if (value.format === 'daily') {
    const length = daysInMonth(month);
    if (!Array.isArray(value.days) || value.days.length !== length) throw new PlanError(`The schedule needs all ${length} days of the month.`);
    const days = value.days.map((day, i) => {
      if (day === null) return null;
      try {
        if (!isObject(day)) throw new PlanError('Choose an exercise or mark it as a rest day.');
        return { exerciseId: exercise(day.exerciseId), goal: parseGoal(day.goal) };
      } catch (e) {
        if (e instanceof PlanError) throw new PlanError(`Day ${i + 1}: ${e.message}`);
        throw e;
      }
    });
    if (!days.some(Boolean)) throw new PlanError('Add an exercise to at least one day.');
    return { format: 'daily', days };
  }
  throw new PlanError('Choose a challenge format.');
}

/** Turns a plan into one entry per active day. Days before startsOn and rest days are left out. */
export function expandPlan(plan: Plan, month: ISOMonth, startsOn: ISODate = `${month}-01`): ChallengeDay[] {
  const dates = datesInMonth(month).filter((d) => d >= startsOn);
  if (plan.format === 'daily') {
    return dates.flatMap((date) => {
      const day = plan.days[dayOf(date) - 1];
      return day ? [{ date, exerciseId: day.exerciseId, goal: day.goal }] : [];
    });
  }
  return dates.map((date, i) => {
    if (plan.format === 'same') return { date, exerciseId: plan.exerciseId, goal: plan.goal };
    const step = RISE_STEP[plan.goal.type];
    const share = dates.length === 1 ? 1 : i / (dates.length - 1);
    const exact = plan.goal.target + (plan.endTarget - plan.goal.target) * share;
    const target = i === 0 && dates.length > 1 ? plan.goal.target : i === dates.length - 1 ? plan.endTarget : Math.max(plan.goal.target, Math.min(plan.endTarget, Math.round(exact / step) * step));
    return { date, exerciseId: plan.exerciseId, goal: { ...plan.goal, target } };
  });
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  return [h && `${h} h`, m && `${m} min`, s && `${s} s`].filter(Boolean).join(' ') || '0 s';
}

export function formatTarget(type: GoalType, target: number): string {
  if (type === 'reps') return `${target.toLocaleString('en')} ${target === 1 ? 'rep' : 'reps'}`;
  if (type === 'time') return formatDuration(target);
  return `${target.toLocaleString('en')} kg`;
}

export const formatGoal = (goal: Goal): string =>
  formatTarget(goal.type, goal.target) + (goal.type === 'weight' && goal.reps ? ` × ${goal.reps}` : '');

export function describePlan(plan: Plan): string {
  if (plan.format === 'same') return `${formatGoal(plan.goal)} every day`;
  if (plan.format === 'rising') return `${formatGoal(plan.goal)}, rising to ${formatGoal({ ...plan.goal, target: plan.endTarget })}`;
  const active = plan.days.filter((d) => d !== null);
  const exercises = new Set(active.map((d) => d.exerciseId)).size;
  const rest = plan.days.length - active.length;
  return `${exercises} ${exercises === 1 ? 'exercise' : 'exercises'} over ${active.length} days${rest ? `, ${rest} rest ${rest === 1 ? 'day' : 'days'}` : ''}`;
}

/** Accepts "90", "1:30", "2 min", "1 min 30 s" and "45s". Returns seconds, or null if it can't be read. */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  const clock = t.match(/^(?:(\d+):)?(\d{1,2}):([0-5]\d)$/);
  if (clock) return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const words = t.match(/^(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?\s*(?:(\d+)\s*s(?:ec(?:ond)?s?)?)?$/);
  if (!words || !(words[1] || words[2] || words[3])) return null;
  return Number(words[1] ?? 0) * 3600 + Number(words[2] ?? 0) * 60 + Number(words[3] ?? 0);
}

const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { cells.push(cell.trim()); cell = ''; }
    else cell += c;
  }
  cells.push(cell.trim());
  return cells;
}

/**
 * Reads a month schedule with the columns day, exercise, type, target, reps.
 * Days that are missing or named "rest" become rest days.
 */
export function parseScheduleCsv(text: string, month: ISOMonth, exercises: ExerciseSummary[]): { days: (PlanDay | null)[]; errors: string[] } {
  const length = daysInMonth(month);
  const days: (PlanDay | null)[] = Array.from({ length }, () => null);
  const seen = new Set<number>();
  const errors: string[] = [];
  const byName = new Map(exercises.map((x) => [nameKey(x.name), x]));
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const delimiter = (lines.find((l) => l.trim()) ?? '').includes(';') ? ';' : ',';
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const [dayText = '', name = '', typeText = '', targetText = '', repsText = ''] = splitCsvLine(line, delimiter);
    if (dayText.toLowerCase() === 'day') return;
    const at = `Line ${i + 1}`;
    const day = Number(dayText);
    if (!Number.isInteger(day) || day < 1 || day > length) return void errors.push(`${at}: "${dayText}" is not a day from 1 to ${length}.`);
    if (seen.has(day)) return void errors.push(`${at}: day ${day} appears twice.`);
    seen.add(day);
    if (name.toLowerCase() === 'rest') return;
    const exercise = byName.get(nameKey(name));
    if (!exercise) return void errors.push(`${at}: "${name}" is not in the exercise list.`);
    const type = (typeText.toLowerCase() || exercise.goal) as GoalType;
    if (!(type in LIMITS)) return void errors.push(`${at}: "${typeText}" should be reps, time or weight.`);
    const target = type === 'time' ? parseDuration(targetText) : targetText ? Number(targetText.replace(/\s*(kg|reps?)$/i, '')) : NaN;
    try {
      days[day - 1] = { exerciseId: exercise.id, goal: parseGoal({ type, target, ...(type === 'weight' && repsText ? { reps: Number(repsText) } : {}) }) };
    } catch (e) {
      if (!(e instanceof PlanError)) throw e;
      errors.push(`${at}: ${e.message}`);
    }
  });
  if (!seen.size) errors.push('No days found. Each line should look like: 1,Push-Ups,reps,50');
  return { days, errors };
}
