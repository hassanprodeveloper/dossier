import "server-only";

import { z } from "zod";

import { defineJob } from "@/lib/jobs/runner";

import { executePipeline } from "./pipeline/run";

/** The key a run's job is found by, so the screen follows the one under way. */
export const INTEL_RUN_KEY = "intel:run";

/**
 * One run of the pipeline as one of Dossier's background jobs, so its steps
 * show live, it survives a reload and it can be cancelled. It runs beside
 * the AI jobs: its fetching asks no AI provider, and its stages that do keep
 * to the run's own call limits.
 */
export const intelRunJob = defineJob({
  type: "intel-run",
  beside: true,
  input: z.object({ runId: z.string().min(1) }),
  result: z.object({ created: z.number().int(), updated: z.number().int(), closed: z.number().int() }),
  async run({ runId }, { step, signal }) {
    return executePipeline(runId, { signal, step });
  },
});
