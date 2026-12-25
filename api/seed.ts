import { addDays, addMonths, dateInZone, dayOf, daysBetween, datesInMonth, minutesInZone, monthOf, weekdayOf, type ISODate, type ISOMonth } from '../shared/dates.ts';
import { expandPlan, type Plan, type PlanDay } from '../shared/plan.ts';
import { exercises } from '../shared/exercises.ts';
import { VIDEO_DAYS } from '../shared/api.ts';
import { newId, newInviteCode, type Db } from './http.ts';

/** Small deterministic random generator, so the demo looks the same each time. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PEOPLE = [
  { name: 'Maya Lindqvist', keen: 0.95, video: 0.8, hour: 7 },
  { name: 'Tomás Rivera', keen: 0.82, video: 0.5, hour: 18 },
  { name: 'Priya Nair', keen: 0.88, video: 0.7, hour: 12 },
  { name: 'Jonah Weiss', keen: 0.6, video: 0.3, hour: 21 },
  { name: 'Aiko Tanaka', keen: 0.75, video: 0.9, hour: 6 },
  { name: 'Sam Okafor', keen: 0.45, video: 0.4, hour: 20 },
];

const exerciseNames = new Map(exercises.map((x) => [x.id, x.name]));

/** Fills an empty database with an invented group. `saveVideo` stores the sample video under a path. */
export async function seedDemo(db: Db, saveVideo: (path: string) => number): Promise<void> {
  const insert = (table: string, row: Record<string, unknown>) =>
    db.query(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  const rand = random(7);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const now = Date.now();
  const today = dateInZone(new Date(now), timezone);
  const current = monthOf(today);

  /** A time of day on a date in the demo group's zone, never in the future. */
  const at = (date: ISODate, hour: number) => {
    const guess = Date.parse(date) + hour * 3_600_000;
    const zoned = new Date(guess);
    const drift = daysBetween(date, dateInZone(zoned, timezone)) * 1440 + minutesInZone(zoned, timezone) - hour * 60;
    return Math.round(Math.min(now, guess - drift * 60_000));
  };

  const group = newId();
  const start = addMonths(current, -2);
  await insert('groups', { id: group, name: 'Morning Movers', timezone, invite_code: newInviteCode(), created_at: at(`${start}-01`, 9) });
  const people = PEOPLE.map((p, i) => ({ ...p, id: newId(), joined: i === 5 ? addDays(`${addMonths(current, -1)}-01`, 9) : `${start}-01` }));
  for (const [i, p] of people.entries()) {
    const email = `${p.name.split(' ')[0]!.normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase()}@example.com`;
    await insert('users', { id: p.id, email, name: p.name, welcomed: true, created_at: now - 1000 + i });
    await insert('memberships', { group_id: group, user_id: p.id, role: i === 0 ? 'admin' : 'member', joined_on: p.joined });
  }

  const nominate = async (month: ISOMonth, who: number, plan: Plan, title: string, voters: number[]) => {
    const id = newId();
    await insert('nominations', { id, group_id: group, month, user_id: people[who]!.id, title, plan: JSON.stringify(plan), created_at: at(addDays(`${month}-01`, -8), 9 + who) });
    for (const v of voters) await insert('votes', { group_id: group, month, user_id: people[v]!.id, nomination_id: id });
    return id;
  };
  const single = (id: string, plan: Omit<Extract<Plan, { format: 'same' }>, 'format' | 'exerciseId'>): Plan => ({ format: 'same', exerciseId: id, ...plan });
  const name = (id: string) => exerciseNames.get(id)!;

  const week: (PlanDay | null)[] = [
    { exerciseId: 'push-ups', goal: { type: 'reps', target: 40 } },
    { exerciseId: 'plank', goal: { type: 'time', target: 120 } },
    { exerciseId: 'goblet-squat', goal: { type: 'weight', target: 16, reps: 20 } },
    { exerciseId: 'mountain-climbers', goal: { type: 'reps', target: 60 } },
    { exerciseId: 'wall-sit', goal: { type: 'time', target: 90 } },
    { exerciseId: 'burpees', goal: { type: 'reps', target: 25 } },
    null,
  ];
  const mixed = (month: ISOMonth): Plan => ({ format: 'daily', days: datesInMonth(month).map((d) => week[weekdayOf(d)]!) });

  const months: [ISOMonth, Plan, string][] = [
    [start, single('push-ups', { goal: { type: 'reps', target: 30 } }), name('push-ups')],
    [addMonths(current, -1), { format: 'rising', exerciseId: 'plank', goal: { type: 'time', target: 30 }, endTarget: 180 }, name('plank')],
    [current, mixed(current), 'Full-body mix'],
  ];
  for (const [month, plan, title] of months) {
    const nomination = await nominate(month, 2, plan, title, [0, 1, 2, 4]);
    const challenge = newId();
    await insert('challenges', { id: challenge, group_id: group, month, nomination_id: nomination, starts_on: `${month}-01`, created_at: at(`${month}-01`, 0) });
    for (const day of expandPlan(plan, month)) {
      await insert('challenge_days', { challenge_id: challenge, date: day.date, exercise_id: day.exerciseId, goal: JSON.stringify(day.goal) });
      if (day.date > today) continue;
      for (const [i, p] of people.entries()) {
        const slump = i === 3 && dayOf(day.date) > 9 && dayOf(day.date) < 15;
        const roll = rand();
        const useVideo = rand() < p.video;
        const minutes = rand();
        if (day.date < p.joined || slump || roll > p.keen) continue;
        // Leave today open for the first two people so there is something to do in the demo.
        if (day.date === today && i !== 2 && i !== 4) continue;
        const waiting = i === 1 && day.date === addDays(today, -1);
        const others = people.filter((o) => o.id !== p.id && o.joined <= day.date);
        const verifier = others[Math.floor(minutes * others.length)]!.id;
        const logged = at(day.date, p.hour + minutes);
        const byVideo = useVideo && !waiting;
        const deleteAfter = logged + VIDEO_DAYS * 86_400_000;
        let video: string | null = null;
        if (byVideo && deleteAfter > now) {
          video = `${group}/${p.id}/${day.date}-${newId()}`;
          await insert('videos', { path: video, bytes: saveVideo(video), delete_after: deleteAfter });
        }
        await insert('completions', {
          id: newId(), group_id: group, user_id: p.id, date: day.date, logged_at: logged, requested: !byVideo, done_at: waiting ? null : logged,
          by_video: byVideo, video, verified_by: byVideo || waiting ? null : verifier, celebrated: true,
        });
      }
    }
  }

  const next = addMonths(current, 1);
  await nominate(next, 1, single('pull-ups', { goal: { type: 'reps', target: 10 } }), name('pull-ups'), [1, 3]);
  await nominate(next, 4, { format: 'rising', exerciseId: 'bodyweight-squat', goal: { type: 'reps', target: 20 }, endTarget: 100 }, name('bodyweight-squat'), [2, 4, 5]);
  await nominate(next, 2, mixed(next), 'Full-body mix, round two', []);
}
