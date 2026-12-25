import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReport } from '../server/report.ts';
import { datesInMonth } from '../shared/dates.ts';

/** One letter per day from 1 March: D done, V done by video, P pending, . nothing, - rest day. */
function report(pattern: string, today: number, extra: Partial<Parameters<typeof buildReport>[0]> = {}) {
  const dates = datesInMonth('2026-03');
  const marks = [...pattern];
  return buildReport({
    userId: 'u',
    days: marks.flatMap((m, i) => (m === '-' ? [] : [{ date: dates[i]!, exerciseId: 'push-ups', goal: { type: 'reps' as const, target: 10 } }])),
    completions: marks.flatMap((m, i) => ('DVP'.includes(m) ? [{ date: dates[i]!, done: m !== 'P', hasVideo: m === 'V', loggedAt: Date.parse(`${dates[i]}T18:30:00Z`) }] : [])),
    joinedOn: '2026-03-01',
    leftOn: null,
    today: dates[today - 1]!,
    lateDays: 2,
    timezone: 'UTC',
    verifiedOthers: 0,
    exerciseName: (id) => id,
    ...extra,
  });
}

test('counts days, streaks and persistence', () => {
  const r = report('DDV.D..DDD......', 11);
  assert.equal(r.done, 7);
  assert.equal(r.elapsed, 10); // today is not over yet
  assert.equal(r.longestStreak, 3);
  assert.equal(r.currentStreak, 3); // today being open does not break it
  assert.equal(r.misses, 3);
  assert.equal(r.missesFollowedUp, 2);
  assert.equal(r.byVideo, 1);
  assert.equal(r.byPeer, 6);
  assert.equal(r.usualMinute, 18 * 60 + 30);
  assert.deepEqual(r.totals, [{ exerciseId: 'push-ups', name: 'push-ups', type: 'reps', days: 7, amount: 70 }]);
});

test('today counts as soon as it is done', () => {
  assert.equal(report('DDD', 3).elapsed, 3);
  assert.equal(report('DDD', 3).currentStreak, 3);
});

test('rest days do not break a streak or count as missed', () => {
  const r = report('DD-DD', 5);
  assert.equal(r.longestStreak, 4);
  assert.equal(r.elapsed, 4);
});

test('a day that can still be logged is open, not missed', () => {
  const r = report('DDD...', 6);
  assert.deepEqual(r.days.slice(3).map((d) => d.status), ['open', 'open', 'open']);
  assert.equal(r.misses, 0);
  assert.equal(r.currentStreak, 0);
});

test('waiting for verification pauses the current streak instead of ending it', () => {
  assert.equal(report('DDPD', 4).currentStreak, 3);
  assert.equal(report('DDPDDDDDDDDD', 12).days[2]!.status, 'missed'); // the request expired
});

test('only days as a member count', () => {
  const r = report('...DD...', 8, { joinedOn: '2026-03-04', leftOn: '2026-03-06' });
  assert.equal(r.elapsed, 2);
  assert.equal(r.done, 2);
});

test('an empty month gives zeros', () => {
  const r = report('', 1);
  assert.deepEqual([r.done, r.elapsed, r.currentStreak, r.longestStreak, r.usualMinute], [0, 0, 0, 0, null]);
});
