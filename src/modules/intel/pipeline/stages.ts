import "server-only";

import { logServerError } from "@/lib/log";
import { profileIdOr } from "@/lib/profiles";

import { timed } from "../ingest/run";
import { matchJobs } from "../match/match";
import { generatePath } from "../path/generate";
import { researchCompanies } from "../research/company";
import { recomputeAggregates } from "../skills/aggregate";
import { loadIntelConfig } from "../settings";
import { emit, on, type PipelineEvent } from "./events";

// The stages that react to the pipeline's events, registered once. Each takes
// only the ids an event names (the recompute is incremental) and announces
// what it changed in turn:
//
//   job.created | job.updated → match → match.changed ─┬→ research → company.researched
//   job.closed ─────────────────────────────────────────┴→ aggregate → aggregates.changed → path (only if the top five gaps changed)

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

/** Researches the companies of newly matched jobs that have no fresh profile. */
const research = async ({ runId, jobIds }: Extract<PipelineEvent, { type: "match.changed" }>) => {
  const config = await loadIntelConfig();
  const summary = await timed(runId, "research", () => researchCompanies(jobIds, { config, runId }));
  if (summary.problem) logServerError("intel research", new Error(summary.problem));
  if (summary.researched.length > 0) await emit({ type: "company.researched", runId, companyKeys: summary.researched });
};

/** Brings the weekly figures and the gap ranking up to date after the pool or its matches changed. */
const aggregate = async ({ runId }: Extract<PipelineEvent, { type: "match.changed" | "job.closed" }>) => {
  const config = await loadIntelConfig();
  await timed(runId, "aggregate", async () => recomputeAggregates(await profileIdOr(config.profileId)));
  await emit({ type: "aggregates.changed", runId });
};

/** Writes a new learning path if the top five gaps changed, and only then. */
const path = async ({ runId }: Extract<PipelineEvent, { type: "aggregates.changed" }>) => {
  const config = await loadIntelConfig();
  const result = await timed(runId, "path", async () => generatePath(await profileIdOr(config.profileId), { runId }));
  if (result.generated && result.id) await emit({ type: "path.generated", runId, pathId: result.id });
};

let registered = false;

/** Subscribes the stages to the events; safe to call on every run. */
export function registerStages(): void {
  if (registered) return;
  registered = true;
  on("job.created", match);
  on("job.updated", match);
  on("match.changed", research);
  on("match.changed", aggregate);
  on("job.closed", aggregate);
  on("aggregates.changed", path);
  on("run.finished", ({ runId }) => void scoredInRun.delete(runId));
}

/** For tests: lets the stages be registered again after the handlers were cleared. */
export function resetStages(): void {
  registered = false;
  scoredInRun.clear();
}
