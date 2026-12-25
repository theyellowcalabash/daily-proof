import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { addMonths, dateInZone, datesInMonth, daysBetween, isDate, isMonth, monthOf, type ISODate, type ISOMonth } from '../shared/dates.ts';
import { describePlan, expandPlan, parsePlan, PlanError, type ChallengeDay, type Goal, type Plan } from '../shared/plan.ts';
import type { Challenge, Completion, Config, Group, Me, Member, MonthView, Nomination, Report, VoteView } from '../shared/api.ts';
import { Sessions, type GoogleVerifier } from './auth.ts';
import { newId, newInviteCode, type DB } from './db.ts';
import { exerciseList, exercises, hasExercise } from './exercises.ts';
import { HttpError, Hub, text } from './http.ts';
import { Media, sniffJpeg, sniffVideo } from './media.ts';
import { buildReport, VERIFY_DAYS } from './report.ts';

export interface AppOptions {
  db: DB;
  dataDir: string;
  googleClientId: string | null;
  verifyGoogle: GoogleVerifier | null;
  /** Lets anyone sign in as any existing user. For local demos only. */
  devLogin?: boolean;
  secureCookies?: boolean;
  trustProxy?: number;
  maxUploadBytes?: number;
  compressVideos?: boolean;
  webDir?: string;
  now?: () => number;
}

interface UserRow { id: string; email: string; name: string; avatar: string | null; welcomed: number }
interface GroupRow { id: string; name: string; timezone: string; late_days: number; invite_code: string }
interface MembershipRow { group_id: string; user_id: string; role: 'admin' | 'member'; joined_on: ISODate; left_on: ISODate | null }
interface NominationRow { id: string; group_id: string; month: ISOMonth; user_id: string; title: string; plan: string; created_at: number }
interface ChallengeRow { id: string; month: ISOMonth; nomination_id: string; starts_on: ISODate }
interface CompletionRow {
  id: string; group_id: string; user_id: string; date: ISODate; note: string | null; logged_at: number; requested: number;
  done_at: number | null; video: string | null; video_type: string | null; verified_by: string | null;
}

const MAX_NOMINATIONS = 3;
const MAX_AVATAR_BYTES = 3 * 1048576;

declare global {
  namespace Express {
    interface Locals {
      user: UserRow;
      group: GroupRow;
      membership: MembershipRow;
      today: ISODate;
    }
  }
}

export function createApp(options: AppOptions) {
  const { db } = options;
  const now = options.now ?? Date.now;
  const maxUploadBytes = options.maxUploadBytes ?? 500 * 1048576;
  const hub = new Hub();
  const media = new Media(options.dataDir, db, options.compressVideos ?? true);
  const sessions = new Sessions(db, options.secureCookies ?? false, now);

  const app = express();
  app.disable('x-powered-by');
  if (options.trustProxy) app.set('trust proxy', options.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", 'https://accounts.google.com/gsi/client'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://accounts.google.com/gsi/style'],
          frameSrc: ['https://accounts.google.com/gsi/'],
          connectSrc: ["'self'", 'https://accounts.google.com/gsi/'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'blob:'],
          upgradeInsecureRequests: options.secureCookies ? [] : null,
        },
      },
      // Google's sign-in window reports back to the page that opened it.
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      strictTransportSecurity: options.secureCookies ? undefined : false,
    }),
  );

  const api = express.Router();
  app.use('/api', api);

  // Browsers only let another site send this header after a CORS preflight, which this server never approves.
  api.use((req, _res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('x-daily-proof') !== '1') throw new HttpError(403, 'This request did not come from the app.');
    next();
  });
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(express.json({ limit: '200kb' }));

  const limiter = (limit: number, keyGenerator?: (req: Request, res: Response) => string) =>
    rateLimit({ ...(keyGenerator && { keyGenerator }), windowMs: 15 * 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many attempts. Please wait a few minutes and try again.' } });

  // ───────────────────────────── Signing in ─────────────────────────────

  api.get('/config', (_req, res) => {
    const config: Config = { googleClientId: options.googleClientId, devLogin: !!options.devLogin, maxUploadMb: Math.floor(maxUploadBytes / 1048576) };
    res.json(config);
  });

  // Generous, because behind some hosts many people appear to share one address. Google does the real checking.
  const signInLimit = limiter(300);
  api.post('/auth/nonce', signInLimit, (_req, res) => {
    res.json({ nonce: sessions.issueNonce(res) });
  });

  api.post('/auth/google', signInLimit, async (req, res) => {
    if (!options.verifyGoogle) throw new HttpError(503, 'Google sign-in has not been set up on this server yet.');
    const nonce = sessions.takeNonce(req, res);
    const credential = typeof req.body?.credential === 'string' ? req.body.credential : '';
    const identity = await options.verifyGoogle(credential, nonce).catch((e: Error) => {
      console.warn(`Google sign-in rejected: ${e.message}`);
      throw new HttpError(401, 'Google could not confirm who you are. Please try again.');
    });
    const known = db.prepare('SELECT id FROM users WHERE google_sub = ?').get(identity.sub) as { id: string } | undefined;
    const id = known?.id ?? newId();
    if (known) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(identity.email, id);
    else db.prepare('INSERT INTO users (id, google_sub, email, name, created_at) VALUES (?, ?, ?, ?, ?)').run(id, identity.sub, identity.email, identity.name, now());
    sessions.start(res, id);
    res.json({ ok: true });
  });

  if (options.devLogin) {
    api.get('/auth/dev', (_req, res) => {
      res.json(db.prepare('SELECT id, name, avatar FROM users ORDER BY created_at, name').all());
    });
    api.post('/auth/dev', (req, res) => {
      const user = db.prepare('SELECT id FROM users WHERE id = ?').get(String(req.body?.userId)) as { id: string } | undefined;
      if (!user) throw new HttpError(404, 'That demo person does not exist.');
      sessions.start(res, user.id);
      res.json({ ok: true });
    });
  }

  api.post('/auth/logout', (req, res) => {
    sessions.end(req, res);
    res.json({ ok: true });
  });

  api.use((req, res, next) => {
    const id = sessions.userId(req, res);
    const user = id && (db.prepare('SELECT id, email, name, avatar, welcomed FROM users WHERE id = ?').get(id) as UserRow | undefined);
    if (!user) throw new HttpError(401, 'Please sign in.');
    res.locals.user = user;
    next();
  });

  // ───────────────────────────── Your profile ─────────────────────────────

  const readMe = (userId: string): Me => {
    const u = db.prepare('SELECT id, email, name, avatar, welcomed FROM users WHERE id = ?').get(userId) as UserRow;
    const groups = db
      .prepare('SELECT g.id, g.name FROM groups g JOIN memberships m ON m.group_id = g.id WHERE m.user_id = ? AND m.left_on IS NULL ORDER BY m.joined_on, g.created_at')
      .all(userId) as Me['groups'];
    return { id: u.id, name: u.name, email: u.email, avatar: u.avatar, welcomed: !!u.welcomed, groups };
  };

  const notifyGroupsOf = (userId: string) => {
    for (const g of readMe(userId).groups) hub.send(g.id, { kind: 'update' });
  };

  api.get('/me', (_req, res) => {
    res.json(readMe(res.locals.user.id));
  });

  api.patch('/me', (req, res) => {
    db.prepare('UPDATE users SET name = ?, welcomed = 1 WHERE id = ?').run(text(req.body?.name, 'Your name', 40), res.locals.user.id);
    notifyGroupsOf(res.locals.user.id);
    res.json(readMe(res.locals.user.id));
  });

  api.put('/me/avatar', async (req, res) => {
    const { id, avatar } = res.locals.user;
    const { file } = await media.receive(req, media.avatars, MAX_AVATAR_BYTES, sniffJpeg, 'That picture could not be read. Try a different one.');
    db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(file, id);
    await media.discard(media.avatars, avatar);
    notifyGroupsOf(id);
    res.json(readMe(id));
  });

  api.delete('/me/avatar', async (_req, res) => {
    const { id, avatar } = res.locals.user;
    db.prepare('UPDATE users SET avatar = NULL WHERE id = ?').run(id);
    await media.discard(media.avatars, avatar);
    notifyGroupsOf(id);
    res.json(readMe(id));
  });

  api.get('/avatars/:file', (req, res) => {
    const { file } = req.params;
    const shared = db
      .prepare(
        `SELECT 1 FROM users u WHERE u.avatar = @file AND (u.id = @me OR EXISTS (
           SELECT 1 FROM memberships a JOIN memberships b ON a.group_id = b.group_id WHERE a.user_id = u.id AND b.user_id = @me AND b.left_on IS NULL))`,
      )
      .get({ file, me: res.locals.user.id });
    if (!shared) throw new HttpError(404, 'Picture not found.');
    // The name changes with every upload, so the browser can keep it.
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('image/jpeg').sendFile(file, { root: media.avatars, cacheControl: false });
  });

  // ───────────────────────────── Exercises ─────────────────────────────

  api.get('/exercises', (_req, res) => {
    res.set('Cache-Control', 'private, max-age=86400');
    res.json(exerciseList);
  });

  api.get('/exercises/:id', (req, res) => {
    const exercise = exercises.get(req.params.id);
    if (!exercise) throw new HttpError(404, 'Exercise not found.');
    res.set('Cache-Control', 'private, max-age=86400');
    res.json(exercise);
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

  const addMember = (group: GroupRow, userId: string, role: 'admin' | 'member') =>
    db
      .prepare('INSERT INTO memberships (group_id, user_id, role, joined_on) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET left_on = NULL WHERE left_on IS NOT NULL')
      .run(group.id, userId, role, todayIn(group.timezone));

  const perPerson = (_req: Request, res: Response): string => res.locals.user.id;
  api.post('/groups', limiter(20, perPerson), (req, res) => {
    const group: GroupRow = { id: newId(), name: text(req.body?.name, 'The group name', 60), timezone: readTimezone(req.body?.timezone), late_days: 2, invite_code: newInviteCode() };
    db.transaction(() => {
      db.prepare('INSERT INTO groups (id, name, timezone, late_days, invite_code, created_at) VALUES (@id, @name, @timezone, @late_days, @invite_code, @now)').run({ ...group, now: now() });
      addMember(group, res.locals.user.id, 'admin');
    })();
    res.status(201).json({ id: group.id });
  });

  api.post('/groups/join', limiter(30, perPerson), (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
    const group = db.prepare('SELECT * FROM groups WHERE invite_code = ?').get(code) as GroupRow | undefined;
    if (!group) throw new HttpError(404, 'That invite code does not match a group. Check it with the person who sent it.');
    addMember(group, res.locals.user.id, 'member');
    hub.send(group.id, { kind: 'update' });
    res.json({ id: group.id });
  });

  const inGroup = express.Router({ mergeParams: true });
  api.use('/groups/:groupId', inGroup);

  inGroup.use((req: Request<{ groupId?: string }>, res, next) => {
    const membership = db.prepare('SELECT * FROM memberships WHERE group_id = ? AND user_id = ? AND left_on IS NULL').get(req.params.groupId, res.locals.user.id) as MembershipRow | undefined;
    if (!membership) throw new HttpError(404, 'You are not in that group.');
    res.locals.membership = membership;
    res.locals.group = db.prepare('SELECT * FROM groups WHERE id = ?').get(req.params.groupId) as GroupRow;
    res.locals.today = todayIn(res.locals.group.timezone);
    settle(res.locals.group, res.locals.today);
    next();
  });

  const adminOnly = (_req: Request<any>, res: Response, next: NextFunction) => {
    if (res.locals.membership.role !== 'admin') throw new HttpError(403, 'Only a group admin can do that.');
    next();
  };

  const verifyLimit = (group: GroupRow) => Math.max(VERIFY_DAYS, group.late_days);

  inGroup.get('/', (_req, res) => {
    const { group, membership, today, user } = res.locals;
    const isAdmin = membership.role === 'admin';
    const rows = db
      .prepare(
        `SELECT u.id, u.name, u.avatar, u.email, m.role, m.joined_on, m.left_on FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.group_id = ? ORDER BY u.name COLLATE NOCASE`,
      )
      .all(group.id) as (UserRow & MembershipRow)[];
    const pending = db
      .prepare(
        `SELECT c.id AS completionId, c.user_id AS userId, c.date FROM completions c JOIN memberships m ON m.group_id = c.group_id AND m.user_id = c.user_id
         WHERE c.group_id = ? AND c.user_id != ? AND c.requested = 1 AND c.done_at IS NULL AND m.left_on IS NULL AND c.date >= date(?, ?) ORDER BY c.date`,
      )
      .all(group.id, user.id, today, `-${verifyLimit(group)} days`) as Group['pending'];
    const uncelebrated = db.prepare('SELECT date FROM completions WHERE group_id = ? AND user_id = ? AND done_at IS NOT NULL AND celebrated = 0 ORDER BY date').all(group.id, user.id) as { date: ISODate }[];
    const body: Group = {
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
    };
    res.json(body);
  });

  inGroup.patch('/', adminOnly, (req, res) => {
    const { group } = res.locals;
    const b = req.body ?? {};
    const lateDays = Number(b.lateDays);
    if (!Number.isInteger(lateDays) || lateDays < 0 || lateDays > 7) throw new HttpError(400, 'Late proof can be allowed for 0 to 7 days.');
    db.prepare('UPDATE groups SET name = ?, timezone = ?, late_days = ? WHERE id = ?').run(text(b.name, 'The group name', 60), readTimezone(b.timezone), lateDays, group.id);
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  inGroup.post('/invite', adminOnly, (_req, res) => {
    db.prepare('UPDATE groups SET invite_code = ? WHERE id = ?').run(newInviteCode(), res.locals.group.id);
    hub.send(res.locals.group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  const activeMember = (groupId: string, userId: unknown): MembershipRow => {
    const m = db.prepare('SELECT * FROM memberships WHERE group_id = ? AND user_id = ? AND left_on IS NULL').get(groupId, String(userId)) as MembershipRow | undefined;
    if (!m) throw new HttpError(404, 'That person is not in this group.');
    return m;
  };

  const requireAnotherAdmin = (groupId: string, userId: string) => {
    if (!db.prepare("SELECT 1 FROM memberships WHERE group_id = ? AND user_id != ? AND role = 'admin' AND left_on IS NULL").get(groupId, userId)) {
      throw new HttpError(409, 'Make someone else an admin first, so the group still has one.');
    }
  };

  inGroup.patch('/members/:userId', adminOnly, (req, res) => {
    const { group } = res.locals;
    const member = activeMember(group.id, req.params.userId);
    const role = req.body?.role === 'admin' ? 'admin' : 'member';
    if (role === 'member' && member.role === 'admin') requireAnotherAdmin(group.id, member.user_id);
    db.prepare('UPDATE memberships SET role = ? WHERE group_id = ? AND user_id = ?').run(role, group.id, member.user_id);
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  inGroup.delete('/members/:userId', (req, res) => {
    const { group, membership, today, user } = res.locals;
    const member = activeMember(group.id, req.params.userId);
    if (member.user_id !== user.id && membership.role !== 'admin') throw new HttpError(403, 'Only a group admin can do that.');
    if (member.role === 'admin') requireAnotherAdmin(group.id, member.user_id);
    db.transaction(() => {
      db.prepare("UPDATE memberships SET left_on = ?, role = 'member' WHERE group_id = ? AND user_id = ?").run(today, group.id, member.user_id);
      db.prepare('DELETE FROM votes WHERE group_id = ? AND user_id = ? AND month NOT IN (SELECT month FROM challenges WHERE group_id = ?)').run(group.id, member.user_id, group.id);
    })();
    hub.drop(group.id, member.user_id);
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  inGroup.get('/events', (_req, res) => {
    hub.join(res.locals.group.id, res.locals.user.id, res);
  });

  // ───────────────────────────── Voting ─────────────────────────────

  const findChallenge = (groupId: string, month: ISOMonth) => db.prepare('SELECT id, month, nomination_id, starts_on FROM challenges WHERE group_id = ? AND month = ?').get(groupId, month) as ChallengeRow | undefined;

  const readNominations = (groupId: string, month: ISOMonth) =>
    // Most votes first, and the earlier nomination wins a tie.
    db
      .prepare(
        `SELECT n.*, (SELECT COUNT(*) FROM votes v WHERE v.nomination_id = n.id) AS votes FROM nominations n
         WHERE n.group_id = ? AND n.month = ? ORDER BY votes DESC, n.created_at, n.id`,
      )
      .all(groupId, month) as (NominationRow & { votes: number })[];

  const startChallenge = db.transaction((group: GroupRow, month: ISOMonth, startsOn: ISODate) => {
    const winner = readNominations(group.id, month)[0];
    if (!winner) throw new HttpError(409, 'Nobody has nominated a challenge yet.');
    const days = expandPlan(JSON.parse(winner.plan) as Plan, month, startsOn);
    if (!days.length) throw new HttpError(409, 'The leading challenge has no active days left this month.');
    const id = newId();
    db.prepare('INSERT INTO challenges (id, group_id, month, nomination_id, starts_on, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, group.id, month, winner.id, startsOn, now());
    const insert = db.prepare('INSERT INTO challenge_days VALUES (?, ?, ?, ?)');
    for (const d of days) insert.run(id, d.date, d.exerciseId, JSON.stringify(d.goal));
  });

  /**
   * Closes voting for months that have begun. This runs whenever the group is opened, so no background
   * job is needed. Votes can't change in between, because changing one would run this first.
   */
  function settle(group: GroupRow, today: ISODate): void {
    const due = db
      .prepare(
        `SELECT n.month, MIN(n.created_at) AS first FROM nominations n WHERE n.group_id = @g AND n.month <= @month
           AND n.month NOT IN (SELECT month FROM challenges WHERE group_id = @g)
           AND n.month NOT IN (SELECT month FROM manual_months WHERE group_id = @g)
         GROUP BY n.month`,
      )
      .all({ g: group.id, month: monthOf(today) }) as { month: ISOMonth; first: number }[];
    for (const { month, first } of due) {
      // If nominating only started after the month began, an admin chooses when to start.
      if (dateInZone(new Date(first), group.timezone) < `${month}-01`) startChallenge(group, month, `${month}-01`);
    }
  }

  const monthParam = (value: unknown): ISOMonth => {
    if (!isMonth(value)) throw new HttpError(400, 'That month is not valid.');
    return value;
  };

  const openVote = (res: Response, value: unknown): ISOMonth => {
    const month = monthParam(value);
    const current = monthOf(res.locals.today);
    if (month < current) throw new HttpError(409, 'That month is over.');
    if (month > addMonths(current, 1)) throw new HttpError(409, 'Voting for that month has not opened yet.');
    if (findChallenge(res.locals.group.id, month)) throw new HttpError(409, 'Voting for that month has closed.');
    return month;
  };

  const hasProof = (groupId: string, month: ISOMonth) => !!db.prepare('SELECT 1 FROM completions WHERE group_id = ? AND date BETWEEN ? AND ?').get(groupId, `${month}-01`, `${month}-31`);

  inGroup.get('/votes/:month', (req, res) => {
    const { group, today } = res.locals;
    const month = monthParam(req.params.month);
    const challenge = findChallenge(group.id, month);
    const voters = db.prepare('SELECT nomination_id, user_id FROM votes WHERE group_id = ? AND month = ?').all(group.id, month) as { nomination_id: string; user_id: string }[];
    const body: VoteView = {
      month,
      status: challenge ? 'decided' : month < monthOf(today) ? 'past' : 'open',
      closesOn: month > monthOf(today) ? `${month}-01` : null,
      winnerId: challenge?.nomination_id ?? null,
      canReopen: !!challenge && month >= monthOf(today) && !hasProof(group.id, month),
      nominations: readNominations(group.id, month).map((n): Nomination => {
        const plan = JSON.parse(n.plan) as Plan;
        return { id: n.id, title: n.title, description: describePlan(plan), plan, userId: n.user_id, voters: voters.filter((v) => v.nomination_id === n.id).map((v) => v.user_id) };
      }),
    };
    res.json(body);
  });

  inGroup.post('/votes/:month/nominations', (req, res) => {
    const { group, user } = res.locals;
    const month = openVote(res, req.params.month);
    const plan = parsePlan(req.body?.plan, month, hasExercise);
    const title = plan.format === 'daily' ? text(req.body?.title, 'The challenge name', 60) : exercises.get(plan.exerciseId)!.name;
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM nominations WHERE group_id = ? AND month = ? AND user_id = ?').get(group.id, month, user.id) as { count: number };
    if (count >= MAX_NOMINATIONS) throw new HttpError(409, `You can nominate up to ${MAX_NOMINATIONS} challenges a month. Remove one to add another.`);
    const id = newId();
    db.transaction(() => {
      db.prepare('INSERT INTO nominations (id, group_id, month, user_id, title, plan, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, group.id, month, user.id, title, JSON.stringify(plan), now());
      // Nominating counts as your vote if you have not voted yet.
      db.prepare('INSERT INTO votes VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(group.id, month, user.id, id);
    })();
    hub.send(group.id, { kind: 'update' });
    res.status(201).json({ id });
  });

  const nominationIn = (groupId: string, month: ISOMonth, id: unknown): NominationRow => {
    const n = db.prepare('SELECT * FROM nominations WHERE id = ? AND group_id = ? AND month = ?').get(String(id), groupId, month) as NominationRow | undefined;
    if (!n) throw new HttpError(404, 'That nomination has been removed.');
    return n;
  };

  inGroup.delete('/votes/:month/nominations/:id', (req, res) => {
    const { group, membership, user } = res.locals;
    const month = openVote(res, req.params.month);
    const nomination = nominationIn(group.id, month, req.params.id);
    if (nomination.user_id !== user.id && membership.role !== 'admin') throw new HttpError(403, 'You can only remove your own nominations.');
    db.prepare('DELETE FROM nominations WHERE id = ?').run(nomination.id);
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  inGroup.put('/votes/:month', (req, res) => {
    const { group, user } = res.locals;
    const month = openVote(res, req.params.month);
    const nomination = nominationIn(group.id, month, req.body?.nominationId);
    db.prepare('INSERT INTO votes VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET nomination_id = excluded.nomination_id').run(group.id, month, user.id, nomination.id);
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  inGroup.post('/votes/:month/close', adminOnly, (req, res) => {
    const { group, today } = res.locals;
    const month = openVote(res, req.params.month);
    startChallenge(group, month, month === monthOf(today) ? today : `${month}-01`);
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  inGroup.post('/votes/:month/reopen', adminOnly, (req, res) => {
    const { group, today } = res.locals;
    const month = monthParam(req.params.month);
    if (!findChallenge(group.id, month) || month < monthOf(today)) throw new HttpError(409, 'There is no challenge to reopen for that month.');
    if (hasProof(group.id, month)) throw new HttpError(409, 'Someone has already logged proof, so this challenge can no longer change.');
    db.transaction(() => {
      db.prepare('DELETE FROM challenges WHERE group_id = ? AND month = ?').run(group.id, month);
      if (month === monthOf(today)) db.prepare('INSERT OR IGNORE INTO manual_months VALUES (?, ?)').run(group.id, month);
    })();
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  // ───────────────────────────── The calendar ─────────────────────────────

  const readDays = (challengeId: string): ChallengeDay[] =>
    (db.prepare('SELECT date, exercise_id, goal FROM challenge_days WHERE challenge_id = ? ORDER BY date').all(challengeId) as { date: ISODate; exercise_id: string; goal: string }[]).map((r) => ({
      date: r.date,
      exerciseId: r.exercise_id,
      goal: JSON.parse(r.goal) as Goal,
    }));

  const toCompletion = (c: CompletionRow): Completion => ({ id: c.id, userId: c.user_id, date: c.date, done: c.done_at !== null, hasVideo: c.video !== null, verifiedBy: c.verified_by, note: c.note });

  inGroup.get('/months/:month', (req, res) => {
    const { group } = res.locals;
    const month = monthParam(req.params.month);
    const row = findChallenge(group.id, month);
    let challenge: Challenge | null = null;
    if (row) {
      const n = db.prepare('SELECT * FROM nominations WHERE id = ?').get(row.nomination_id) as NominationRow;
      challenge = { id: row.id, month, title: n.title, description: describePlan(JSON.parse(n.plan) as Plan), startsOn: row.starts_on, nominatedBy: n.user_id, days: readDays(row.id) };
    }
    const dates = datesInMonth(month);
    const completions = db.prepare('SELECT * FROM completions WHERE group_id = ? AND date BETWEEN ? AND ?').all(group.id, dates[0], dates.at(-1)) as CompletionRow[];
    const body: MonthView = { month, challenge, completions: completions.map(toCompletion) };
    res.json(body);
  });

  /** Throws unless the date is an active challenge day that the member can still log. */
  const checkOpenDay = (res: Response, value: unknown, member: MembershipRow): ISODate => {
    const { group, today } = res.locals;
    if (!isDate(value)) throw new HttpError(400, 'That date is not valid.');
    const challenge = findChallenge(group.id, monthOf(value));
    if (!challenge || !db.prepare('SELECT 1 FROM challenge_days WHERE challenge_id = ? AND date = ?').get(challenge.id, value)) throw new HttpError(404, 'There is no challenge on that day.');
    if (value > today) throw new HttpError(409, 'That day has not started yet.');
    if (value < member.joined_on) throw new HttpError(409, 'That day was before they joined the group.');
    if (daysBetween(value, today) > group.late_days) throw new HttpError(409, group.late_days ? `Proof can be added up to ${group.late_days} ${group.late_days === 1 ? 'day' : 'days'} late, so that day is closed.` : 'Proof has to be added on the day itself.');
    return value;
  };

  const findCompletion = (groupId: string, userId: string, date: ISODate) => db.prepare('SELECT * FROM completions WHERE group_id = ? AND user_id = ? AND date = ?').get(groupId, userId, date) as CompletionRow | undefined;

  inGroup.put('/days/:date/video', async (req, res) => {
    const { group, membership, user } = res.locals;
    const date = checkOpenDay(res, req.params.date, membership);
    const { file, type } = await media.receive(req, media.videos, maxUploadBytes, sniffVideo, 'Please choose a video in MP4, MOV or WebM format.');
    const before = findCompletion(group.id, user.id, date);
    db.prepare(
      `INSERT INTO completions (id, group_id, user_id, date, logged_at, done_at, video, video_type, video_ready, celebrated)
       VALUES (@id, @group, @user, @date, @now, @now, @file, @type, @ready, 1)
       ON CONFLICT DO UPDATE SET video = @file, video_type = @type, video_ready = @ready, done_at = COALESCE(done_at, @now), celebrated = 1`,
    ).run({ id: newId(), group: group.id, user: user.id, date, now: now(), file, type, ready: media.compresses ? 0 : 1 });
    await media.discard(media.videos, before?.video ?? null);
    media.compress(file);
    hub.send(group.id, { kind: before?.done_at ? 'update' : 'done', userId: user.id, date });
    res.status(201).json({ ok: true });
  });

  inGroup.post('/days/:date/request', (req, res) => {
    const { group, membership, user } = res.locals;
    const date = checkOpenDay(res, req.params.date, membership);
    const note = req.body?.note ? text(req.body.note, 'The note', 200) : null;
    if (findCompletion(group.id, user.id, date)) throw new HttpError(409, 'You have already logged that day.');
    db.prepare('INSERT INTO completions (id, group_id, user_id, date, note, logged_at, requested) VALUES (?, ?, ?, ?, ?, ?, 1)').run(newId(), group.id, user.id, date, note, now());
    hub.send(group.id, { kind: 'request', userId: user.id, date });
    res.status(201).json({ ok: true });
  });

  inGroup.post('/days/:date/verify', (req, res) => {
    const { group, today, user } = res.locals;
    const member = activeMember(group.id, req.body?.userId);
    if (member.user_id === user.id) throw new HttpError(403, "You can't verify yourself. Ask someone else in the group.");
    const date = req.params.date;
    const existing = isDate(date) ? findCompletion(group.id, member.user_id, date) : undefined;
    if (existing?.done_at) throw new HttpError(409, 'That day is already done.');
    if (existing) {
      if (daysBetween(existing.date, today) > verifyLimit(group)) throw new HttpError(409, 'That request has expired.');
      db.prepare('UPDATE completions SET verified_by = ?, done_at = ? WHERE id = ?').run(user.id, now(), existing.id);
    } else {
      checkOpenDay(res, date, member);
      db.prepare('INSERT INTO completions (id, group_id, user_id, date, logged_at, done_at, verified_by) VALUES (?, ?, ?, ?, ?, ?, ?)').run(newId(), group.id, member.user_id, date, now(), now(), user.id);
    }
    hub.send(group.id, { kind: 'done', userId: member.user_id, date });
    res.json({ ok: true });
  });

  const completionIn = (groupId: string, id: unknown): CompletionRow => {
    const c = db.prepare('SELECT * FROM completions WHERE id = ? AND group_id = ?').get(String(id), groupId) as CompletionRow | undefined;
    if (!c) throw new HttpError(404, 'That proof has been removed.');
    return c;
  };

  inGroup.delete('/completions/:id', async (req, res) => {
    const { group, membership, user } = res.locals;
    const c = completionIn(group.id, req.params.id);
    if (c.user_id !== user.id && membership.role !== 'admin') throw new HttpError(403, 'You can only remove your own proof.');
    db.prepare('DELETE FROM completions WHERE id = ?').run(c.id);
    await media.discard(media.videos, c.video);
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  inGroup.delete('/completions/:id/verification', (req, res) => {
    const { group, user } = res.locals;
    const c = completionIn(group.id, req.params.id);
    if (c.verified_by !== user.id) throw new HttpError(403, 'Only the person who verified this can undo it.');
    if (c.video) db.prepare('UPDATE completions SET verified_by = NULL WHERE id = ?').run(c.id);
    else if (c.requested) db.prepare('UPDATE completions SET verified_by = NULL, done_at = NULL, celebrated = 0 WHERE id = ?').run(c.id);
    else db.prepare('DELETE FROM completions WHERE id = ?').run(c.id);
    hub.send(group.id, { kind: 'update' });
    res.json({ ok: true });
  });

  inGroup.post('/celebrated', (_req, res) => {
    db.prepare('UPDATE completions SET celebrated = 1 WHERE group_id = ? AND user_id = ? AND done_at IS NOT NULL').run(res.locals.group.id, res.locals.user.id);
    res.json({ ok: true });
  });

  inGroup.get('/completions/:id/video', (req, res) => {
    const c = completionIn(res.locals.group.id, req.params.id);
    if (!c.video) throw new HttpError(404, 'There is no video for that day.');
    res.set('Cache-Control', 'private, no-cache');
    res.type(c.video_type ?? 'video/mp4').sendFile(c.video, { root: media.videos, cacheControl: false });
  });

  // ───────────────────────────── Reports ─────────────────────────────

  inGroup.get('/reports/:userId', (req, res) => {
    const { group, today } = res.locals;
    const member = db.prepare('SELECT * FROM memberships WHERE group_id = ? AND user_id = ?').get(group.id, req.params.userId) as MembershipRow | undefined;
    if (!member) throw new HttpError(404, 'That person is not in this group.');
    const range = req.query.range === 'all' ? null : monthParam(req.query.range);
    const [from, to] = range ? [`${range}-01`, `${range}-31`] : ['0000-00-00', '9999-99-99'];
    const days = (
      db
        .prepare('SELECT d.date, d.exercise_id, d.goal FROM challenge_days d JOIN challenges c ON c.id = d.challenge_id WHERE c.group_id = ? AND d.date BETWEEN ? AND ? ORDER BY d.date')
        .all(group.id, from, to) as { date: ISODate; exercise_id: string; goal: string }[]
    ).map((r): ChallengeDay => ({ date: r.date, exerciseId: r.exercise_id, goal: JSON.parse(r.goal) as Goal }));
    const completions = db.prepare('SELECT * FROM completions WHERE group_id = ? AND user_id = ? AND date BETWEEN ? AND ?').all(group.id, member.user_id, from, to) as CompletionRow[];
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM completions WHERE group_id = ? AND verified_by = ? AND date BETWEEN ? AND ?').get(group.id, member.user_id, from, to) as { count: number };
    const report: Report = buildReport({
      userId: member.user_id,
      days,
      completions: completions.map((c) => ({ date: c.date, done: c.done_at !== null, hasVideo: c.video !== null, loggedAt: c.logged_at })),
      joinedOn: member.joined_on,
      leftOn: member.left_on,
      today,
      lateDays: group.late_days,
      timezone: group.timezone,
      verifiedOthers: count,
      exerciseName: (id) => exercises.get(id)?.name ?? id,
    });
    res.json(report);
  });

  api.use((_req, _res) => {
    throw new HttpError(404, 'Not found.');
  });

  // ───────────────────────────── The web app ─────────────────────────────

  if (options.webDir && existsSync(options.webDir)) {
    const root = path.resolve(options.webDir);
    app.use('/assets', express.static(path.join(root, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(root, { index: false }));
    app.get('/{*page}', (_req, res) => {
      res.set('Cache-Control', 'no-cache').sendFile('index.html', { root, cacheControl: false });
    });
  }

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err instanceof HttpError ? err.status : err instanceof PlanError ? 400 : ((err as { status?: number }).status ?? 500);
    // The upload may still be arriving. Close the connection rather than reading the rest of it.
    if (!req.complete) res.set('Connection', 'close');
    if (status >= 500) console.error(err);
    const message = err instanceof HttpError || err instanceof PlanError ? err.message : status < 500 ? 'That request could not be read.' : 'Something went wrong on the server. Please try again.';
    res.status(status).json({ error: message });
  });

  return { app, hub, media };
}
