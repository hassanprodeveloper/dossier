import "server-only";

import { sameJob, textOverlap } from "@/lib/dedupe";
import { prisma } from "@/lib/prisma";

import type { EmploymentType } from "../config";
import { cityKey, companyKey, contentHash, detectEmploymentType, levelKey, titleKey, titleSimilarity } from "./text";

/** A job as a source gave it, in one shape for portals and added sites alike. */
export type RawJob = {
  /** A portal's id, or "site:<IntelSite id>". */
  source: string;
  externalId: string;
  siteId?: string | null;
  /** Dossier's Posting this came from, for a portal's. */
  postingId?: string | null;
  url: string;
  via: string;
  title: string;
  company: string;
  place: string;
  remote: boolean | null;
  salary: string;
  employmentType?: EmploymentType;
  postedAt: Date | null;
  description: string;
};

/** What happened to a listing: it made a new job, joined one already there, or was one already known. */
export type Placement = "created" | "merged" | "seen";

/** Settles two postings the rules couldn't, from the language model; false when it can't say. */
export type Tiebreak = (a: PostingFacts, b: PostingFacts) => Promise<boolean>;
type PostingFacts = { title: string; company: string; place: string; description: string };

/** How alike two postings' titles and texts must be to be one job, by the fuzzy layer (layer 5). */
const FUZZY_THRESHOLD = 0.9;
/** The band under it that is "maybe": the language model decides, if it's on. */
const AMBIGUOUS_FROM = 0.75;
const LONG_ENOUGH = 200;

type Side = { url: string; company: string; title: string; place: string; remote: boolean | null; description: string };

/**
 * Whether two postings are one job by the fuzzy layer, beyond Dossier's four
 * (src/lib/dedupe.ts's sameJob): the same company, the same city (or both
 * remote with no city), the same level, and a title and a text that are
 * ≥ 0.9 alike. Never across companies, cities or levels: a wrong merge hides
 * a job, which is worse than a duplicate. Returns "yes", "maybe" (the
 * ambiguous band) or null.
 */
export function fuzzyMatch(a: Side, b: Side): "yes" | "maybe" | null {
  if (!companyKey(a.company) || companyKey(a.company) !== companyKey(b.company)) return null;
  const cityA = cityKey(a.place);
  const cityB = cityKey(b.place);
  // Two cities must be the same; with a city missing on a side, only two remote jobs are the same place.
  if (cityA && cityB) {
    if (cityA !== cityB) return null;
  } else if (!(a.remote === true && b.remote === true)) return null;
  if (levelKey(a.title) !== levelKey(b.title)) return null;
  const title = titleSimilarity(a.title, b.title);
  if (title < AMBIGUOUS_FROM) return null;
  const longA = a.description.length >= LONG_ENOUGH;
  const longB = b.description.length >= LONG_ENOUGH;
  if (longA && longB) {
    const text = textOverlap(a.description, b.description);
    if (title >= FUZZY_THRESHOLD && text >= FUZZY_THRESHOLD) return "yes";
    if (text >= 0.6) return "maybe";
    return title >= FUZZY_THRESHOLD ? "maybe" : null;
  }
  // Without two full texts, only a title that's the same after clean-up, in a named city, is enough.
  if (titleKey(a.title) === titleKey(b.title) && cityA && cityA === cityB) return "yes";
  return title >= FUZZY_THRESHOLD ? "maybe" : null;
}

const sideOf = (job: { url: string; company: string; title: string; place: string; remote: boolean | null; description: string }): Side => job;

/**
 * Puts one listing in the pool, exactly once: a listing already known is
 * refreshed (and a closed job it belongs to reopens); one that's the same
 * job as one already there joins it as another source; any other starts a
 * new job. Idempotent: running the same fetch again changes nothing but the
 * last-seen times.
 */
export async function placeJob(raw: RawJob, { now = new Date(), tiebreak, staleDays }: { now?: Date; tiebreak?: Tiebreak; staleDays?: number } = {}): Promise<{ placement: Placement; jobId: string; changed: boolean }> {
  const employmentType = raw.employmentType && raw.employmentType !== "unknown" ? raw.employmentType : detectEmploymentType(raw.title, raw.description);

  const known = await prisma.intelJobPosting.findUnique({ where: { source_externalId: { source: raw.source, externalId: raw.externalId } } });
  if (known) {
    await prisma.intelJobPosting.update({
      where: { id: known.id },
      data: {
        lastSeenAt: now,
        // A fuller text replaces a snippet, never the other way round.
        ...(raw.description.length > known.description.length ? { description: raw.description } : {}),
        ...(raw.postingId ? { postingId: raw.postingId } : {}),
        employmentType: employmentType !== "unknown" ? employmentType : known.employmentType,
      },
    });
    const changed = await refreshJob(known.jobId, now, staleDays);
    return { placement: "seen", jobId: known.jobId, changed };
  }

  const key = companyKey(raw.company);
  const candidates = key ? await prisma.intelJob.findMany({ where: { companyKey: key }, include: { postings: { select: { url: true, company: true, title: true, place: true, remote: true, description: true } } } }) : [];
  let target: string | null = null;
  let maybe: string | null = null;
  const incoming = sideOf(raw);
  for (const job of candidates) {
    const sides = job.postings.length > 0 ? job.postings.map(sideOf) : [sideOf({ url: "", company: job.company, title: job.title, place: job.place, remote: job.remote, description: job.description })];
    for (const side of sides) {
      if (sameJob(incoming, side) !== null || fuzzyMatch(incoming, side) === "yes") {
        target = job.id;
        break;
      }
      if (!maybe && fuzzyMatch(incoming, side) === "maybe") maybe = job.id;
    }
    if (target) break;
  }
  if (!target && maybe && tiebreak) {
    const job = candidates.find((candidate) => candidate.id === maybe)!;
    const same = await tiebreak(
      { title: raw.title, company: raw.company, place: raw.place, description: raw.description },
      { title: job.title, company: job.company, place: job.place, description: job.description },
    ).catch(() => false);
    if (same) target = maybe;
  }

  const posting = {
    source: raw.source,
    externalId: raw.externalId,
    siteId: raw.siteId ?? null,
    postingId: raw.postingId ?? null,
    url: raw.url,
    via: raw.via,
    title: raw.title,
    company: raw.company,
    place: raw.place,
    remote: raw.remote,
    salary: raw.salary,
    employmentType,
    postedAt: raw.postedAt,
    description: raw.description,
    firstSeenAt: now,
    lastSeenAt: now,
  };

  if (target) {
    await prisma.intelJobPosting.create({ data: { ...posting, jobId: target } });
    const changed = await refreshJob(target, now, staleDays);
    return { placement: "merged", jobId: target, changed };
  }
  const job = await prisma.intelJob.create({
    data: {
      title: raw.title,
      titleKey: titleKey(raw.title),
      company: raw.company,
      companyKey: key,
      place: raw.place,
      placeKey: cityKey(raw.place),
      remote: raw.remote,
      employmentType,
      description: raw.description,
      contentHash: contentHash({ ...raw, employmentType }),
      firstSeenAt: now,
      lastSeenAt: now,
      postings: { create: posting },
    },
    select: { id: true },
  });
  return { placement: "created", jobId: job.id, changed: true };
}

/**
 * Brings a job up to date with its listings: seen now, open again, and its
 * text, place, remote flag and employment type the fullest its listings
 * give. Its hash changes when what scoring reads does; says whether it did
 * (or the job was closed), which is what "updated" means.
 */
async function refreshJob(jobId: string, now = new Date(), staleDays?: number): Promise<boolean> {
  const job = await prisma.intelJob.findUnique({ where: { id: jobId }, include: { postings: true } });
  if (!job || job.postings.length === 0) return false;
  const fullest = job.postings.reduce((best, posting) => (posting.description.length > best.description.length ? posting : best));
  const place = job.postings.find((posting) => posting.place)?.place ?? job.place;
  const remote = job.postings.some((posting) => posting.remote === true) ? true : (job.postings.find((posting) => posting.remote !== null)?.remote ?? null);
  const employmentType = (job.postings.find((posting) => posting.employmentType !== "unknown")?.employmentType ?? "unknown") as EmploymentType;
  const next = { title: job.title, company: job.company, place, remote, employmentType, description: fullest.description };
  const hash = contentHash(next);
  // A listing the sources keep returning, though every listing of it was posted longer ago than `staleDays`, doesn't reopen
  // a job closed for being old: it would close again at once, on every run.
  const before = staleDays === undefined ? null : new Date(now.getTime() - staleDays * 86_400_000);
  const stale = before !== null && job.postings.every((posting) => posting.postedAt !== null && posting.postedAt < before);
  const reopen = job.status !== "open" && !stale;
  await prisma.intelJob.update({
    where: { id: jobId },
    data: { ...next, placeKey: cityKey(place), contentHash: hash, lastSeenAt: now, ...(stale || job.status === "open" ? {} : { status: "open", closedAt: null }) },
  });
  // Changed: what scoring reads is different, or the job was closed and is open again.
  return hash !== job.contentHash || reopen;
}

/**
 * Closes the jobs no source listed in the last `staleDays` days (listings
 * the sources stopped returning) and those whose every listing is that old.
 * Gives the ids it closed. Reopening is `placeJob`'s: a job listed again opens.
 */
export async function closeStale(staleDays: number, now = new Date()): Promise<string[]> {
  const before = new Date(now.getTime() - staleDays * 86_400_000);
  const where = [
    { lastSeenAt: { lt: before } },
    // A listing with no posted date isn't "old": `every` alone would pass a null as if it were.
    { postings: { some: {}, every: { AND: [{ postedAt: { not: null } }, { postedAt: { lt: before } }] } } },
  ];
  const stale = await prisma.intelJob.findMany({ where: { status: "open", OR: where }, select: { id: true } });
  if (stale.length === 0) return [];
  const ids = stale.map((job) => job.id);
  await prisma.intelJob.updateMany({ where: { id: { in: ids } }, data: { status: "closed", closedAt: now } });
  return ids;
}
