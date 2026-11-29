import "server-only";

import { isBoardLink } from "@/lib/dedupe";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";

import type { IntelConfig } from "../config";
import { LlmError, llmFor, type TaskLlm } from "../llm";
import { companyKey } from "../pool/text";
import { httpFetcher, type Fetcher } from "../sites/fetchers";
import { companyProfileSchema, REFRESH_DAYS, researchAnswerSchema, type CompanyProfile, type ResearchAnswer, type Source } from "./schema";

/** Pages checked per company: enough to catch an invented link, few enough to stay polite. */
const MAX_VERIFIED_URLS = 12;

const DAY_MS = 86_400_000;

/** Whether `url` is a plain web address a source can be. */
function webUrl(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

/** A text as it's compared: lower case, letters and digits only, words one space apart, with a space at each end. */
const plain = (text: string): string => ` ${text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * Checks every cited page. It must be a web address. It's read (politely,
 * under robots.txt) and must name the company, by its whole name, not a word
 * of it ("verified"). Dropped: a page that reads but doesn't name the company,
 * one that fails to load (a 404 is what an invented link looks like), and any
 * past the limit. Kept, flagged unchecked: only a page Dossier itself chose
 * not to open (a site that forbids automated reading). A robots.txt that says
 * no or can't be read is a failure to load. Gives each
 * address's verdict; null means the claim loses that source.
 */
export async function verifyUrls(urls: readonly string[], companyName: string, fetcher: Fetcher): Promise<Map<string, Source | null>> {
  const verdicts = new Map<string, Source | null>();
  const key = plain(companyKey(companyName));
  const full = plain(companyName);
  // A name of one word ("Systems", "Global") is on any page; it counts only on the company's own site, or with the whole name beside it.
  const distinctive = key.trim().split(" ").length > 1;
  let spent = 0;
  for (const raw of new Set(urls)) {
    const url = webUrl(raw);
    if (!url) {
      verdicts.set(raw, null);
      continue;
    }
    if (spent >= MAX_VERIFIED_URLS) {
      verdicts.set(raw, null);
      continue;
    }
    spent++;
    const page = await fetcher(url);
    if (!page.ok) verdicts.set(raw, page.refused ? { url, verified: false } : null);
    else {
      const text = plain(page.page.text);
      const onTheirSite = new URL(url).hostname.toLowerCase().includes(key.trim().replace(/ /g, ""));
      // The whole name, when it says more than the key does; the key alone only if it's several words, or it's their own site.
      const named = (full !== key && text.includes(full)) || (key.trim() !== "" && text.includes(key) && (distinctive || onTheirSite));
      verdicts.set(raw, named ? { url, verified: true } : null);
    }
  }
  return verdicts;
}

/**
 * The model's answer, as a profile that keeps only what has a source: each
 * claim's addresses are checked, a claim left without one becomes unknown
 * (null). Nothing the model said without a source survives.
 */
export function profileFromAnswer(answer: ResearchAnswer, verdicts: ReadonlyMap<string, Source | null>): CompanyProfile {
  const sourcesOf = (urls: readonly string[]): Source[] => urls.flatMap((url) => verdicts.get(url) ?? []);
  const fact = <T>(claim: { value: T; sourceUrls: string[] } | null) => {
    if (!claim) return null;
    const sources = sourcesOf(claim.sourceUrls);
    const empty = Array.isArray(claim.value) ? claim.value.length === 0 : typeof claim.value === "string" && claim.value.trim() === "";
    return sources.length > 0 && !empty ? { value: claim.value, sources } : null;
  };
  return companyProfileSchema.parse({
    // The company's own address stays only if it was opened and named the company (or couldn't be opened by policy).
    website: (webUrl(answer.website) && verdicts.get(answer.website) ? webUrl(answer.website) : "") ?? "",
    overview: fact(answer.overview),
    industry: fact(answer.industry),
    products: fact(answer.products),
    size: fact(answer.size),
    funding: fact(answer.funding),
    techStack: fact(answer.techStack),
    culture: fact(answer.culture),
    redFlags: fact(answer.redFlags),
    recentNews: answer.recentNews.flatMap((item) => {
      const sources = sourcesOf(item.sourceUrls);
      // A date that isn't one is no date.
      const date = /^\d{4}(-\d{2}(-\d{2})?)?$/.test(item.date.trim()) ? item.date.trim() : "";
      return sources.length > 0 && item.summary.trim() ? [{ summary: item.summary.trim(), date, sources }] : [];
    }),
  });
}

const SYSTEM = `You research one company for a job seeker, using web search. Report only what pages you actually found say. For every claim, give the addresses of the pages it comes from. If you can't find a source for something, answer null for it: never guess, and never fill a gap from memory. Prefer the company's own site, its official profiles and reputable news. Red flags are only things a source reports (layoffs, lawsuits, widespread complaints), with the source. Answer with JSON.`;

export type ResearchJob = { name: string; title: string; place: string; urls: string[] };

/** Researches one company with the web-capable backend, then checks the sources. */
export async function researchCompany(job: ResearchJob, { llm, fetcher = httpFetcher }: { llm: TaskLlm; fetcher?: Fetcher }): Promise<CompanyProfile> {
  const employerSite = job.urls.map((url) => webUrl(url)).find((url) => url && !isBoardLink(url));
  const answer = await llm.run({
    system: SYSTEM,
    prompt: `Company: ${job.name}\nIt is hiring for: ${job.title}${job.place ? ` in ${job.place}` : ""}.${employerSite ? `\nA page of theirs: ${new URL(employerSite).origin}` : ""}\n\nFind: an overview, its industry and niche, its products, its size, its funding or stage, its tech stack, culture signals, red flags, and recent news (up to 5 items, newest first).`,
    schema: researchAnswerSchema,
    web: true,
  });
  const cited = [
    answer.website,
    ...[answer.overview, answer.industry, answer.products, answer.size, answer.funding, answer.techStack, answer.culture, answer.redFlags].flatMap((claim) => claim?.sourceUrls ?? []),
    ...answer.recentNews.flatMap((item) => item.sourceUrls),
  ].filter(Boolean);
  return profileFromAnswer(answer, await verifyUrls(cited, job.name, fetcher));
}

export type ResearchSummary = { researched: string[]; failed: string[]; skipped: number; problem: string | null };

/** Whether a company's profile is missing, failed long enough ago to try again, or older than the refresh time. */
export function needsResearch(row: { status: string; researchedAt: Date | null; updatedAt: Date } | null, now = new Date()): boolean {
  if (!row) return true;
  if (row.status === "failed") return now.getTime() - row.updatedAt.getTime() > DAY_MS;
  if (row.status !== "done" || !row.researchedAt) return true;
  return now.getTime() - row.researchedAt.getTime() > REFRESH_DAYS * DAY_MS;
}

/**
 * Researches the companies of the listed matches among `jobIds` that have no
 * fresh profile: one profile per company, shared by all its jobs, at most
 * `maxResearchPerRun` a run. A company that can't be researched is marked
 * failed (and tried again after a day), never retried in a loop.
 */
export async function researchCompanies(
  jobIds: readonly string[],
  { config, runId, signal, now = new Date(), llm, fetcher }: { config: IntelConfig; runId?: string | null; signal?: AbortSignal; now?: Date; llm?: TaskLlm; fetcher?: Fetcher },
): Promise<ResearchSummary> {
  const summary: ResearchSummary = { researched: [], failed: [], skipped: 0, problem: null };
  if (jobIds.length === 0 || config.limits.maxResearchPerRun === 0) return summary;
  const jobs = await prisma.intelJob.findMany({
    where: { id: { in: [...jobIds] }, status: "open", matches: { some: { listedAt: { not: null } } } },
    include: { postings: { select: { url: true } } },
  });
  const byCompany = new Map<string, (typeof jobs)[number]>();
  for (const job of jobs) if (job.companyKey && !byCompany.has(job.companyKey)) byCompany.set(job.companyKey, job);
  const model = llm ?? (await llmFor("company-research", { runId, config }));
  // Nothing is attempted, and no company is marked failed, on a backend that can't search the web: it's a setting to change, not a failure of the company.
  if (!model.canSearchWeb) return { ...summary, problem: "Company research needs a backend that can search the web. Choose the Claude Code CLI for it in the module's settings." };
  let done = 0;
  for (const [key, job] of byCompany) {
    signal?.throwIfAborted();
    const row = await prisma.intelCompany.findUnique({ where: { key } });
    if (!needsResearch(row, now)) continue;
    if (done >= config.limits.maxResearchPerRun) {
      summary.skipped++;
      continue;
    }
    done++;
    const company = row ?? (await prisma.intelCompany.create({ data: { key, name: job.company } }));
    try {
      const profile = await researchCompany({ name: job.company, title: job.title, place: job.place, urls: job.postings.map((posting) => posting.url) }, { llm: model, fetcher });
      await prisma.intelCompany.update({ where: { id: company.id }, data: { status: "done", profile, domain: profile.website ? new URL(profile.website).hostname.replace(/^www\./, "") : "", error: null, researchedAt: now } });
      summary.researched.push(key);
    } catch (error) {
      if (signal?.aborted) throw error;
      const message = error instanceof LlmError ? error.message : "The research failed.";
      if (!(error instanceof LlmError)) logServerError("intel research", error);
      await prisma.intelCompany.update({ where: { id: company.id }, data: { status: "failed", error: message } });
      summary.failed.push(key);
      // No point asking the next company when this backend can't do it, or the run's allowance is gone.
      if (error instanceof LlmError && (error.kind === "unsupported" || error.kind === "budget")) {
        summary.problem = message;
        break;
      }
    }
  }
  return summary;
}
