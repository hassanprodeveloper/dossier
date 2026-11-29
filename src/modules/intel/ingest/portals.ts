import "server-only";

import { enabledPortals, loadJobSearchConfig } from "@/lib/job-search/config";
import { countryName } from "@/lib/job-search/countries";
import { isJobSource, searchQuerySchema, type JobSource, type SearchPortal } from "@/lib/job-search/search";
import { sourceCovers, sourceInfo } from "@/lib/job-search/sources";
import { portalsOf } from "@/lib/library";
import { logServerError } from "@/lib/log";
import { runPortals } from "@/lib/posting-searches";
import { prisma } from "@/lib/prisma";

import type { IntelConfig } from "../config";
import type { RawJob } from "../pool/group";
import { mayAsk, recordRequest } from "./budget";

/** One portal's part of a fetch, as the run's log keeps it. */
export type PortalOutcome = { source: string; label: string; status: "done" | "failed" | "skipped"; fetched: number; error: string | null };

/**
 * Asks the portals switched on in Settings → Job search (less those the module
 * leaves out, and those over the module's own request limit) for each of its
 * searches, as Dossier's own search engine does: each search is kept as a
 * search (shown in Positions as found by "Job intelligence"), so what it finds
 * is in the library once, merged across portals by Dossier's dedupe. Gives
 * every listing, one per portal that has it, and how each portal fared.
 */
export async function fetchPortals(config: IntelConfig, { signal, now = new Date() }: { signal?: AbortSignal; now?: Date } = {}): Promise<{ jobs: RawJob[]; outcomes: PortalOutcome[] }> {
  const jobSearch = await loadJobSearchConfig();
  const on = enabledPortals(jobSearch).filter((id) => !config.skipPortals.includes(id));
  const outcomes = new Map<string, PortalOutcome>();
  const outcome = (id: string): PortalOutcome => {
    let entry = outcomes.get(id);
    if (!entry) outcomes.set(id, (entry = { source: id, label: isJobSource(id) ? sourceInfo(id).name : id, status: "skipped", fetched: 0, error: null }));
    return entry;
  };
  const postingIds = new Set<string>();

  for (const search of config.searches) {
    if (signal?.aborted) break;
    if (!search.keywords) continue;
    const query = searchQuerySchema.parse({ keywords: search.keywords, place: search.place, country: search.country, radiusKm: null, remoteOnly: search.remoteOnly, postedWithin: "any" });
    // Portals that cover the search's country, and have requests left.
    const asked: JobSource[] = [];
    const rows: SearchPortal[] = [];
    for (const id of on) {
      const note = (message: string) => rows.push({ id, status: "skipped", found: 0, next: null, message });
      if (!sourceCovers(id, search.country)) {
        note(`${sourceInfo(id).name} doesn't cover ${search.country ? countryName(search.country) : "this search"}.`);
        outcome(id);
      } else if (!(await mayAsk(id, config.limits.sourceRequestsPerDay, now))) {
        note("The module's request limit for this source is used up for now.");
        const entry = outcome(id);
        entry.error ??= "The request limit for the last 24 hours is used up.";
      } else {
        asked.push(id);
        rows.push({ id, status: "waiting", found: 0, next: null, message: null });
      }
    }
    if (asked.length === 0) continue;
    const kept = await prisma.postingSearch.create({ data: { query, portals: rows, found: 0, agentSearchName: "Job intelligence" }, select: { id: true } });
    for (const id of asked) await recordRequest(id, now);
    try {
      await runPortals(kept.id, asked, { signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      logServerError("intel portals", error);
    }
    const answered = portalsOf((await prisma.postingSearch.findUniqueOrThrow({ where: { id: kept.id }, select: { portals: true } })).portals);
    for (const portal of answered.filter((entry) => asked.includes(entry.id as JobSource))) {
      const entry = outcome(portal.id);
      entry.fetched += portal.found;
      if (portal.status === "done") entry.status = entry.status === "failed" ? "failed" : "done";
      else if (portal.status === "failed" || portal.status === "skipped") {
        entry.status = portal.status === "failed" ? "failed" : entry.status;
        entry.error = portal.message ?? "It didn't answer.";
      }
    }
    const finds = await prisma.postingFind.findMany({ where: { searchId: kept.id }, select: { postingId: true } });
    for (const find of finds) postingIds.add(find.postingId);
  }

  // Each canonical posting, and the postings Dossier merged into it, are listings of one job on different portals.
  const postings = postingIds.size
    ? await prisma.posting.findMany({ where: { OR: [{ id: { in: [...postingIds] } }, { mergedIntoId: { in: [...postingIds] } }] } })
    : [];
  const jobs = postings.map(
    (posting): RawJob => ({
      source: posting.source,
      externalId: posting.externalId,
      postingId: posting.id,
      url: posting.url,
      via: posting.via,
      title: posting.title,
      company: posting.company,
      place: posting.place,
      remote: posting.remote,
      salary: posting.salary,
      postedAt: posting.postedAt,
      description: posting.description,
    }),
  );
  return { jobs, outcomes: [...outcomes.values()] };
}
