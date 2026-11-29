import "server-only";

import { enabledPortals, loadJobSearchConfig } from "@/lib/job-search/config";
import { countryName } from "@/lib/job-search/countries";
import { askSource, fullText } from "@/lib/job-search/find";
import { isJobSource, searchQuerySchema, type FoundPosting, type JobSource } from "@/lib/job-search/search";
import { sourceCovers, sourceInfo } from "@/lib/job-search/sources";
import { logServerError } from "@/lib/log";
import { loadInstalledPortals } from "@/lib/portals/installed";
import { prisma } from "@/lib/prisma";

import type { IntelConfig } from "../config";
import type { RawJob } from "../pool/group";
import { mayAsk, recordRequest } from "./budget";

/** One portal's part of a fetch, as the run's log keeps it. */
export type PortalOutcome = { source: string; label: string; status: "done" | "failed" | "skipped"; fetched: number; error: string | null };

/** Portals asked at once for one search. */
const AT_ONCE = 4;
/** Whole texts fetched, at most, in one run, for new postings whose portal sent only a snippet. */
const FULL_TEXTS_PER_RUN = 30;

const rawOf = (posting: FoundPosting): RawJob => ({
  source: posting.source,
  externalId: posting.externalId,
  url: posting.url,
  via: posting.via,
  title: posting.title,
  company: posting.company,
  place: posting.place,
  remote: posting.remote,
  salary: posting.salary,
  postedAt: posting.postedAt ? new Date(posting.postedAt) : null,
  description: posting.description,
});

/**
 * Asks the portals switched on in Settings → Job search (less those the module
 * leaves out, and those over the module's own request limit) for each of its
 * searches, through Dossier's source engine, and gives every listing, one per
 * portal that has it, and how each portal fared. It only reads: nothing goes
 * into Dossier's library, searches or Positions, so the job agent's and
 * Positions' screens are as they were. The same job on several portals is
 * grouped by the module's own pool.
 */
export async function fetchPortals(config: IntelConfig, { signal, now = new Date() }: { signal?: AbortSignal; now?: Date } = {}): Promise<{ jobs: RawJob[]; outcomes: PortalOutcome[] }> {
  // The portals the user added, known before their ids are checked.
  await loadInstalledPortals();
  const jobSearch = await loadJobSearchConfig();
  const on = enabledPortals(jobSearch).filter((id) => !config.skipPortals.includes(id));
  const outcomes = new Map<string, PortalOutcome>();
  const outcome = (id: string): PortalOutcome => {
    let entry = outcomes.get(id);
    if (!entry) outcomes.set(id, (entry = { source: id, label: isJobSource(id) ? sourceInfo(id).name : id, status: "skipped", fetched: 0, error: null }));
    return entry;
  };
  const found = new Map<string, FoundPosting>();

  for (const search of config.searches) {
    signal?.throwIfAborted();
    if (!search.keywords) continue;
    const query = searchQuerySchema.parse({ keywords: search.keywords, place: search.place, country: search.country, radiusKm: null, remoteOnly: search.remoteOnly, postedWithin: "any" });
    // Portals that cover the search's country and have requests left.
    const asked: JobSource[] = [];
    for (const id of on) {
      if (!sourceCovers(id, search.country)) {
        outcome(id).error ??= `${sourceInfo(id).name} doesn't cover ${search.country ? countryName(search.country) : "this search"}.`;
      } else if (!(await mayAsk(id, config.limits.sourceRequestsPerDay, now))) {
        outcome(id).error ??= "The request limit for the last 24 hours is used up.";
      } else asked.push(id);
    }
    for (let from = 0; from < asked.length; from += AT_ONCE) {
      await Promise.all(
        asked.slice(from, from + AT_ONCE).map(async (id) => {
          // Counted before it's sent, so a failed one counts too.
          await recordRequest(id, now);
          const entry = outcome(id);
          try {
            const answer = await askSource(query, { source: id });
            if (!answer.ok) {
              // Out of searches is a skip, saying when they come back; anything else a failure.
              if (answer.problem !== "quota") entry.status = "failed";
              entry.error = answer.message;
              return;
            }
            if (entry.status !== "failed") entry.status = "done";
            entry.fetched += answer.postings.length;
            for (const posting of answer.postings) found.set(`${posting.source}\u0000${posting.externalId}`, posting);
          } catch (error) {
            if (signal?.aborted) throw error;
            logServerError("intel portals", error);
            entry.status = "failed";
            entry.error = "The portal couldn't be reached.";
          }
        }),
      );
    }
  }

  // A posting new to the pool that came as a snippet gets its whole text, within a small allowance.
  const known = found.size
    ? new Set(
        (await prisma.intelJobPosting.findMany({ where: { externalId: { in: [...found.values()].map((posting) => posting.externalId) } }, select: { source: true, externalId: true } })).map(
          (posting) => `${posting.source}\u0000${posting.externalId}`,
        ),
      )
    : new Set<string>();
  let texts = 0;
  const jobs: RawJob[] = [];
  for (const [key, posting] of found) {
    let description = posting.description;
    // Each is a request to the portal, so it counts, and stops when the portal's limit is used up.
    if (!posting.complete && !known.has(key) && texts < FULL_TEXTS_PER_RUN && (await mayAsk(posting.source, config.limits.sourceRequestsPerDay, now))) {
      texts++;
      signal?.throwIfAborted();
      await recordRequest(posting.source, now);
      description = (await fullText(posting).catch(() => null)) ?? description;
    }
    jobs.push(rawOf({ ...posting, description }));
  }
  return { jobs, outcomes: [...outcomes.values()] };
}
