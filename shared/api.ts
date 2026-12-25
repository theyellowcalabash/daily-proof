// Limits, and the shapes of the JSON the server returns, shared with the web app.
import type { ISODate, ISOMonth } from './dates.ts';
import type { ChallengeDay, GoalType, Plan } from './plan.ts';

export const MAX_VIDEO_MB = 50; // the most Supabase's free plan accepts for one file
/** How long a video can be watched. After that it is deleted, and the day stays done. */
export const VIDEO_DAYS = 14;

/** Permission to send one video straight to storage. */
export interface UploadTicket {
  path: string;
  /** Where to send it, relative to the storage server. */
  url: string;
}

export interface Me {
  id: string;
  name: string;
  email: string;
  avatar: string | null;
  welcomed: boolean;
  groups: { id: string; name: string }[];
}

export interface Member {
  id: string;
  name: string;
  avatar: string | null;
  role: 'admin' | 'member';
  joinedOn: ISODate;
  /** Set once someone has left. Their past days still count. */
  leftOn: ISODate | null;
  /** Only sent to group admins. */
  email?: string;
}

export interface PendingRequest {
  completionId: string;
  userId: string;
  date: ISODate;
}

export interface Group {
  id: string;
  name: string;
  timezone: string;
  lateDays: number;
  inviteCode: string;
  role: 'admin' | 'member';
  today: ISODate;
  members: Member[];
  /** Other people's requests that you can verify. */
  pending: PendingRequest[];
  /** Your own completed days you have not been congratulated for yet. */
  uncelebrated: ISODate[];
}

export interface Completion {
  id: string;
  userId: string;
  date: ISODate;
  done: boolean;
  /** Proved with a video. This stays true after the video itself has been deleted. */
  hasVideo: boolean;
  canWatch: boolean;
  verifiedBy: string | null;
  note: string | null;
}

export interface Challenge {
  id: string;
  month: ISOMonth;
  title: string;
  description: string;
  startsOn: ISODate;
  nominatedBy: string | null;
  days: ChallengeDay[];
}

export interface MonthView {
  month: ISOMonth;
  challenge: Challenge | null;
  completions: Completion[];
}

export interface Nomination {
  id: string;
  title: string;
  description: string;
  plan: Plan;
  userId: string;
  voters: string[];
}

export interface VoteView {
  month: ISOMonth;
  /** Voting runs until the month begins, or until an admin closes it. */
  status: 'open' | 'decided' | 'past';
  /** Null when only an admin can close voting because the month has already begun. */
  closesOn: ISODate | null;
  winnerId: string | null;
  canReopen: boolean;
  nominations: Nomination[];
}

export type DayStatus = 'done' | 'pending' | 'missed' | 'open' | 'future';

export interface Report {
  userId: string;
  days: { date: ISODate; status: DayStatus }[];
  /** Days finished. */
  done: number;
  /** Days that have come round so far. Today only counts once it is done. */
  elapsed: number;
  currentStreak: number;
  longestStreak: number;
  /** Persistence: after a missed day, how often the next one was done. */
  missesFollowedUp: number;
  misses: number;
  byVideo: number;
  byPeer: number;
  late: number;
  verifiedOthers: number;
  weekdays: { done: number; total: number }[];
  /** Median time of day proof was logged on the day itself, in minutes after midnight. */
  usualMinute: number | null;
  totals: { exerciseId: string; name: string; type: GoalType; days: number; amount: number }[];
}
