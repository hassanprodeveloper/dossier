import "server-only";

import { skillKey } from "@/lib/demand-count";
import { prisma } from "@/lib/prisma";

import { gapsOf, stringsOf } from "../views";
import { buildVocabulary, skillsIn } from "./vocabulary";
import { gapSeries, HISTORY_WEEKS, losingDemand, marketTrends, rankGaps, snapshotRows, weekStart, weeksUntil, WEEK_MS, type GapRank, type PoolJob, type SnapshotRow } from "./rank";

/** The names of the skills of a profile, as the user wrote them. */
export async function profileSkillNames(profileId: string): Promise<string[]> {
  return (await prisma.skill.findMany({ where: { profileId }, select: { name: true } })).map((skill) => skill.name);
}

/**
 * The pool as the counting reads it: every open job and those closed within
 * the weeks the figures cover, each with what it asks for (skills found in its
 * text, plus those scoring named) and, for a listed match, which of them the
 * profile lacks.
 */
export async function loadPoolJobs(profileId: string, now: Date): Promise<PoolJob[]> {
  const since = new Date(now.getTime() - HISTORY_WEEKS * WEEK_MS);
  const rows = await prisma.intelJob.findMany({
    where: { OR: [{ status: "open" }, { closedAt: { gte: since } }] },
    include: { matches: { where: { profileId } } },
  });
  // The words the market uses: the profile's skills, and every skill scoring has named so far.
  const learned = new Set<string>(await profileSkillNames(profileId));
  for (const row of rows) for (const match of row.matches) for (const name of [...stringsOf(match.matched), ...gapsOf(match.gaps).map((gap) => gap.name)]) learned.add(name);
  const vocabulary = buildVocabulary([...learned]);
  return rows.map((row): PoolJob => {
    const match = row.matches[0];
    const asked = new Map<string, string>();
    for (const found of skillsIn(`${row.title}\n${row.description}`, vocabulary)) asked.set(found.key, found.name);
    const gaps = new Map<string, { name: string; severity: "must" | "nice" }>();
    if (match && !match.filteredOut) {
      for (const name of stringsOf(match.matched)) asked.set(skillKey(name), asked.get(skillKey(name)) ?? name);
      for (const gap of gapsOf(match.gaps)) {
        const key = skillKey(gap.name);
        gaps.set(key, gap);
        asked.set(key, asked.get(key) ?? gap.name);
      }
    }
    return {
      id: row.id,
      title: row.title,
      firstSeenAt: row.firstSeenAt,
      closedAt: row.closedAt,
      score: match && !match.filteredOut ? match.score : null,
      listed: Boolean(match?.listedAt) && row.status === "open",
      gaps,
      asked,
    };
  });
}

/**
 * Brings the weekly figures up to date: this week's are recomputed (and what
 * is no longer asked for removed); a past week is only filled in when it has
 * no figures yet, so what was recorded then stays as it was. Gives the
 * current ranking of the gaps.
 */
export async function recomputeAggregates(profileId: string, now = new Date()): Promise<{ gaps: GapRank[] }> {
  // The gap figures are the profile's: another profile's start again (the pool's own figures don't depend on one).
  const marker = await prisma.setting.findUnique({ where: { key: "intel.snapshotProfile" } });
  if (marker && marker.value !== profileId) await prisma.intelSkillSnapshot.deleteMany({ where: { scope: "matched" } });
  if (marker?.value !== profileId) await prisma.setting.upsert({ where: { key: "intel.snapshotProfile" }, create: { key: "intel.snapshotProfile", value: profileId }, update: { value: profileId } });
  const jobs = await loadPoolJobs(profileId, now);
  const weeks = weeksUntil(now);
  const current = weekStart(now);
  const rows = snapshotRows(jobs, weeks, now);
  const existing = await prisma.intelSkillSnapshot.groupBy({ by: ["week", "scope"], _count: { _all: true } });
  const have = new Set(existing.map((entry) => `${entry.week.getTime()}:${entry.scope}`));
  const write: SnapshotRow[] = rows.filter((row) => row.week.getTime() === current.getTime() || !have.has(`${row.week.getTime()}:${row.scope}`));
  await prisma.$transaction([
    prisma.intelSkillSnapshot.deleteMany({ where: { week: current } }),
    ...(write.length > 0 ? [prisma.intelSkillSnapshot.createMany({ data: write.map((row) => ({ skill: row.skill, label: row.label, week: row.week, scope: row.scope, jobCount: row.jobCount, weightedScore: row.weightedScore })) })] : []),
  ]);
  return { gaps: rankGaps(jobs, now) };
}

/** The ranked gaps with each one's weekly demand. */
export async function loadGapsView(profileId: string, now = new Date()) {
  const [jobs, snapshots] = await Promise.all([loadPoolJobs(profileId, now), prisma.intelSkillSnapshot.findMany({ where: { scope: "matched" } })]);
  const weeks = weeksUntil(now);
  const rows: SnapshotRow[] = snapshots.map((row) => ({ ...row, scope: "matched" as const }));
  const ranked = rankGaps(jobs, now);
  return { weeks, gaps: ranked.map((gap) => ({ ...gap, series: gapSeries(rows, gap.key, weeks) })), listedJobs: jobs.filter((job) => job.listed).length };
}

/** The market's rising and declining skills, and which of the profile's are losing demand. */
export async function loadMarketView(profileId: string, now = new Date()) {
  const [snapshots, mine] = await Promise.all([prisma.intelSkillSnapshot.findMany({ where: { scope: "pool" } }), profileSkillNames(profileId)]);
  const weeks = weeksUntil(now);
  const rows: SnapshotRow[] = snapshots.map((row) => ({ ...row, scope: "pool" as const }));
  const trends = marketTrends(rows, weeks);
  return { weeks, ...trends, losing: losingDemand(trends.declining, mine), profileSkills: mine, weeksWithData: new Set(rows.map((row) => row.week.getTime())).size };
}
