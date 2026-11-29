import "server-only";

import { findUnfinishedJobs, startJob } from "@/lib/jobs/runner";

import { createRun } from "./ingest/run";
import { INTEL_RUN_KEY, intelRunJob } from "./jobs";
import { intelEnabled } from "./settings";

/**
 * Starts a run (scheduled or by hand) as a background job and gives its job
 * id; null while the module is off. A run already under way is followed, not
 * doubled.
 */
export function startRun(trigger: "scheduled" | "manual"): Promise<{ jobId: string; started: boolean } | null> {
  // One at a time: "Fetch now" clicked as the scheduler ticks must not start two.
  const turn = starting.then(() => start(trigger));
  starting = turn.catch(() => null);
  return turn;
}

let starting: Promise<unknown> = Promise.resolve();

async function start(trigger: "scheduled" | "manual"): Promise<{ jobId: string; started: boolean } | null> {
  if (!(await intelEnabled())) return null;
  const [unfinished] = await findUnfinishedJobs(INTEL_RUN_KEY);
  if (unfinished) return { jobId: unfinished.id, started: false };
  const runId = await createRun(trigger);
  return { jobId: await startJob(intelRunJob, { runId }, { key: INTEL_RUN_KEY }), started: true };
}
