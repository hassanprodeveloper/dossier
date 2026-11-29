import "server-only";

import { z } from "zod";

import { logServerError } from "@/lib/log";
import { profileIdOr } from "@/lib/profiles";
import { prisma } from "@/lib/prisma";

import { createRun, finishRun, ingest, pruneOld, pruneOrphans } from "../ingest/run";
import { LlmError, llmFor } from "../llm";
import { classifyUnknownEmployment } from "../pool/employment";
import type { Tiebreak } from "../pool/group";
import { loadIntelConfig } from "../settings";
import { loadSiteSources } from "../sites/source";
import { pendingMatchIds } from "../match/pending";
import { emit, trackRun, untrackRun } from "./events";
import { registerStages } from "./stages";

const sameSchema = z.object({ same: z.boolean(), reason: z.string() });

/** The language model as a tie-breaker for near-identical postings, when the settings allow it. */
async function tiebreakFor(runId: string): Promise<Tiebreak | undefined> {
  const config = await loadIntelConfig();
  if (!config.dedupe.llmTiebreak) return undefined;
  const llm = await llmFor("dedupe-tiebreak", { runId, config });
  return async (a, b) => {
    try {
      const answer = await llm.run({
        system: "You decide whether two job postings are the same job opening, posted on two sites. Different roles, levels, teams or places are different jobs. Answer with JSON.",
        prompt: `Posting A:\n${a.title} at ${a.company}, ${a.place}\n${a.description.slice(0, 1500)}\n\nPosting B:\n${b.title} at ${b.company}, ${b.place}\n${b.description.slice(0, 1500)}\n\nAre they the same job opening?`,
        schema: sameSchema,
      });
      return answer.same;
    } catch (error) {
      // A run out of budget, or a backend that's down, leaves them apart: a duplicate is better than a wrong merge.
      if (!(error instanceof LlmError)) logServerError("intel tiebreak", error);
      return false;
    }
  };
}

/**
 * One whole run: fetch every source, put the listings in the pool, then let
 * the stages react to what changed (matching, research, gaps, aggregates, the
 * learning path), each only for what it concerns. A stage that fails is
 * logged and the rest still run. The run ends "failed" when every source
 * failed or there was nothing to fetch, and "cancelled" when it was stopped
 * (a stage in the middle of its work stops with it).
 */
export async function executePipeline(
  runId: string,
  { signal, step }: { signal?: AbortSignal; step?: (name: string) => Promise<void> } = {},
): Promise<{ created: number; updated: number; closed: number }> {
  registerStages();
  trackRun(runId, signal);
  await emit({ type: "run.started", runId });
  try {
    await pruneOrphans().catch((error: unknown) => logServerError("intel prune", error));
    await pruneOld().catch((error: unknown) => logServerError("intel prune", error));
    await step?.("Fetching jobs");
    const config = await loadIntelConfig();
    const result = await ingest(runId, { config, signal, tiebreak: await tiebreakFor(runId), extraSources: loadSiteSources });
    signal?.throwIfAborted();
    await step?.("Updating the pool");
    // New jobs whose posting doesn't say full-time or part-time get one question to the model, within the run's limits.
    await classifyUnknownEmployment({ llm: await llmFor("employment-type", { runId, config }) }).catch((error: unknown) => {
      if (!(error instanceof LlmError)) logServerError("intel employment", error);
    });
    // What's still waiting to be matched from before joins what's new; a job in both is matched once.
    const fresh = new Set([...result.created, ...result.updated]);
    const waiting = (await pendingMatchIds(config)).filter((id) => !fresh.has(id));
    const updated = [...result.updated, ...waiting];
    if (result.created.length > 0) await emit({ type: "job.created", runId, jobIds: result.created });
    signal?.throwIfAborted();
    if (updated.length > 0) await emit({ type: "job.updated", runId, jobIds: updated });
    signal?.throwIfAborted();
    if (result.closed.length > 0) await emit({ type: "job.closed", runId, jobIds: result.closed });
    // Companies of matches that are listed but never got researched (the run's allowance ran out) or whose profile is 30 days old.
    await emit({ type: "companies.due", runId, jobIds: await listedJobIds(await profileIdOr(config.profileId)) });
    signal?.throwIfAborted();
    await emit({ type: "pool.settled", runId });
    signal?.throwIfAborted();
    const nothing = result.sources === 0 ? (config.searches.length === 0 && (await prisma.intelSite.count()) === 0 ? "Nothing to fetch: add a search in the settings, or a site." : "No source could be asked.") : null;
    const everyFailed = result.sources > 0 && result.failedSources === result.sources ? "Every source failed. See the run's sources for why." : null;
    const problem = nothing ?? everyFailed;
    await finishRun(runId, problem ? { status: "failed", error: problem } : { status: "done" });
    await emit({ type: "run.finished", runId, status: problem ? "failed" : "done" });
    return { created: result.created.length, updated: updated.length, closed: result.closed.length };
  } catch (error) {
    const cancelled = signal?.aborted === true;
    await finishRun(runId, { status: cancelled ? "cancelled" : "failed", error: cancelled ? "Cancelled." : "The run stopped before it finished. See the server log." }).catch(() => {});
    await emit({ type: "run.finished", runId, status: cancelled ? "cancelled" : "failed" });
    if (!cancelled) logServerError("intel run", error);
    throw error;
  } finally {
    untrackRun(runId);
  }
}

/** The ids of open jobs that are listed matches for the profile: the companies of these may need researching. */
async function listedJobIds(profileId: string): Promise<string[]> {
  return (await prisma.intelMatch.findMany({ where: { profileId, listedAt: { not: null }, job: { status: "open" } }, select: { jobId: true } })).map((match) => match.jobId);
}

/** Starts a run's record, then runs it. For tests and the job; the screens start the job. */
export async function runNow(trigger: "scheduled" | "manual", options: { signal?: AbortSignal; step?: (name: string) => Promise<void> } = {}): Promise<string> {
  const runId = await createRun(trigger);
  await executePipeline(runId, options);
  return runId;
}
