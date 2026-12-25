import { addDays, addMonths, dateInZone, datesInMonth, daysBetween, isDate, isMonth, monthOf, type ISODate, type ISOMonth } from '../shared/dates.ts';
import { describePlan, expandPlan, parsePlan, PlanError, type ChallengeDay, type Goal, type Plan } from '../shared/plan.ts';
import { MAX_VIDEO_MB, VIDEO_DAYS, type Challenge, type Completion, type Group, type Me, type Member, type MonthView, type Nomination, type Report, type UploadTicket, type VoteView } from '../shared/api.ts';
import { exercises as exerciseList } from '../shared/exercises.ts';
import { HttpError, isVideo, newId, newInviteCode, text, type Db, type Files, type GroupEvent, type Identity } from './http.ts';
import { buildReport, VERIFY_DAYS } from './report.ts';

export interface Services {
  db: Db;
  files: Files;
  /** Who a sign-in token belongs to, or null if it isn't valid. */
  identify(token: string): Promise<Identity | null>;
  /** Tells everyone who has the group open that something changed. */
  notify(groupId: string, event: GroupEvent): Promise<void>;
  /** Lets work finish after the response has been sent. */
  background?(work: Promise<unknown>): void;
  now?(): number;
}

interface UserRow { id: string; email: string; name: string; avatar: string | null; welcomed: boolean }
interface GroupRow { id: string; name: string; timezone: string; late_days: number; invite_code: string }
interface MembershipRow { group_id: string; user_id: string; role: 'admin' | 'member'; joined_on: ISODate; left_on: ISODate | null }
interface NominationRow { id: string; group_id: string; month: ISOMonth; user_id: string; title: string; plan: string; created_at: number }
interface ChallengeRow { id: string; month: ISOMonth; nomination_id: string; starts_on: ISODate }
interface CompletionRow {
  id: string; group_id: string; user_id: string; date: ISODate; note: string | null; logged_at: number; requested: boolean;
  done_at: number | null; by_video: boolean; video: string | null; verified_by: string | null; watchable: boolean;
}

/** What a request has to work with. Changes run in a transaction, so always use this `db`. */
interface Ctx {
  db: Db;
  user: UserRow;
  params: Record<string, string>;
  query: URLSearchParams;
  body: any;
  notify(groupId: string, event: GroupEvent): void;
}
interface GroupCtx extends Ctx {
  group: GroupRow;
  membership: MembershipRow;
  today: ISODate;
}
interface Route { method: string; pattern: RegExp; admin: boolean; inGroup: boolean; run: (c: any) => Promise<unknown> }

const MB = 1048576;
const DAY = 86_400_000;
const MAX_NOMINATIONS = 3;
const MAX_GROUPS = 20;
const MAX_STORED_BYTES = 950 * MB; // just under the free plan's 1 GB

const exercises = new Map(exerciseList.map((x) => [x.id, x.name]));

const cors = {
  'Access-Control-Allow-Origin': '*', // safe, because requests carry a token rather than cookies
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Max-Age': '86400',
};
const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

export function createApi(services: Services) {
  const { files } = services;
  const now = services.now ?? Date.now;
  const routes: Route[] = [];
  const add = (path: string, run: Route['run'], inGroup: boolean, admin = false) => {
    const [method, pattern] = path.split(' ') as [string, string];
    routes.push({ method, pattern: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), run, inGroup, admin });
  };
  const on = (path: string, run: (c: Ctx) => Promise<unknown>) => add(path, run, false);
  /** For active members of the group only. The path is relative to it. */
  const inGroup = (path: string, run: (c: GroupCtx) => Promise<unknown>) => add(path.replace(' ', ' /groups/:groupId'), run, true);
  const byAdmin = (path: string, run: (c: GroupCtx) => Promise<unknown>) => add(path.replace(' ', ' /groups/:groupId'), run, true, true);

  const one = async <T>(db: Db, sql: string, ...params: unknown[]): Promise<T | undefined> => (await db.query<T>(sql, params))[0];
  const exists = async (db: Db, sql: string, ...params: unknown[]) => (await db.query(sql, params)).length > 0;
  const ok = { ok: true };

  // ───────────────────────────── Your profile ─────────────────────────────

  const readMe = async (db: Db, userId: string): Promise<Me> => {
    const u = (await one<UserRow>(db, 'SELECT * FROM users WHERE id = $1', userId))!;
    const groups = await db.query<Me['groups'][number]>(
      'SELECT g.id, g.name FROM groups g JOIN memberships m ON m.group_id = g.id WHERE m.user_id = $1 AND m.left_on IS NULL ORDER BY m.joined_on, g.created_at', [userId]);
    return { id: u.id, name: u.name, email: u.email, avatar: u.avatar, welcomed: u.welcomed, groups };
  };
  const changedMe = async (c: Ctx): Promise<Me> => {
    const me = await readMe(c.db, c.user.id);
    for (const g of me.groups) c.notify(g.id, { kind: 'update' });
    return me;
  };

  on('GET /me', (c) => readMe(c.db, c.user.id));

  on('PATCH /me', async (c) => {
    await c.db.query('UPDATE users SET name = $1, welcomed = TRUE WHERE id = $2', [text(c.body.name, 'Your name', 40), c.user.id]);
    return changedMe(c);
  });

  on('PUT /me/avatar', async (c) => {
    // The web app has already cropped and shrunk it, so anything else is refused.
    const [, jpeg] = /^data:image\/jpeg;base64,(\/9j\/[A-Za-z0-9+/]+={0,2})$/.exec(String(c.body.image)) ?? [];
    if (!jpeg) throw new HttpError(415, 'That picture could not be read. Try a different one.');
    const id = newId();
    await c.db.query('INSERT INTO avatars (id, user_id, jpeg) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET id = excluded.id, jpeg = excluded.jpeg', [id, c.user.id, jpeg]);
    await c.db.query('UPDATE users SET avatar = $1 WHERE id = $2', [id, c.user.id]);
    return changedMe(c);
  });

  on('DELETE /me/avatar', async (c) => {
    await c.db.query('DELETE FROM avatars WHERE user_id = $1', [c.user.id]);
    await c.db.query('UPDATE users SET avatar = NULL WHERE id = $1', [c.user.id]);
    return changedMe(c);
  });

  on('GET /avatars/:id', async (c) => {
    const row = await one<{ jpeg: string }>(c.db,
      `SELECT a.jpeg FROM avatars a WHERE a.id = $1 AND (a.user_id = $2 OR EXISTS (
         SELECT 1 FROM memberships t JOIN memberships m ON t.group_id = m.group_id WHERE t.user_id = a.user_id AND m.user_id = $2 AND m.left_on IS NULL))`,
      c.params.id, c.user.id);
    if (!row) throw new HttpError(404, 'Picture not found.');
    return { image: `data:image/jpeg;base64,${row.jpeg}` };
  });

  // ───────────────────────────── Groups ─────────────────────────────

  const todayIn = (timezone: string): ISODate => dateInZone(new Date(now()), timezone);

  const readTimezone = (value: unknown): string => {
    try {
      return new Intl.DateTimeFormat('en', { timeZone: text(value, 'The time zone', 64) }).resolvedOptions().timeZone;
    } catch {
      throw new HttpError(400, 'Choose a time zone from the list.');
    }
  };

  const addMember = async (c: Ctx, group: GroupRow, role: 'admin' | 'member') => {
    const { count } = (await one<{ count: number }>(c.db, 'SELECT COUNT(*)::int AS count FROM memberships WHERE user_id = $1 AND group_id != $2 AND left_on IS NULL', c.user.id, group.id))!;
    if (count >= MAX_GROUPS) throw new HttpError(409, `You can be in up to ${MAX_GROUPS} groups.`);
    await c.db.query('INSERT INTO memberships (group_id, user_id, role, joined_on) VALUES ($1, $2, $3, $4) ON CONFLICT (group_id, user_id) DO UPDATE SET left_on = NULL',
      [group.id, c.user.id, role, todayIn(group.timezone)]);
  };

  on('POST /groups', async (c) => {
    const group: GroupRow = { id: newId(), name: text(c.body.name, 'The group name', 60), timezone: readTimezone(c.body.timezone), late_days: 2, invite_code: newInviteCode() };
    await c.db.query('INSERT INTO groups (id, name, timezone, late_days, invite_code, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [group.id, group.name, group.timezone, group.late_days, group.invite_code, now()]);
    await addMember(c, group, 'admin');
    return { id: group.id };
  });

  on('POST /groups/join', async (c) => {
    const code = String(c.body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const group = await one<GroupRow>(c.db, 'SELECT * FROM groups WHERE invite_code = $1', code);
    if (!group) throw new HttpError(404, 'That invite code does not match a group. Check it with the person who sent it.');
    await addMember(c, group, 'member');
    c.notify(group.id, { kind: 'update' });
    return { id: group.id };
  });

  const verifyLimit = (group: GroupRow) => Math.max(VERIFY_DAYS, group.late_days);

  inGroup('GET ', async ({ db, group, membership, today, user }) => {
    const isAdmin = membership.role === 'admin';
    const [rows, pending, uncelebrated] = await Promise.all([
      db.query<UserRow & MembershipRow>(
        'SELECT u.id, u.name, u.avatar, u.email, m.role, m.joined_on, m.left_on FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.group_id = $1 ORDER BY lower(u.name), u.id', [group.id]),
      db.query<Group['pending'][number]>(
        `SELECT c.id AS "completionId", c.user_id AS "userId", c.date FROM completions c JOIN memberships m ON m.group_id = c.group_id AND m.user_id = c.user_id
         WHERE c.group_id = $1 AND c.user_id != $2 AND c.requested AND c.done_at IS NULL AND m.left_on IS NULL AND c.date >= $3 ORDER BY c.date`,
        [group.id, user.id, addDays(today, -verifyLimit(group))]),
      db.query<{ date: ISODate }>('SELECT date FROM completions WHERE group_id = $1 AND user_id = $2 AND done_at IS NOT NULL AND NOT celebrated ORDER BY date', [group.id, user.id]),
    ]);
    return {
      id: group.id,
      name: group.name,
      timezone: group.timezone,
      lateDays: group.late_days,
      inviteCode: group.invite_code,
      role: membership.role,
      today,
      members: rows.map((r): Member => ({ id: r.id, name: r.name, avatar: r.avatar, role: r.role, joinedOn: r.joined_on, leftOn: r.left_on, ...(isAdmin && !r.left_on ? { email: r.email } : {}) })),
      pending,
      uncelebrated: uncelebrated.map((r) => r.date),
    } satisfies Group;
  });

  byAdmin('PATCH ', async ({ db, group, body, notify }) => {
    const lateDays = Number(body.lateDays);
    if (!Number.isInteger(lateDays) || lateDays < 0 || lateDays > 7) throw new HttpError(400, 'Late proof can be allowed for 0 to 7 days.');
    await db.query('UPDATE groups SET name = $1, timezone = $2, late_days = $3 WHERE id = $4', [text(body.name, 'The group name', 60), readTimezone(body.timezone), lateDays, group.id]);
    notify(group.id, { kind: 'update' });
    return ok;
  });

  byAdmin('POST /invite', async ({ db, group, notify }) => {
    await db.query('UPDATE groups SET invite_code = $1 WHERE id = $2', [newInviteCode(), group.id]);
    notify(group.id, { kind: 'update' });
    return ok;
  });

  const activeMember = async (db: Db, groupId: string, userId: unknown): Promise<MembershipRow> => {
    const m = await one<MembershipRow>(db, 'SELECT * FROM memberships WHERE group_id = $1 AND user_id = $2 AND left_on IS NULL', groupId, String(userId));
    if (!m) throw new HttpError(404, 'That person is not in this group.');
    return m;
  };

  const requireAnotherAdmin = async (db: Db, groupId: string, userId: string) => {
    if (!(await exists(db, "SELECT 1 FROM memberships WHERE group_id = $1 AND user_id != $2 AND role = 'admin' AND left_on IS NULL", groupId, userId))) {
      throw new HttpError(409, 'Make someone else an admin first, so the group still has one.');
    }
  };

  byAdmin('PATCH /members/:userId', async ({ db, group, params, body, notify }) => {
    const member = await activeMember(db, group.id, params.userId);
    const role = body.role === 'admin' ? 'admin' : 'member';
    if (role === 'member' && member.role === 'admin') await requireAnotherAdmin(db, group.id, member.user_id);
    await db.query('UPDATE memberships SET role = $1 WHERE group_id = $2 AND user_id = $3', [role, group.id, member.user_id]);
    notify(group.id, { kind: 'update' });
    return ok;
  });

  inGroup('DELETE /members/:userId', async ({ db, group, membership, today, user, params, notify }) => {
    const member = await activeMember(db, group.id, params.userId);
    if (member.user_id !== user.id && membership.role !== 'admin') throw new HttpError(403, 'Only a group admin can do that.');
    if (member.role === 'admin') await requireAnotherAdmin(db, group.id, member.user_id);
    await db.query("UPDATE memberships SET left_on = $1, role = 'member' WHERE group_id = $2 AND user_id = $3", [today, group.id, member.user_id]);
    await db.query('DELETE FROM votes WHERE group_id = $1 AND user_id = $2 AND month NOT IN (SELECT month FROM challenges WHERE group_id = $1)', [group.id, member.user_id]);
    notify(group.id, { kind: 'update' });
    return ok;
  });

  // ───────────────────────────── Voting ─────────────────────────────

  const findChallenge = (db: Db, groupId: string, month: ISOMonth) => one<ChallengeRow>(db, 'SELECT * FROM challenges WHERE group_id = $1 AND month = $2', groupId, month);

  const readNominations = (db: Db, groupId: string, month: ISOMonth) =>
    // Most votes first, and the earlier nomination wins a tie.
    db.query<NominationRow>(
      `SELECT n.* FROM nominations n WHERE n.group_id = $1 AND n.month = $2
       ORDER BY (SELECT COUNT(*) FROM votes v WHERE v.nomination_id = n.id) DESC, n.created_at, n.id`, [groupId, month]);

  const startChallenge = async (db: Db, group: GroupRow, month: ISOMonth, startsOn: ISODate) => {
    const [winner] = await readNominations(db, group.id, month);
    if (!winner) throw new HttpError(409, 'Nobody has nominated a challenge yet.');
    const days = expandPlan(JSON.parse(winner.plan) as Plan, month, startsOn);
    if (!days.length) throw new HttpError(409, 'The leading challenge has no active days left this month.');
    const id = newId();
    await db.query('INSERT INTO challenges (id, group_id, month, nomination_id, starts_on, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [id, group.id, month, winner.id, startsOn, now()]);
    const row = (_: unknown, i: number) => `($1, $${i * 3 + 2}, $${i * 3 + 3}, $${i * 3 + 4})`;
    await db.query(`INSERT INTO challenge_days (challenge_id, date, exercise_id, goal) VALUES ${days.map(row).join(', ')}`, [id, ...days.flatMap((d) => [d.date, d.exerciseId, JSON.stringify(d.goal)])]);
  };

  /** Months that have begun without a challenge, although people nominated one in time. */
  const monthsToSettle = async (db: Db, group: GroupRow, today: ISODate): Promise<ISOMonth[]> => {
    const due = await db.query<{ month: ISOMonth; first: number }>(
      `SELECT n.month, MIN(n.created_at) AS first FROM nominations n WHERE n.group_id = $1 AND n.month <= $2
         AND n.month NOT IN (SELECT month FROM challenges WHERE group_id = $1)
         AND n.month NOT IN (SELECT month FROM manual_months WHERE group_id = $1)
       GROUP BY n.month`, [group.id, monthOf(today)]);
    // If nominating only started after the month began, an admin chooses when to start.
    return due.filter(({ month, first }) => dateInZone(new Date(first), group.timezone) < `${month}-01`).map((d) => d.month);
  };

  /** Takes the group's lock, so two changes to the same group never overlap. */
  const lockGroup = (db: Db, id: string) => one<GroupRow>(db, 'SELECT * FROM groups WHERE id = $1 FOR UPDATE', id);

  /**
   * Closes voting for months that have begun. This runs whenever the group is opened, so nothing has to
   * run at midnight. Votes can't change in between, because changing one would run this first.
   */
  const settle = async (db: Db, group: GroupRow, today: ISODate) => {
    for (const month of await monthsToSettle(db, group, today)) await startChallenge(db, group, month, `${month}-01`);
  };

  const monthParam = (value: unknown): ISOMonth => {
    if (!isMonth(value)) throw new HttpError(400, 'That month is not valid.');
    return value;
  };

  const openVote = async ({ db, group, today, params }: GroupCtx): Promise<ISOMonth> => {
    const month = monthParam(params.month);
    const current = monthOf(today);
    if (month < current) throw new HttpError(409, 'That month is over.');
    if (month > addMonths(current, 1)) throw new HttpError(409, 'Voting for that month has not opened yet.');
    if (await findChallenge(db, group.id, month)) throw new HttpError(409, 'Voting for that month has closed.');
    return month;
  };

  const hasProof = (db: Db, groupId: string, month: ISOMonth) => exists(db, 'SELECT 1 FROM completions WHERE group_id = $1 AND date BETWEEN $2 AND $3 LIMIT 1', groupId, `${month}-01`, `${month}-31`);

  inGroup('GET /votes/:month', async ({ db, group, today, params }) => {
    const month = monthParam(params.month);
    const [challenge, voters, nominations, proof] = await Promise.all([
      findChallenge(db, group.id, month),
      db.query<{ nomination_id: string; user_id: string }>('SELECT nomination_id, user_id FROM votes WHERE group_id = $1 AND month = $2', [group.id, month]),
      readNominations(db, group.id, month),
      hasProof(db, group.id, month),
    ]);
    return {
      month,
      status: challenge ? 'decided' : month < monthOf(today) ? 'past' : 'open',
      closesOn: month > monthOf(today) ? `${month}-01` : null,
      winnerId: challenge?.nomination_id ?? null,
      canReopen: !!challenge && month >= monthOf(today) && !proof,
      nominations: nominations.map((n): Nomination => {
        const plan = JSON.parse(n.plan) as Plan;
        return { id: n.id, title: n.title, description: describePlan(plan), plan, userId: n.user_id, voters: voters.filter((v) => v.nomination_id === n.id).map((v) => v.user_id) };
      }),
    } satisfies VoteView;
  });

  inGroup('POST /votes/:month/nominations', async (c) => {
    const { db, group, user, body } = c;
    const month = await openVote(c);
    const plan = parsePlan(body.plan, month, (id) => exercises.has(id));
    const title = plan.format === 'daily' ? text(body.title, 'The challenge name', 60) : exercises.get(plan.exerciseId)!;
    const { count } = (await one<{ count: number }>(db, 'SELECT COUNT(*)::int AS count FROM nominations WHERE group_id = $1 AND month = $2 AND user_id = $3', group.id, month, user.id))!;
    if (count >= MAX_NOMINATIONS) throw new HttpError(409, `You can nominate up to ${MAX_NOMINATIONS} challenges a month. Remove one to add another.`);
    const id = newId();
    await db.query('INSERT INTO nominations (id, group_id, month, user_id, title, plan, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, group.id, month, user.id, title, JSON.stringify(plan), now()]);
    // Nominating counts as your vote if you have not voted yet.
    await db.query('INSERT INTO votes (group_id, month, user_id, nomination_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [group.id, month, user.id, id]);
    c.notify(group.id, { kind: 'update' });
    return { id };
  });

  const nominationIn = async (db: Db, groupId: string, month: ISOMonth, id: unknown): Promise<NominationRow> => {
    const n = await one<NominationRow>(db, 'SELECT * FROM nominations WHERE id = $1 AND group_id = $2 AND month = $3', String(id), groupId, month);
    if (!n) throw new HttpError(404, 'That nomination has been removed.');
    return n;
  };

  inGroup('DELETE /votes/:month/nominations/:id', async (c) => {
    const month = await openVote(c);
    const nomination = await nominationIn(c.db, c.group.id, month, c.params.id);
    if (nomination.user_id !== c.user.id && c.membership.role !== 'admin') throw new HttpError(403, 'You can only remove your own nominations.');
    await c.db.query('DELETE FROM nominations WHERE id = $1', [nomination.id]);
    c.notify(c.group.id, { kind: 'update' });
    return ok;
  });

  inGroup('PUT /votes/:month', async (c) => {
    const month = await openVote(c);
    const nomination = await nominationIn(c.db, c.group.id, month, c.body.nominationId);
    await c.db.query('INSERT INTO votes (group_id, month, user_id, nomination_id) VALUES ($1, $2, $3, $4) ON CONFLICT (group_id, month, user_id) DO UPDATE SET nomination_id = excluded.nomination_id',
      [c.group.id, month, c.user.id, nomination.id]);
    c.notify(c.group.id, { kind: 'update' });
    return ok;
  });

  byAdmin('POST /votes/:month/close', async (c) => {
    const month = await openVote(c);
    await startChallenge(c.db, c.group, month, month === monthOf(c.today) ? c.today : `${month}-01`);
    c.notify(c.group.id, { kind: 'update' });
    return ok;
  });

  byAdmin('POST /votes/:month/reopen', async ({ db, group, today, params, notify }) => {
    const month = monthParam(params.month);
    if (!(await findChallenge(db, group.id, month)) || month < monthOf(today)) throw new HttpError(409, 'There is no challenge to reopen for that month.');
    if (await hasProof(db, group.id, month)) throw new HttpError(409, 'Someone has already logged proof, so this challenge can no longer change.');
    await db.query('DELETE FROM challenges WHERE group_id = $1 AND month = $2', [group.id, month]);
    if (month === monthOf(today)) await db.query('INSERT INTO manual_months (group_id, month) VALUES ($1, $2) ON CONFLICT DO NOTHING', [group.id, month]);
    notify(group.id, { kind: 'update' });
    return ok;
  });

  // ───────────────────────────── The calendar ─────────────────────────────

  const toDay = (r: { date: ISODate; exercise_id: string; goal: string }): ChallengeDay => ({ date: r.date, exerciseId: r.exercise_id, goal: JSON.parse(r.goal) as Goal });
  const toCompletion = (c: CompletionRow): Completion => ({ id: c.id, userId: c.user_id, date: c.date, done: c.done_at !== null, hasVideo: c.by_video, canWatch: c.watchable, verifiedBy: c.verified_by, note: c.note });
  /** Completions along with whether their video can still be watched. The first parameter is the time now. */
  const COMPLETIONS = 'SELECT c.*, v.path IS NOT NULL AS watchable FROM completions c LEFT JOIN videos v ON v.path = c.video AND v.delete_after > $1';

  inGroup('GET /months/:month', async ({ db, group, params }) => {
    const month = monthParam(params.month);
    const row = await findChallenge(db, group.id, month);
    let challenge: Challenge | null = null;
    if (row) {
      const n = (await one<NominationRow>(db, 'SELECT * FROM nominations WHERE id = $1', row.nomination_id))!;
      const days = await db.query<{ date: ISODate; exercise_id: string; goal: string }>('SELECT * FROM challenge_days WHERE challenge_id = $1 ORDER BY date', [row.id]);
      challenge = { id: row.id, month, title: n.title, description: describePlan(JSON.parse(n.plan) as Plan), startsOn: row.starts_on, nominatedBy: n.user_id, days: days.map(toDay) };
    }
    const dates = datesInMonth(month);
    const completions = await db.query<CompletionRow>(`${COMPLETIONS} WHERE c.group_id = $2 AND c.date BETWEEN $3 AND $4`, [now(), group.id, dates[0], dates.at(-1)]);
    return { month, challenge, completions: completions.map(toCompletion) } satisfies MonthView;
  });

  /** Throws unless the date is an active challenge day that the member can still log. */
  const checkOpenDay = async ({ db, group, today }: GroupCtx, value: unknown, member: MembershipRow): Promise<ISODate> => {
    if (!isDate(value)) throw new HttpError(400, 'That date is not valid.');
    if (!(await exists(db, 'SELECT 1 FROM challenge_days d JOIN challenges c ON c.id = d.challenge_id WHERE c.group_id = $1 AND d.date = $2', group.id, value))) throw new HttpError(404, 'There is no challenge on that day.');
    if (value > today) throw new HttpError(409, 'That day has not started yet.');
    if (value < member.joined_on) throw new HttpError(409, 'That day was before they joined the group.');
    if (daysBetween(value, today) > group.late_days) throw new HttpError(409, group.late_days ? `Proof can be added up to ${group.late_days} ${group.late_days === 1 ? 'day' : 'days'} late, so that day is closed.` : 'Proof has to be added on the day itself.');
    return value;
  };

  const findCompletion = (db: Db, groupId: string, userId: string, date: ISODate) => one<CompletionRow>(db, 'SELECT * FROM completions WHERE group_id = $1 AND user_id = $2 AND date = $3', groupId, userId, date);

  /** Marks a file for deletion. The clean-up after this request removes it from storage. */
  const discard = async (db: Db, path: string | null) => {
    if (path) await db.query('UPDATE videos SET delete_after = 0 WHERE path = $1', [path]);
  };

  // A video takes two steps: ask for a private upload link, then report that the file has arrived.
  inGroup('POST /days/:date/upload', async (c) => {
    const { db, group, membership, user, params, body } = c;
    const date = await checkOpenDay(c, params.date, membership);
    const size = Number(body.size);
    if (!(size > 0)) throw new HttpError(400, 'That video is empty.');
    if (size > MAX_VIDEO_MB * MB) throw new HttpError(413, `That video is too large. The limit is ${MAX_VIDEO_MB} MB, so try a shorter clip.`);
    const { bytes } = (await one<{ bytes: number }>(db, 'SELECT COALESCE(SUM(bytes), 0) AS bytes FROM videos'))!;
    if (bytes + size > MAX_STORED_BYTES) throw new HttpError(507, 'The video storage is full until older videos are deleted. Ask someone in the group to verify this day instead.');
    const path = `${group.id}/${user.id}/${date}-${newId()}`;
    await db.query('INSERT INTO videos (path, bytes, delete_after) VALUES ($1, $2, $3)', [path, size, now() + DAY]);
    return { path, url: await files.uploadUrl(path) } satisfies UploadTicket;
  });

  inGroup('PUT /days/:date/video', async (c) => {
    const { db, group, membership, user, params, body } = c;
    const date = await checkOpenDay(c, params.date, membership);
    const path = String(body.path);
    // Only your own unfinished upload for this group and day will do.
    const mine = path.startsWith(`${group.id}/${user.id}/${date}-`) && (await exists(db, 'SELECT 1 FROM videos v WHERE v.path = $1 AND v.delete_after > $2 AND NOT EXISTS (SELECT 1 FROM completions c WHERE c.video = v.path)', path, now()));
    const file = mine ? await files.inspect(path) : null;
    if (!file) throw new HttpError(404, 'The video did not arrive. Please try again.');
    if (!isVideo(file.head)) throw new HttpError(415, 'Please choose a video in MP4, MOV or WebM format.');
    const before = await findCompletion(db, group.id, user.id, date);
    await db.query('UPDATE videos SET bytes = $1, delete_after = $2 WHERE path = $3', [file.size, now() + VIDEO_DAYS * DAY, path]);
    await db.query(
      `INSERT INTO completions (id, group_id, user_id, date, logged_at, done_at, by_video, video, celebrated) VALUES ($1, $2, $3, $4, $5, $5, TRUE, $6, TRUE)
       ON CONFLICT (group_id, user_id, date) DO UPDATE SET by_video = TRUE, video = excluded.video, done_at = COALESCE(completions.done_at, excluded.done_at), celebrated = TRUE`,
      [newId(), group.id, user.id, date, now(), path]);
    await discard(db, before?.video ?? null);
    c.notify(group.id, { kind: before?.done_at ? 'update' : 'done', userId: user.id, date });
    return ok;
  });

  inGroup('POST /days/:date/request', async (c) => {
    const { db, group, membership, user, params, body } = c;
    const date = await checkOpenDay(c, params.date, membership);
    const note = body.note ? text(body.note, 'The note', 200) : null;
    if (await findCompletion(db, group.id, user.id, date)) throw new HttpError(409, 'You have already logged that day.');
    await db.query('INSERT INTO completions (id, group_id, user_id, date, note, logged_at, requested) VALUES ($1, $2, $3, $4, $5, $6, TRUE)', [newId(), group.id, user.id, date, note, now()]);
    c.notify(group.id, { kind: 'request', userId: user.id, date });
    return ok;
  });

  inGroup('POST /days/:date/verify', async (c) => {
    const { db, group, today, user, params, body } = c;
    const member = await activeMember(db, group.id, body.userId);
    if (member.user_id === user.id) throw new HttpError(403, "You can't verify yourself. Ask someone else in the group.");
    const date = params.date!;
    const existing = isDate(date) ? await findCompletion(db, group.id, member.user_id, date) : undefined;
    if (existing?.done_at) throw new HttpError(409, 'That day is already done.');
    if (existing) {
      if (daysBetween(existing.date, today) > verifyLimit(group)) throw new HttpError(409, 'That request has expired.');
      await db.query('UPDATE completions SET verified_by = $1, done_at = $2 WHERE id = $3', [user.id, now(), existing.id]);
    } else {
      await checkOpenDay(c, date, member);
      await db.query('INSERT INTO completions (id, group_id, user_id, date, logged_at, done_at, verified_by) VALUES ($1, $2, $3, $4, $5, $5, $6)', [newId(), group.id, member.user_id, date, now(), user.id]);
    }
    c.notify(group.id, { kind: 'done', userId: member.user_id, date });
    return ok;
  });

  const completionIn = async (db: Db, groupId: string, id: unknown): Promise<CompletionRow> => {
    const c = await one<CompletionRow>(db, `${COMPLETIONS} WHERE c.id = $2 AND c.group_id = $3`, now(), String(id), groupId);
    if (!c) throw new HttpError(404, 'That proof has been removed.');
    return c;
  };

  inGroup('DELETE /completions/:id', async ({ db, group, membership, user, params, notify }) => {
    const c = await completionIn(db, group.id, params.id);
    if (c.user_id !== user.id && membership.role !== 'admin') throw new HttpError(403, 'You can only remove your own proof.');
    await db.query('DELETE FROM completions WHERE id = $1', [c.id]);
    await discard(db, c.video);
    notify(group.id, { kind: 'update' });
    return ok;
  });

  inGroup('DELETE /completions/:id/verification', async ({ db, group, user, params, notify }) => {
    const c = await completionIn(db, group.id, params.id);
    if (c.verified_by !== user.id) throw new HttpError(403, 'Only the person who verified this can undo it.');
    if (c.by_video) await db.query('UPDATE completions SET verified_by = NULL WHERE id = $1', [c.id]);
    else if (c.requested) await db.query('UPDATE completions SET verified_by = NULL, done_at = NULL, celebrated = FALSE WHERE id = $1', [c.id]);
    else await db.query('DELETE FROM completions WHERE id = $1', [c.id]);
    notify(group.id, { kind: 'update' });
    return ok;
  });

  inGroup('POST /celebrated', async ({ db, group, user }) => {
    await db.query('UPDATE completions SET celebrated = TRUE WHERE group_id = $1 AND user_id = $2 AND done_at IS NOT NULL', [group.id, user.id]);
    return ok;
  });

  inGroup('GET /completions/:id/video', async ({ db, group, params }) => {
    const c = await completionIn(db, group.id, params.id);
    if (!c.watchable) throw new HttpError(404, c.by_video ? `Videos are deleted after ${VIDEO_DAYS} days.` : 'There is no video for that day.');
    return { url: await files.watchUrl(c.video!) };
  });

  // ───────────────────────────── Reports ─────────────────────────────

  inGroup('GET /reports/:userId', async ({ db, group, today, params, query }) => {
    const member = await one<MembershipRow>(db, 'SELECT * FROM memberships WHERE group_id = $1 AND user_id = $2', group.id, params.userId);
    if (!member) throw new HttpError(404, 'That person is not in this group.');
    const range = query.get('range') === 'all' ? null : monthParam(query.get('range'));
    const [from, to] = range ? [`${range}-01`, `${range}-31`] : ['0000-00-00', '9999-99-99'];
    const [days, completions, verified] = await Promise.all([
      db.query<{ date: ISODate; exercise_id: string; goal: string }>(
        'SELECT d.date, d.exercise_id, d.goal FROM challenge_days d JOIN challenges c ON c.id = d.challenge_id WHERE c.group_id = $1 AND d.date BETWEEN $2 AND $3 ORDER BY d.date', [group.id, from, to]),
      db.query<CompletionRow>('SELECT * FROM completions WHERE group_id = $1 AND user_id = $2 AND date BETWEEN $3 AND $4', [group.id, member.user_id, from, to]),
      one<{ count: number }>(db, 'SELECT COUNT(*)::int AS count FROM completions WHERE group_id = $1 AND verified_by = $2 AND date BETWEEN $3 AND $4', group.id, member.user_id, from, to),
    ]);
    return buildReport({
      userId: member.user_id,
      days: days.map(toDay),
      completions: completions.map((c) => ({ date: c.date, done: c.done_at !== null, hasVideo: c.by_video, loggedAt: c.logged_at })),
      joinedOn: member.joined_on,
      leftOn: member.left_on,
      today,
      lateDays: group.late_days,
      timezone: group.timezone,
      verifiedOthers: verified!.count,
      exerciseName: (id) => exercises.get(id) ?? id,
    }) satisfies Report;
  });

  // ───────────────────────────── Running it ─────────────────────────────

  /** Deletes videos that are past their date, and uploads that were never finished. */
  const cleanUp = async (): Promise<number> => {
    const due = (await services.db.query<{ path: string }>('SELECT path FROM videos WHERE delete_after <= $1 LIMIT 500', [now()])).map((r) => r.path);
    if (!due.length) return 0;
    await files.remove(due);
    // Only forgotten once storage has confirmed, so a failure is simply tried again next time.
    await services.db.query('DELETE FROM videos WHERE path = ANY($1)', [due]);
    return due.length;
  };

  const signedIn = async (req: Request): Promise<UserRow> => {
    const token = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
    const identity = token ? await services.identify(token) : null;
    if (!identity) throw new HttpError(401, 'Please sign in.');
    const known = await one<UserRow>(services.db, 'SELECT * FROM users WHERE id = $1', identity.id);
    if (known?.email === identity.email) return known;
    return (await one<UserRow>(services.db,
      'INSERT INTO users (id, email, name, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO UPDATE SET email = excluded.email RETURNING *',
      identity.id, identity.email, identity.name.slice(0, 40), now()))!;
  };

  const readBody = async (req: Request): Promise<unknown> => {
    const raw = await req.text();
    if (raw.length > 400_000) throw new HttpError(413, 'That is too much to send at once.');
    try {
      const body: unknown = raw ? JSON.parse(raw) : {};
      return body && typeof body === 'object' ? body : {};
    } catch {
      throw new HttpError(400, 'That request could not be read.');
    }
  };

  const respond = async (req: Request): Promise<unknown> => {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api(?=\/|$)/, '').replace(/\/$/, '');
    // Run daily by the database's scheduler. Harmless for anyone else to call, as it only removes what is already due.
    if (req.method === 'POST' && path === '/cleanup') return { removed: await cleanUp() };

    const user = await signedIn(req);
    const route = routes.find((r) => r.method === req.method && r.pattern.test(path));
    if (!route) throw new HttpError(404, 'Not found.');
    const params = { ...route.pattern.exec(path)!.groups };
    try {
      for (const key in params) params[key] = decodeURIComponent(params[key]!);
    } catch {
      throw new HttpError(404, 'Not found.');
    }
    const changes = req.method !== 'GET';
    const events: [string, GroupEvent][] = [];
    const base = { user, params, query: url.searchParams, body: changes ? await readBody(req) : {}, notify: (id: string, event: GroupEvent) => void events.push([id, event]) };

    const run = async (db: Db, locked: boolean): Promise<unknown> => {
      if (!route.inGroup) return route.run({ ...base, db });
      const membership = await one<MembershipRow>(db, 'SELECT * FROM memberships WHERE group_id = $1 AND user_id = $2 AND left_on IS NULL', params.groupId, user.id);
      if (!membership) throw new HttpError(404, 'You are not in that group.');
      if (route.admin && membership.role !== 'admin') throw new HttpError(403, 'Only a group admin can do that.');
      const group = (await one<GroupRow>(db, 'SELECT * FROM groups WHERE id = $1', params.groupId))!;
      const today = todayIn(group.timezone);
      if (locked) await settle(db, group, today);
      else if ((await monthsToSettle(db, group, today)).length) {
        await db.transaction(async (tx) => { await lockGroup(tx, group.id); await settle(tx, group, today); });
      }
      return route.run({ ...base, db, membership, group, today });
    };
    const result = changes
      ? await services.db.transaction(async (tx) => {
          if (route.inGroup) await lockGroup(tx, params.groupId!);
          return run(tx, true);
        })
      : await run(services.db, false);

    // Everything is saved by now, so trouble with these must not look like a failure.
    const later = Promise.allSettled([...events.map(([id, event]) => services.notify(id, event)), ...(changes && route.inGroup ? [cleanUp()] : [])])
      .then((all) => { for (const r of all) if (r.status === 'rejected') console.error(r.reason); });
    if (services.background) services.background(later);
    else await later;
    return result;
  };

  const handle = async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const body = await respond(req);
      const forever = req.method === 'GET' && new URL(req.url).pathname.includes('/avatars/');
      return reply(200, body, forever ? { 'Cache-Control': 'private, max-age=31536000, immutable' } : {});
    } catch (e) {
      if (e instanceof HttpError) return reply(e.status, { error: e.message });
      if (e instanceof PlanError) return reply(400, { error: e.message });
      console.error(e);
      return reply(500, { error: 'Something went wrong on the server. Please try again.' });
    }
  };

  return { handle, cleanUp };
}
