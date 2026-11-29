import "server-only";

import { logServerError, logServerWarning } from "@/lib/log";
import { profileIdOr } from "@/lib/profiles";

import { timed } from "../ingest/run";
import { matchJobs } from "../match/match";
import { generatePath } from "../path/generate";
import { researchCompanies } from "../research/company";
import { loadIntelConfig } from "../settings";
import { recomputeAggregates } from "../skills/aggregate";
import { emit, on, signalFor, type PipelineEvent } from "./events";

// The stages that react to the pipeline's events, registered once. Each takes
// only the ids an event names (the recompute is incremental) and announces
// what it changed in turn:
//
//   job.created | job.updated → match → match.changed → research → company.researched
//   companies.due ───────────────────────────────────→ research (companies whose profile is missing or 30 days old)
//   pool.settled → aggregate → aggregates.changed → path (only if the top five gaps changed) → path.generated
//
// `job.created`/`job.updated` also carry the jobs a run found still unmatched (see match/pending.ts).

/** Scores and researched companies spent per run, so an allowance holds across the batches of one run. */
const spent = new Map<string, { scores: number; research: number }>();
const spentBy = (runId: string) => spent.get(runId) ?? { scores: 0, research: 0 };

/** Matches the jobs an event names, within the run's allowance of scores. */
const match = async ({ runId, jobIds }: Extract<PipelineEvent, { type: "job.created" | "job.updated" }>) => {
  const config = await loadIntelConfig();
  const used = spentBy(runId);
  const remaining = Math.max(0, config.limits.maxScoresPerRun - used.scores);
  const signal = signalFor(runId);
  const summary = await timed(runId, "match", () => matchJobs(jobIds, { config: { ...config, limits: { ...config.limits, maxScoresPerRun: remaining } }, signal }));
  spent.set(runId, { ...used, scores: used.scores + summary.scored });
  if (summary.problem) logServerWarning("intel match", summary.problem);
  if (summary.changed.length > 0) await emit({ type: "match.changed", runId, jobIds: summary.changed });
};

/** Researches the companies of jobs that are listed matches and have no fresh profile. */
const research = async ({ runId, jobIds }: Extract<PipelineEvent, { type: "match.changed" | "companies.due" }>) => {
  const config = await loadIntelConfig();
  const used = spentBy(runId);
  const remaining = Math.max(0, config.limits.maxResearchPerRun - used.research);
  const signal = signalFor(runId);
  const summary = await timed(runId, "research", () => researchCompanies(jobIds, { config: { ...config, limits: { ...config.limits, maxResearchPerRun: remaining } }, runId, signal }));
  spent.set(runId, { ...used, research: used.research + summary.researched.length + summary.failed.length });
  if (summary.problem) logServerWarning("intel research", summary.problem);
  if (summary.researched.length > 0) await emit({ type: "company.researched", runId, companyKeys: summary.researched });
};

/** Brings the weekly figures and the gap ranking up to date once the run's changes to the pool are in. */
const aggregate = async ({ runId }: Extract<PipelineEvent, { type: "pool.settled" }>) => {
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
  on("companies.due", research);
  on("pool.settled", aggregate);
  on("aggregates.changed", path);
  on("run.finished", ({ runId }) => void spent.delete(runId));
}

/** For tests: lets the stages be registered again after the handlers were cleared. */
export function resetStages(): void {
  registered = false;
  spent.clear();
}
