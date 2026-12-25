import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, addMonths, dateInZone, datesInMonth, daysBetween, isDate, minutesInZone, weekdayOf } from '../shared/dates.ts';
import { describePlan, expandPlan, formatDuration, formatGoal, parseDuration, parsePlan, parseScheduleCsv, type Plan } from '../shared/plan.ts';
import { exercises } from '../shared/exercises.ts';

const ids = new Set(exercises.map((x) => x.id));
const hasExercise = (id: string) => ids.has(id);

test('dates handle month ends, leap years and time zones', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(datesInMonth('2028-02').length, 29);
  assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2);
  assert.equal(weekdayOf('2026-12-28'), 0); // a Monday
  assert.equal(isDate('2026-02-30'), false);
  assert.equal(dateInZone(new Date('2026-03-01T23:30:00Z'), 'Asia/Tokyo'), '2026-03-02');
  assert.equal(dateInZone(new Date('2026-03-01T07:59:00Z'), 'America/Los_Angeles'), '2026-02-28');
  assert.equal(minutesInZone(new Date('2026-03-01T00:05:00Z'), 'UTC'), 5);
});

test('same goal repeats every day and can start mid-month', () => {
  const plan: Plan = { format: 'same', exerciseId: 'push-ups', goal: { type: 'reps', target: 50 } };
  assert.equal(expandPlan(plan, '2026-01').length, 31);
  assert.deepEqual(expandPlan(plan, '2026-01', '2026-01-30').map((d) => d.date), ['2026-01-30', '2026-01-31']);
});

test('rising goal starts and ends exactly on target and never drops', () => {
  const plan: Plan = { format: 'rising', exerciseId: 'plank', goal: { type: 'time', target: 30 }, endTarget: 180 };
  for (const start of ['2026-01-01', '2026-01-20']) {
    const targets: number[] = expandPlan(plan, '2026-01', start).map((d) => d.goal.target);
    assert.equal(targets[0], 30);
    assert.equal(targets.at(-1), 180);
    assert.ok(targets.every((t, i) => i === 0 || t >= targets[i - 1]!));
    assert.ok(targets.every((t) => t % 5 === 0));
  }
  assert.deepEqual(expandPlan(plan, '2026-01', '2026-01-31').map((d) => d.goal.target), [180]);
});

test('daily schedule leaves out rest days', () => {
  const day = { exerciseId: 'plank', goal: { type: 'time' as const, target: 60 } };
  const plan: Plan = { format: 'daily', days: datesInMonth('2026-02').map((_, i) => (i % 7 === 6 ? null : day)) };
  assert.equal(expandPlan(plan, '2026-02').length, 24);
  assert.equal(describePlan(plan), '1 exercise over 24 days, 4 rest days');
});

test('plans from outside are checked', () => {
  const parse = (v: unknown) => parsePlan(v, '2026-02', hasExercise);
  const goal = { type: 'reps', target: 10 };
  assert.throws(() => parse({ format: 'same', exerciseId: 'nope', goal }), /Choose an exercise/);
  assert.throws(() => parse({ format: 'same', exerciseId: 'push-ups', goal: { type: 'reps', target: 1.5 } }), /whole number/);
  assert.throws(() => parse({ format: 'same', exerciseId: 'push-ups', goal: { type: 'reps', target: '10' } }), /whole number/);
  assert.throws(() => parse({ format: 'rising', exerciseId: 'push-ups', goal, endTarget: 10 }), /higher/);
  assert.throws(() => parse({ format: 'daily', days: [] }), /all 28 days/);
  assert.throws(() => parse({ format: 'daily', days: Array(28).fill(null) }), /at least one day/);
  assert.throws(() => parse({ format: 'daily', days: [{ exerciseId: 'x', goal }, ...Array(27).fill(null)] }), /Day 1/);
  assert.deepEqual(parse({ format: 'same', exerciseId: 'push-ups', goal: { ...goal, extra: 1 }, extra: 2 }), { format: 'same', exerciseId: 'push-ups', goal });
});

test('durations read and print', () => {
  for (const [text, s] of [['90', 90], ['1:30', 90], ['2 min', 120], ['1 min 30 s', 90], ['1:00:00', 3600], ['45s', 45], ['1h', 3600], ['', null], ['abc', null], ['1:75', null]] as const) assert.equal(parseDuration(text), s, text);
  assert.equal(formatDuration(3690), '1 h 1 min 30 s');
  assert.equal(formatGoal({ type: 'weight', target: 62.5, reps: 5 }), '62.5 kg × 5');
});

test('a month schedule can be read from CSV', () => {
  const { days, errors } = parseScheduleCsv('\uFEFFday,exercise,type,target,reps\r\n1,pushups,reps,50,\r\n2,Plank,,1:30,\r\n3,rest,,,\r\n4,"Goblet Squat",weight,16 kg,20\r\n', '2026-02', exercises);
  assert.deepEqual(errors, []);
  assert.equal(days.length, 28);
  assert.deepEqual(days[0], { exerciseId: 'push-ups', goal: { type: 'reps', target: 50 } });
  assert.deepEqual(days[1], { exerciseId: 'plank', goal: { type: 'time', target: 90 } });
  assert.equal(days[2], null);
  assert.deepEqual(days[3], { exerciseId: 'goblet-squat', goal: { type: 'weight', target: 16, reps: 20 } });
  const bad = parseScheduleCsv('1,Unknown move,reps,5\n30,Plank,time,60\n2,Plank,time,soon\n2,Plank,time,60', '2026-02', exercises);
  assert.equal(bad.errors.length, 4);
  assert.equal(parseScheduleCsv('1;Plank;time;60', '2026-02', exercises).errors.length, 0);
});

test('the exercise pool is large and complete', () => {
  assert.ok(exercises.length > 900);
  for (const x of exercises) assert.ok(x.id && x.name && x.group && x.equipment && ['reps', 'time', 'weight'].includes(x.goal), x.id);
});
