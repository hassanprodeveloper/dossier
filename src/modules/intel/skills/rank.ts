import { skillKey } from "@/lib/demand-count";

// Counting what the pool asks for: the central skill gaps and the market's
// skills, from jobs and their skills. Pure: the database wrapper is aggregate.ts.

export type PoolJob = {
  id: string;
  title: string;
  firstSeenAt: Date;
  /** Null while it's open. */
  closedAt: Date | null;
  /** Its score for the profile, and whether it's a listed match. */
  score: number | null;
  listed: boolean;
  /** The skills it asks for that the profile lacks, by key. */
  gaps: Map<string, { name: string; severity: "must" | "nice" }>;
  /** Every skill it asks for, by key (matched, missing, and those found in its text). */
  asked: Map<string, string>;
};

export type SnapshotRow = { skill: string; label: string; week: Date; scope: "matched" | "pool"; jobCount: number; weightedScore: number };

export const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;
/** How many weeks the trends look back. */
export const HISTORY_WEEKS = 12;
/** A job's weight halves every this many days it has been listed. */
export const RECENCY_HALF_LIFE_DAYS = 30;

/** The Monday, 00:00 UTC, of the week `date` is in. */
export function weekStart(date: Date): Date {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day;
}

/** Whether a job was listed at some point in the week starting `start`. */
export const activeInWeek = (job: Pick<PoolJob, "firstSeenAt" | "closedAt">, start: Date): boolean =>
  job.firstSeenAt.getTime() < start.getTime() + WEEK_MS && (job.closedAt === null || job.closedAt.getTime() >= start.getTime());

/** 1 for a job just listed, ½ after the half-life, and so on; a job listed after `at` counts 1. */
export const recency = (firstSeenAt: Date, at: Date): number => 0.5 ** (Math.max(0, at.getTime() - firstSeenAt.getTime()) / DAY_MS / RECENCY_HALF_LIFE_DAYS);

/** The weeks to keep figures for: the current one and the HISTORY_WEEKS - 1 before it, oldest first. */
export function weeksUntil(now: Date, count = HISTORY_WEEKS): Date[] {
  const current = weekStart(now).getTime();
  return Array.from({ length: count }, (_, index) => new Date(current - (count - 1 - index) * WEEK_MS));
}

export type GapRank = {
  key: string;
  name: string;
  /** Open matched jobs that ask for it and the profile lacks. */
  jobCount: number;
  mustCount: number;
  /** Their scores (as shares of 1) times their recency, added up. */
  weighted: number;
  jobs: { id: string; title: string; score: number }[];
};

/**
 * The central skill gaps: across the open, listed matches, each skill the
 * profile lacks, ranked by demand: how many jobs ask for it, weighted by each
 * job's match score (a gap in a job you'd nearly get matters more) and how
 * recent it is. Ties go to the more must-haves, then the name.
 */
export function rankGaps(jobs: readonly PoolJob[], now: Date): GapRank[] {
  const ranks = new Map<string, GapRank>();
  for (const job of jobs) {
    if (job.closedAt !== null || !job.listed) continue;
    const weight = ((job.score ?? 0) / 100) * recency(job.firstSeenAt, now);
    for (const [key, gap] of job.gaps) {
      const rank = ranks.get(key) ?? { key, name: gap.name, jobCount: 0, mustCount: 0, weighted: 0, jobs: [] };
      rank.jobCount++;
      if (gap.severity === "must") rank.mustCount++;
      rank.weighted += weight;
      rank.jobs.push({ id: job.id, title: job.title, score: job.score ?? 0 });
      ranks.set(key, rank);
    }
  }
  for (const rank of ranks.values()) rank.jobs.sort((a, b) => b.score - a.score);
  return [...ranks.values()].sort((a, b) => b.weighted - a.weighted || b.mustCount - a.mustCount || a.name.localeCompare(b.name));
}

/** The figures of every week asked for, by scope: gaps of the listed matches ("matched"), and every skill the pool asks for ("pool"). */
export function snapshotRows(jobs: readonly PoolJob[], weeks: readonly Date[], now: Date): SnapshotRow[] {
  const rows: SnapshotRow[] = [];
  for (const week of weeks) {
    const end = new Date(Math.min(week.getTime() + WEEK_MS, now.getTime()));
    const matched = new Map<string, SnapshotRow>();
    const pool = new Map<string, SnapshotRow>();
    for (const job of jobs) {
      if (!activeInWeek(job, week)) continue;
      const weight = ((job.score ?? 0) / 100) * recency(job.firstSeenAt, end);
      if (job.listed) {
        for (const [key, gap] of job.gaps) {
          const row = matched.get(key) ?? { skill: key, label: gap.name, week, scope: "matched" as const, jobCount: 0, weightedScore: 0 };
          row.jobCount++;
          row.weightedScore += weight;
          matched.set(key, row);
        }
      }
      for (const [key, name] of job.asked) {
        const row = pool.get(key) ?? { skill: key, label: name, week, scope: "pool" as const, jobCount: 0, weightedScore: 0 };
        row.jobCount++;
        row.weightedScore += 1;
        pool.set(key, row);
      }
    }
    rows.push(...matched.values(), ...pool.values());
  }
  return rows;
}

export type SkillTrend = { key: string; label: string; recent: number; prior: number; change: number; series: number[] };

/** How many jobs a skill is asked for in average, per week, over `weeks`; the series per week, oldest first. */
function series(rows: readonly SnapshotRow[], skill: string, weeks: readonly Date[]): number[] {
  return weeks.map((week) => rows.find((row) => row.skill === skill && row.week.getTime() === week.getTime())?.jobCount ?? 0);
}

const mean = (values: readonly number[]) => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length);

/** Evidence needed before a skill counts as moving: this many jobs a week on average, in either window. */
export const MIN_WEEKLY_JOBS = 2;
export const WINDOW_WEEKS = 4;

/** The weeks of the recent window and the one before, as indexes into `weeks`. */
function windows(weeks: readonly Date[]) {
  return { recent: weeks.slice(-WINDOW_WEEKS), prior: weeks.slice(-2 * WINDOW_WEEKS, -WINDOW_WEEKS) };
}

/**
 * Rising and declining skills of the pool, from its weekly figures: the last
 * four weeks against the four before. Rising: asked for ≥ 25 % more, or new
 * with enough jobs; declining: ≥ 25 % fewer. A skill needs the evidence
 * (MIN_WEEKLY_JOBS in either window), so a quiet skill's noise isn't a trend.
 * `enoughHistory` says whether there are two windows of data at all.
 */
export function marketTrends(rows: readonly SnapshotRow[], weeks: readonly Date[]): { rising: SkillTrend[]; declining: SkillTrend[]; all: SkillTrend[]; enoughHistory: boolean } {
  const { recent, prior } = windows(weeks);
  const pool = rows.filter((row) => row.scope === "pool");
  const withData = new Set(pool.map((row) => row.week.getTime()));
  const enoughHistory = prior.some((week) => withData.has(week.getTime())) && recent.some((week) => withData.has(week.getTime()));
  const labels = new Map(pool.map((row) => [row.skill, row.label]));
  const all = [...labels].map(([key, label]): SkillTrend => {
    const weekly = series(pool, key, weeks);
    const recentMean = mean(weekly.slice(-WINDOW_WEEKS));
    const priorMean = mean(weekly.slice(-2 * WINDOW_WEEKS, -WINDOW_WEEKS));
    const change = priorMean === 0 ? (recentMean > 0 ? Infinity : 0) : (recentMean - priorMean) / priorMean;
    return { key, label, recent: recentMean, prior: priorMean, change, series: weekly };
  });
  const evidence = (trend: SkillTrend) => Math.max(trend.recent, trend.prior) >= MIN_WEEKLY_JOBS;
  const rising = enoughHistory ? all.filter((trend) => evidence(trend) && trend.change >= 0.25).sort((a, b) => b.recent - b.prior - (a.recent - a.prior)) : [];
  const declining = enoughHistory ? all.filter((trend) => evidence(trend) && trend.change <= -0.25).sort((a, b) => a.recent - a.prior - (b.recent - b.prior)) : [];
  return { rising, declining, all, enoughHistory };
}

/** The profile's own skills whose demand is falling. */
export function losingDemand(declining: readonly SkillTrend[], profileSkills: readonly string[]): SkillTrend[] {
  const mine = new Set(profileSkills.map(skillKey));
  return declining.filter((trend) => mine.has(trend.key));
}

/** The weekly figures of the gaps of listed matches, for a skill, oldest first. */
export const gapSeries = (rows: readonly SnapshotRow[], skill: string, weeks: readonly Date[]): number[] => series(rows.filter((row) => row.scope === "matched"), skill, weeks);
