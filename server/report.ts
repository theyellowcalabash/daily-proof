import { dateInZone, daysBetween, minutesInZone, weekdayOf, type ISODate } from '../shared/dates.ts';
import type { ChallengeDay } from '../shared/plan.ts';
import type { DayStatus, Report } from '../shared/api.ts';

/** How long a request for verification stays open, counted from the challenge day. */
export const VERIFY_DAYS = 7;

export interface ReportInput {
  userId: string;
  days: ChallengeDay[];
  completions: { date: ISODate; done: boolean; hasVideo: boolean; loggedAt: number }[];
  joinedOn: ISODate;
  leftOn: ISODate | null;
  today: ISODate;
  lateDays: number;
  timezone: string;
  verifiedOthers: number;
  exerciseName: (id: string) => string;
}

export function buildReport(input: ReportInput): Report {
  const { today, lateDays, timezone } = input;
  const byDate = new Map(input.completions.map((c) => [c.date, c]));
  const mine = input.days
    .filter((d) => d.date >= input.joinedOn && (!input.leftOn || d.date < input.leftOn))
    .sort((a, b) => a.date.localeCompare(b.date));

  const statusOf = (date: ISODate): DayStatus => {
    const c = byDate.get(date);
    if (c?.done) return 'done';
    if (date > today) return 'future';
    const age = daysBetween(date, today);
    if (c && age <= Math.max(VERIFY_DAYS, lateDays)) return 'pending';
    return age <= lateDays ? 'open' : 'missed';
  };
  const days = mine.map((d) => ({ date: d.date, status: statusOf(d.date) }));

  let longest = 0;
  let run = 0;
  for (const d of days) {
    run = d.status === 'done' ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  // Today, and days still waiting for someone to verify them, neither add to nor break the current streak.
  let current = 0;
  for (const d of [...days].reverse()) {
    if (d.status === 'done') current++;
    else if (d.status !== 'future' && d.status !== 'pending' && d.date !== today) break;
  }

  let misses = 0;
  let missesFollowedUp = 0;
  days.forEach((d, i) => {
    const next = days[i + 1]?.status;
    if (d.status !== 'missed' || (next !== 'done' && next !== 'missed')) return;
    misses++;
    if (next === 'done') missesFollowedUp++;
  });

  const weekdays = Array.from({ length: 7 }, () => ({ done: 0, total: 0 }));
  const totals = new Map<string, Report['totals'][number]>();
  const minutes: number[] = [];
  let done = 0;
  let elapsed = 0;
  let byVideo = 0;
  let late = 0;
  mine.forEach((d, i) => {
    const isDone = days[i]!.status === 'done';
    if (!isDone && d.date >= today) return;
    elapsed++;
    const weekday = weekdays[weekdayOf(d.date)]!;
    weekday.total++;
    if (!isDone) return;
    done++;
    weekday.done++;
    const c = byDate.get(d.date)!;
    if (c.hasVideo) byVideo++;
    const loggedAt = new Date(c.loggedAt);
    if (dateInZone(loggedAt, timezone) > d.date) late++;
    else minutes.push(minutesInZone(loggedAt, timezone));
    const key = `${d.exerciseId}:${d.goal.type}`;
    const total = totals.get(key) ?? { exerciseId: d.exerciseId, name: input.exerciseName(d.exerciseId), type: d.goal.type, days: 0, amount: 0 };
    total.days++;
    total.amount = d.goal.type === 'weight' ? Math.max(total.amount, d.goal.target) : total.amount + d.goal.target;
    totals.set(key, total);
  });
  minutes.sort((a, b) => a - b);

  return {
    userId: input.userId,
    days,
    done,
    elapsed,
    currentStreak: current,
    longestStreak: longest,
    misses,
    missesFollowedUp,
    byVideo,
    byPeer: done - byVideo,
    late,
    verifiedOthers: input.verifiedOthers,
    weekdays,
    usualMinute: minutes.length ? minutes[Math.floor((minutes.length - 1) / 2)]! : null,
    totals: [...totals.values()].sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)),
  };
}
