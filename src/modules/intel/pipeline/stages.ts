import "server-only";

import { logServerError } from "@/lib/log";

import { timed } from "../ingest/run";
import { matchJobs } from "../match/match";
import { loadIntelConfig } from "../settings";
import { emit, on, type PipelineEvent } from "./events";

// The stages that react to the pipeline's events, registered once. Each takes
// only the ids an event names (the recompute is incremental) and announces
// what it changed in turn:
//
//   job.created | job.updated → match → match.changed → …

/** Scores spent per run, so the allowance holds across the created and updated batches of one run. */
const scoredInRun = new Map<string, number>();

/** Matches the jobs an event names, within the run's allowance of scores. */
const match = async ({ runId, jobIds }: Extract<PipelineEvent, { type: "job.created" | "job.updated" }>) => {
  const config = await loadIntelConfig();
  const used = scoredInRun.get(runId) ?? 0;
  const remaining = Math.max(0, config.limits.maxScoresPerRun - used);
  const summary = await timed(runId, "match", () => matchJobs(jobIds, { config: { ...config, limits: { ...config.limits, maxScoresPerRun: remaining } } }));
  scoredInRun.set(runId, used + summary.scored);
  if (summary.problem) logServerError("intel match", new Error(summary.problem));
  if (summary.changed.length > 0) await emit({ type: "match.changed", runId, jobIds: summary.changed });
};

let registered = false;

/** Subscribes the stages to the events; safe to call on every run. */
export function registerStages(): void {
  if (registered) return;
  registered = true;
  on("job.created", match);
  on("job.updated", match);
  on("run.finished", ({ runId }) => void scoredInRun.delete(runId));
}

/** For tests: lets the stages be registered again after the handlers were cleared. */
export function resetStages(): void {
  registered = false;
  scoredInRun.clear();
}
