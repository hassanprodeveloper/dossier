"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { backendSchema, intelConfigSchema } from "@/modules/intel/config";
import { llmFor, LlmError } from "@/modules/intel/llm";
import { loadIntelConfig, saveIntelConfig } from "@/modules/intel/settings";
import { startRun } from "@/modules/intel/start";
import { learnSiteJob, siteJobKey } from "@/modules/intel/jobs";
import { addSite } from "@/modules/intel/sites/store";
import { isJobSource } from "@/lib/job-search/search";
import { startJob } from "@/lib/jobs/runner";
import { prisma } from "@/lib/prisma";

/** Saves the module's settings. */
export const saveSettings = action(intelConfigSchema, async (config, { toast }) => {
  await saveIntelConfig(config);
  revalidatePath("/intel", "layout");
  toast("Saved.");
  return null;
});

const smokeSchema = z.object({ answer: z.string(), sum: z.number(), ok: z.boolean() });

/** The test prompt: a backend answers a tiny question in the module's JSON shape, validated, and the answer is shown. */
export const testBackend = action(z.object({ backend: backendSchema }), async ({ backend }) => {
  const saved = await loadIntelConfig();
  // The chosen backend for every task, so the test uses exactly it.
  const llm = await llmFor("smoke-test", { config: { ...saved, backend: { default: backend, perTask: {} } } });
  const started = performance.now();
  try {
    const data = await llm.run({
      system: "You answer with JSON only.",
      prompt: 'Reply with JSON: {"answer": the capital of France as a string, "sum": 2 + 3 as a number, "ok": true}.',
      schema: smokeSchema,
    });
    return { data, seconds: Math.round((performance.now() - started) / 100) / 10 };
  } catch (error) {
    if (error instanceof LlmError) throw new ActionError(error.message);
    throw error;
  }
});

/** "Fetch now": starts a run by hand and gives the job to follow; a run already under way is followed instead. */
export const fetchNow = action(z.object({}), async () => {
  const started = await startRun("manual");
  if (!started) throw new ActionError("Job intelligence is switched off.");
  revalidatePath("/intel/runs");
  return started;
});

/** Adds a site by its address and starts learning how to read its jobs; gives the job to follow. */
export const addSiteAction = action(z.object({ url: z.string().trim().min(1).max(500) }), async ({ url }, { toast }) => {
  const added = await addSite(url);
  if (!added.ok) throw new ActionError(added.reason);
  const jobId = await startJob(learnSiteJob, { siteId: added.id }, { key: siteJobKey(added.id) });
  revalidatePath("/intel/sites");
  toast("Added. Learning how to read its jobs…");
  return { siteId: added.id, jobId };
});

/** Learns a site again, after it broke or changed. */
export const relearnSite = action(z.object({ siteId: z.string().min(1) }), async ({ siteId }) => {
  const site = await prisma.intelSite.findUnique({ where: { id: siteId }, select: { id: true } });
  if (!site) throw new ActionError("That site was removed.");
  const jobId = await startJob(learnSiteJob, { siteId }, { key: siteJobKey(siteId) });
  revalidatePath("/intel/sites");
  return { siteId, jobId };
});

export const setSiteEnabled = action(z.object({ siteId: z.string().min(1), enabled: z.boolean() }), async ({ siteId, enabled }) => {
  await prisma.intelSite.updateMany({ where: { id: siteId }, data: { enabled } });
  revalidatePath("/intel/sites");
  return null;
});

export const removeSite = action(z.object({ siteId: z.string().min(1) }), async ({ siteId }, { toast }) => {
  await prisma.intelSite.deleteMany({ where: { id: siteId } });
  revalidatePath("/intel/sites");
  toast("Removed. Jobs already found stay in the pool.");
  return null;
});

/** Saves a matched job in Positions, through Dossier's own save: it appears there, saved, as if found and saved by hand. */
export const saveToPositions = action(z.object({ jobId: z.string().min(1) }), async ({ jobId }, { toast }) => {
  // Portals the user added are only known once they're loaded, which a restart undoes.
  const { loadInstalledPortals } = await import("@/lib/portals/installed");
  await loadInstalledPortals();
  const listings = await prisma.intelJobPosting.findMany({ where: { jobId }, orderBy: { firstSeenAt: "asc" } });
  const listing = listings.find((entry) => isJobSource(entry.source));
  if (!listing) throw new ActionError("This job didn't come from a job portal, so it can't be saved in Positions. Open its posting from the job page.");
  // Saved as a portal's own posting; its text is marked unfinished, so Dossier gets the whole of it when it's needed.
  const { savePosting } = await import("@/lib/postings");
  await savePosting({
    source: listing.source,
    externalId: listing.externalId,
    title: listing.title,
    company: listing.company,
    place: listing.place,
    remote: listing.remote,
    salary: listing.salary,
    postedAt: listing.postedAt?.toISOString() ?? null,
    url: listing.url,
    via: listing.via,
    description: listing.description,
    complete: false,
  });
  toast("Saved in Positions.");
  return null;
});

/** Writes a new learning path now, even if the top gaps haven't changed. */
export const regeneratePath = action(z.object({}), async (_input, { toast }) => {
  const { generatePath } = await import("@/modules/intel/path/generate");
  const { profileIdOr } = await import("@/lib/profiles");
  const config = await loadIntelConfig();
  try {
    const result = await generatePath(await profileIdOr(config.profileId), { force: true });
    if (!result.generated) throw new ActionError("There are no gaps to make a path from yet.");
  } catch (error) {
    if (error instanceof LlmError) throw new ActionError(error.message);
    throw error;
  }
  revalidatePath("/intel/path");
  toast("A new learning path is ready.");
  return null;
});
