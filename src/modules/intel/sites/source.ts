import "server-only";

import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";

import { mayAsk, recordRequest } from "../ingest/budget";
import type { PortalOutcome } from "../ingest/portals";
import type { IntelConfig } from "../config";
import { llmFor } from "../llm";
import type { RawJob } from "../pool/group";
import { httpFetcher, openCliFetcher, type Fetcher } from "./fetchers";
import { textReader } from "./learn";
import { runRecipe } from "./run";
import { recipeOf, recordFetch } from "./store";

/** The fetcher a recipe says to use; null when it wants the browser and none is set up. */
export function fetcherFor(fetchWith: "http" | "opencli", config: Pick<IntelConfig, "browser">): Fetcher {
  return fetchWith === "opencli" ? openCliFetcher(config.browser.command) : httpFetcher;
}

/**
 * The sites the user added as a source of listings: each ready, enabled site
 * is read by its recipe (once a run, inside the module's request limit), and
 * one that fails doesn't fail the others. A site that finds no jobs twice
 * running is marked broken, to be learned again by hand.
 */
export async function loadSiteSources(config: IntelConfig, signal?: AbortSignal, runId?: string | null): Promise<{ jobs: RawJob[]; outcomes: PortalOutcome[] }> {
  const sites = await prisma.intelSite.findMany({ where: { enabled: true, status: "ready" }, orderBy: { createdAt: "asc" } });
  const jobs: RawJob[] = [];
  const outcomes: PortalOutcome[] = [];
  if (sites.length === 0) return { jobs, outcomes };
  const llm = await llmFor("site-extract", { runId, config });
  const read = textReader(llm);
  for (const site of sites) {
    signal?.throwIfAborted();
    const source = `site:${site.id}`;
    const label = site.name || site.host;
    const recipe = recipeOf(site);
    if (!recipe) {
      outcomes.push({ source, label, status: "failed", fetched: 0, error: "Its recipe can't be read. Learn the site again." });
      continue;
    }
    if (!(await mayAsk(source, config.limits.sourceRequestsPerDay))) {
      outcomes.push({ source, label, status: "skipped", fetched: 0, error: "The request limit for the last 24 hours is used up." });
      continue;
    }
    await recordRequest(source);
    try {
      const run = await runRecipe(recipe, { fetch: fetcherFor(recipe.fetchWith, config), read, signal });
      await recordFetch(site.id, { jobs: run.jobs.length, error: run.error });
      outcomes.push({ source, label, status: run.jobs.length > 0 ? "done" : "failed", fetched: run.jobs.length, error: run.error });
      for (const job of run.jobs) {
        jobs.push({
          source,
          externalId: job.externalId,
          siteId: site.id,
          url: job.url,
          via: label,
          title: job.title,
          company: job.company || site.name || site.host,
          place: job.place,
          remote: job.remote,
          salary: job.salary,
          employmentType: job.employmentType as RawJob["employmentType"],
          postedAt: job.postedAt,
          description: job.description,
        });
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      logServerError("intel site", error);
      await recordFetch(site.id, { jobs: 0, error: "Reading the site failed." }).catch(() => {});
      outcomes.push({ source, label, status: "failed", fetched: 0, error: "Reading the site failed." });
    }
  }
  return { jobs, outcomes };
}
