import "server-only";

import { prisma } from "@/lib/prisma";

import { checkSiteAddress } from "./policy";
import { siteRecipeSchema, type SiteRecipe } from "./recipe";

/** How many sites can be added: each costs requests every fetch. */
export const MAX_SITES = 30;

export type AddResult = { ok: true; id: string } | { ok: false; reason: string };

/** Adds a site by its address, waiting to be learned. The same address twice is the same site. */
export async function addSite(input: string): Promise<AddResult> {
  const checked = checkSiteAddress(input);
  if (!checked.ok) return checked;
  const known = await prisma.intelSite.findUnique({ where: { url: checked.url } });
  if (known) return { ok: false, reason: "That site is already added." };
  if ((await prisma.intelSite.count()) >= MAX_SITES) return { ok: false, reason: `You can add up to ${MAX_SITES} sites.` };
  const site = await prisma.intelSite.create({ data: { url: checked.url, host: checked.host, name: checked.host }, select: { id: true } });
  return { ok: true, id: site.id };
}

/** What learning a site found, kept: its recipe, and the site is ready. */
export async function saveLearned(id: string, learned: { recipe: SiteRecipe; name: string; notes: string }): Promise<void> {
  await prisma.intelSite.update({
    where: { id },
    data: { status: "ready", recipe: learned.recipe, fetchWith: learned.recipe.fetchWith, name: learned.name || undefined, notes: learned.notes, failures: 0, lastError: null, learnedAt: new Date() },
  });
}

/** Learning failed: the site says why, and keeps nothing of a recipe that didn't work. */
export async function saveLearnFailed(id: string, error: string): Promise<void> {
  await prisma.intelSite.update({ where: { id }, data: { status: "broken", lastError: error, recipe: undefined } });
}

/** A site's recipe, or null when it has none or a stored one can't be read any more. */
export function recipeOf(site: { recipe: unknown }): SiteRecipe | null {
  const parsed = siteRecipeSchema.safeParse(site.recipe);
  return parsed.success ? parsed.data : null;
}

/** How a site's last fetch went: it found jobs and is fine, or it found none and counts a failure (two in a row break it). */
export async function recordFetch(id: string, outcome: { jobs: number; error: string | null }, now = new Date()): Promise<"ready" | "broken"> {
  const site = await prisma.intelSite.findUniqueOrThrow({ where: { id }, select: { failures: true } });
  if (outcome.jobs > 0) {
    await prisma.intelSite.update({ where: { id }, data: { failures: 0, lastError: null, lastRunAt: now, status: "ready" } });
    return "ready";
  }
  const failures = site.failures + 1;
  const status = failures >= 2 ? "broken" : "ready";
  await prisma.intelSite.update({ where: { id }, data: { failures, lastError: outcome.error ?? "No jobs were found.", lastRunAt: now, status } });
  return status;
}

export type SiteView = {
  id: string;
  url: string;
  host: string;
  name: string;
  status: string;
  strategy: string | null;
  fetchWith: string;
  notes: string;
  enabled: boolean;
  lastError: string | null;
  learnedAt: Date | null;
  lastRunAt: Date | null;
  jobs: number;
};

export async function listSites(): Promise<SiteView[]> {
  const sites = await prisma.intelSite.findMany({ orderBy: { createdAt: "asc" }, include: { _count: { select: { postings: true } } } });
  return sites.map((site) => ({
    id: site.id,
    url: site.url,
    host: site.host,
    name: site.name,
    status: site.status,
    strategy: recipeOf(site)?.strategy ?? null,
    fetchWith: site.fetchWith,
    notes: site.notes,
    enabled: site.enabled,
    lastError: site.lastError,
    learnedAt: site.learnedAt,
    lastRunAt: site.lastRunAt,
    jobs: site._count.postings,
  }));
}
