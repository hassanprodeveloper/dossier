import "server-only";

import { z } from "zod";

import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";

import { createRun, finishRun, ingest, pruneOrphans } from "../ingest/run";
import { LlmError, llmFor } from "../llm";
import type { Tiebreak } from "../pool/group";
import { loadIntelConfig } from "../settings";
import { loadSiteSources } from "../sites/source";
import { emit } from "./events";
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
 * logged and the rest still run; the run ends "failed" only when nothing could
 * be fetched at all.
 */
export async function executePipeline(
  runId: string,
  { signal, step }: { signal?: AbortSignal; step?: (name: string) => Promise<void> } = {},
): Promise<{ created: number; updated: number; closed: number }> {
  registerStages();
  await emit({ type: "run.started", runId });
  try {
    await pruneOrphans().catch((error: unknown) => logServerError("intel prune", error));
    await step?.("Fetching jobs");
    const config = await loadIntelConfig();
    const result = await ingest(runId, { config, signal, tiebreak: await tiebreakFor(runId), extraSources: loadSiteSources });
    await step?.("Updating the pool");
    if (result.created.length > 0) await emit({ type: "job.created", runId, jobIds: result.created });
    if (result.updated.length > 0) await emit({ type: "job.updated", runId, jobIds: result.updated });
    if (result.closed.length > 0) await emit({ type: "job.closed", runId, jobIds: result.closed });
    await finishRun(runId, { status: "done" });
    await emit({ type: "run.finished", runId, status: "done" });
    return { created: result.created.length, updated: result.updated.length, closed: result.closed.length };
  } catch (error) {
    const cancelled = signal?.aborted === true;
    await finishRun(runId, { status: cancelled ? "cancelled" : "failed", error: cancelled ? "Cancelled." : "The run stopped before it finished. See the server log." }).catch(() => {});
    await emit({ type: "run.finished", runId, status: cancelled ? "cancelled" : "failed" });
    if (!cancelled) logServerError("intel run", error);
    throw error;
  }
}

/** Starts a run's record, then runs it. For tests and the job; the screens start the job. */
export async function runNow(trigger: "scheduled" | "manual", options: { signal?: AbortSignal; step?: (name: string) => Promise<void> } = {}): Promise<string> {
  const runId = await createRun(trigger);
  await executePipeline(runId, options);
  return runId;
}

/** Whether a run is going on, from the records: the last run that's still "running". */
export async function runInProgress(): Promise<boolean> {
  return (await prisma.intelRun.count({ where: { status: "running" } })) > 0;
}
