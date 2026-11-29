import "server-only";

import { z } from "zod";

import { defineJob } from "@/lib/jobs/runner";

import { prisma } from "@/lib/prisma";

import { llmFor } from "./llm";
import { executePipeline } from "./pipeline/run";
import { httpFetcher, openCliFetcher } from "./sites/fetchers";
import { learnSite } from "./sites/learn";
import { saveLearned, saveLearnFailed } from "./sites/store";
import { loadIntelConfig } from "./settings";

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

/** The key a site's learning job is found by. */
export const siteJobKey = (siteId: string) => `intel:site:${siteId}`;

/**
 * Learns how to read a site's jobs (see sites/learn.ts) as a background job:
 * the page follows its named steps, and the site keeps the recipe only when
 * it found a job with it.
 */
export const learnSiteJob = defineJob({
  type: "intel-site-learn",
  input: z.object({ siteId: z.string().min(1) }),
  result: z.object({ ok: z.boolean(), error: z.string().nullable(), jobs: z.number().int() }),
  async run({ siteId }, { step, signal }) {
    const site = await prisma.intelSite.findUnique({ where: { id: siteId } });
    if (!site) return { ok: false, error: "That site was removed.", jobs: 0 };
    await prisma.intelSite.update({ where: { id: siteId }, data: { status: "learning", lastError: null } });
    const config = await loadIntelConfig();
    const result = await learnSite(site.url, {
      fetchers: { http: httpFetcher, opencli: config.browser.command ? openCliFetcher(config.browser.command) : null },
      llm: await llmFor("site-learn", { config }),
      signal,
      step,
    });
    if (!result.ok) {
      await saveLearnFailed(siteId, result.error);
      return { ok: false, error: result.error, jobs: 0 };
    }
    await saveLearned(siteId, result);
    return { ok: true, error: null, jobs: result.sample.length };
  },
});
