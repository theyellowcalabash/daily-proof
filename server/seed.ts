import { copyFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { addDays, addMonths, dateInZone, dayOf, daysBetween, datesInMonth, minutesInZone, monthOf, weekdayOf, type ISODate, type ISOMonth } from '../shared/dates.ts';
import { expandPlan, type Plan, type PlanDay } from '../shared/plan.ts';
import { newId, newInviteCode, type DB } from './db.ts';
import { exercises } from './exercises.ts';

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

/** Fills an empty database with an invented group. Does nothing if anyone is already in it. */
export async function seedDemo(db: DB, dataDir: string): Promise<void> {
  if (db.prepare('SELECT 1 FROM users').get()) return;
  const rand = random(7);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const now = Date.now();
  const today = dateInZone(new Date(now), timezone);
  const current = monthOf(today);
  const videos = path.join(dataDir, 'videos');
  mkdirSync(videos, { recursive: true });

  /** A time of day on a date in the demo group's zone, never in the future. */
  const at = (date: ISODate, hour: number) => {
    const guess = Date.parse(date) + hour * 3_600_000;
    const zoned = new Date(guess);
    const drift = daysBetween(date, dateInZone(zoned, timezone)) * 1440 + minutesInZone(zoned, timezone) - hour * 60;
    return Math.round(Math.min(now, guess - drift * 60_000));
  };

  const group = newId();
  const start = addMonths(current, -2);
  db.prepare('INSERT INTO groups VALUES (?, ?, ?, 2, ?, ?)').run(group, 'Morning Movers', timezone, newInviteCode(), at(`${start}-01`, 9));
  const people = PEOPLE.map((p, i) => ({ ...p, id: newId(), joined: i === 5 ? addDays(`${addMonths(current, -1)}-01`, 9) : `${start}-01` }));
  people.forEach((p, i) => {
    db.prepare('INSERT INTO users (id, email, name, welcomed, created_at) VALUES (?, ?, ?, 1, ?)').run(p.id, `${p.name.split(' ')[0]!.normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase()}@example.com`, p.name, now - 1000 + i);
    db.prepare('INSERT INTO memberships (group_id, user_id, role, joined_on) VALUES (?, ?, ?, ?)').run(group, p.id, i === 0 ? 'admin' : 'member', p.joined);
  });

  const nominate = (month: ISOMonth, who: number, plan: Plan, title: string, voters: number[]) => {
    const id = newId();
    db.prepare('INSERT INTO nominations VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, group, month, people[who]!.id, title, JSON.stringify(plan), at(addDays(`${month}-01`, -8), 9 + who));
    for (const v of voters) db.prepare('INSERT INTO votes VALUES (?, ?, ?, ?)').run(group, month, people[v]!.id, id);
    return id;
  };
  const single = (id: string, plan: Omit<Extract<Plan, { format: 'same' }>, 'format' | 'exerciseId'>): Plan => ({ format: 'same', exerciseId: id, ...plan });
  const name = (id: string) => exercises.get(id)!.name;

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
    const nomination = nominate(month, 2, plan, title, [0, 1, 2, 4]);
    const challenge = newId();
    db.prepare('INSERT INTO challenges VALUES (?, ?, ?, ?, ?, ?)').run(challenge, group, month, nomination, `${month}-01`, at(`${month}-01`, 0));
    for (const day of expandPlan(plan, month)) {
      db.prepare('INSERT INTO challenge_days VALUES (?, ?, ?, ?)').run(challenge, day.date, day.exerciseId, JSON.stringify(day.goal));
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
        let video: string | null = null;
        if (useVideo && !waiting) {
          video = newId();
          await copyFile(new URL('./data/demo.mp4', import.meta.url), path.join(videos, video));
        }
        db.prepare(
          `INSERT INTO completions (id, group_id, user_id, date, logged_at, requested, done_at, video, video_type, video_ready, verified_by, celebrated)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'video/mp4', 1, ?, 1)`,
        ).run(newId(), group, p.id, day.date, logged, video ? 0 : 1, waiting ? null : logged, video, video || waiting ? null : verifier);
      }
    }
  }

  const next = addMonths(current, 1);
  nominate(next, 1, single('pull-ups', { goal: { type: 'reps', target: 10 } }), name('pull-ups'), [1, 3]);
  nominate(next, 4, { format: 'rising', exerciseId: 'bodyweight-squat', goal: { type: 'reps', target: 20 }, endTarget: 100 }, name('bodyweight-squat'), [2, 4, 5]);
  nominate(next, 2, mixed(next), 'Full-body mix, round two', []);
}
