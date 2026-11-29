import "server-only";

import { AiError } from "@/lib/ai/errors";
import { breakdownOf } from "@/lib/fit";
import { skillKey } from "@/lib/demand-count";
import { logServerError } from "@/lib/log";
import { levelsProblem, profileIdOr } from "@/lib/profiles";
import { prisma } from "@/lib/prisma";
import { loadPostingScorer, loadScoringProfile, type PostingScorer } from "@/lib/scoring";
import type { Prisma } from "@/generated/prisma/client";

import type { IntelConfig } from "../config";
import { LlmError } from "../llm";
import { inBackoff } from "./backoff";
import { passesFilters } from "./filters";

export type Gap = { name: string; severity: "must" | "nice" };

/** What a breakdown says about skills: the requirements the profile covers, and the ones it doesn't. */
export function skillsFromBreakdown(stored: unknown): { matched: string[]; gaps: Gap[] } {
  const breakdown = breakdownOf(stored);
  if (!breakdown) return { matched: [], gaps: [] };
  const matched = new Map<string, string>();
  const gaps = new Map<string, Gap>();
  for (const requirement of breakdown.requirements) {
    // A requirement a model didn't name a skill for is shown by its own words, shortened.
    const label = (requirement.skill?.trim() || requirement.text.trim()).slice(0, 80);
    const key = skillKey(label);
    if (!key) continue;
    if (requirement.covered) matched.set(key, label);
    else {
      const severity = requirement.mustHave ? "must" : "nice";
      const known = gaps.get(key);
      // Asked for twice, once as a must-have: it's a must-have.
      if (!known || (known.severity === "nice" && severity === "must")) gaps.set(key, { name: label, severity });
    }
  }
  return { matched: [...matched.values()], gaps: [...gaps.values()] };
}

export type MatchSummary = {
  profileId: string;
  /** Jobs whose match is new or changed (what the stages after this one react to). */
  changed: string[];
  scored: number;
  /** Scoring attempts that failed; they count against the run's allowance like the ones that worked. */
  failed: number;
  filtered: number;
  unchanged: number;
  listed: number;
  /** Why matching couldn't happen (levels not chosen, no scoring model), or null. */
  problem: string | null;
};

/**
 * Matches jobs against the chosen profile's skills: filters first, then
 * Dossier's scoring engine, once per change of a job's content (a job that is
 * the same as when it was scored is skipped, spending nothing). A job scoring
 * at least the threshold is listed. One job that fails to score doesn't stop
 * the rest; a spent allowance of scores does.
 */
export async function matchJobs(
  jobIds: readonly string[],
  { config, signal, scorer, now = new Date() }: { config: IntelConfig; signal?: AbortSignal; scorer?: PostingScorer; now?: Date },
): Promise<MatchSummary> {
  const profileId = await profileIdOr(config.profileId);
  const summary: MatchSummary = { profileId, changed: [], scored: 0, failed: 0, filtered: 0, unchanged: 0, listed: 0, problem: null };
  if (jobIds.length === 0) return summary;
  const problem = await levelsProblem(profileId);
  if (problem) return { ...summary, problem: `${problem.message} Choose them in Profile → Jobs it's for.` };

  const jobs = await prisma.intelJob.findMany({ where: { id: { in: [...jobIds] }, status: "open" }, include: { matches: { where: { profileId } }, postings: { select: { salary: true } } } });
  let score: PostingScorer | null = scorer ?? null;
  let profile: Awaited<ReturnType<typeof loadScoringProfile>> | null = null;
  // A scoring model that fails three times running is down: asking the rest of the backlog would only wait out each timeout.
  let failedInARow = 0;

  for (const job of jobs) {
    signal?.throwIfAborted();
    const before = job.matches[0];
    if (before && before.scoredHash === job.contentHash) {
      // Same as when it was scored; a threshold that changed may still list or unlist it.
      const listed = before.filteredOut === null && before.score >= config.threshold;
      if (listed !== (before.listedAt !== null)) await prisma.intelMatch.update({ where: { id: before.id }, data: { listedAt: listed ? now : null } });
      summary.unchanged++;
      if (listed) summary.listed++;
      continue;
    }
    // A job that keeps failing to score is left alone, longer each time, until its text changes.
    if (inBackoff(before, job.contentHash, now)) continue;
    const filter = passesFilters(job, config.filters);
    let data: Omit<Prisma.IntelMatchUncheckedCreateInput, "jobId" | "profileId" | "id">;
    if (!filter.ok) {
      data = { score: 0, filteredOut: filter.reason, matched: [], gaps: [], breakdown: undefined, scoredWith: "", scoredHash: job.contentHash, scoredAt: now, listedAt: null };
      summary.filtered++;
    } else {
      // Attempts count against the allowance, the ones that failed too: a model that errors on every job must not be asked for all of them.
      if (summary.scored + summary.failed >= config.limits.maxScoresPerRun) break;
      try {
        score ??= await loadPostingScorer();
        profile ??= await loadScoringProfile(profileId);
        const { data: fit, scoredWith } = await score({ title: job.title, company: job.company, place: job.place, remote: job.remote, salary: job.postings.find((posting) => posting.salary)?.salary ?? "", description: job.description }, profile, signal ?? new AbortController().signal);
        const skills = skillsFromBreakdown(fit.breakdown);
        const listed = fit.score >= config.threshold;
        data = {
          score: fit.score,
          filteredOut: null,
          matched: skills.matched,
          gaps: skills.gaps,
          breakdown: (fit.breakdown ?? undefined) as Prisma.InputJsonValue | undefined,
          scoredWith,
          scoredHash: job.contentHash,
          scoredAt: now,
          listedAt: listed ? (before?.listedAt ?? now) : null,
        };
        summary.scored++;
        failedInARow = 0;
        if (listed) summary.listed++;
      } catch (error) {
        if (signal?.aborted) throw error;
        // A scoring model that isn't set up stops matching for everything; one job's trouble is only its own.
        if (error instanceof AiError && error.kind === "config") return { ...summary, problem: error.message };
        if (error instanceof LlmError && error.kind === "budget") break;
        logServerError("intel match", error);
        summary.failed++;
        failedInARow++;
        await recordFailure(job.id, profileId, job.contentHash, before, now);
        if (failedInARow >= 3) return { ...summary, problem: "Scoring failed three times in a row, so the rest wait for the next run." };
        continue;
      }
    }
    await prisma.intelMatch.upsert({
      where: { jobId_profileId: { jobId: job.id, profileId } },
      create: { jobId: job.id, profileId, ...data },
      update: { ...data, failures: 0, failedAt: null, failedHash: "" },
    });
    summary.changed.push(job.id);
  }
  return summary;
}

/**
 * Remembers that scoring a job failed, keeping whatever score it had (its old
 * listing stands until it can be scored again), so the next run waits before
 * trying it on the same text.
 */
async function recordFailure(jobId: string, profileId: string, hash: string, before: { failures: number } | undefined, now: Date): Promise<void> {
  const failures = (before?.failures ?? 0) + 1;
  await prisma.intelMatch.upsert({
    where: { jobId_profileId: { jobId, profileId } },
    create: { jobId, profileId, score: 0, matched: [], gaps: [], scoredHash: "", failures, failedAt: now, failedHash: hash },
    update: { failures, failedAt: now, failedHash: hash },
  });
}
