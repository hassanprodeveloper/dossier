import "server-only";

import { createHash } from "node:crypto";

import { prisma } from "@/lib/prisma";
import { profileIdOr } from "@/lib/profiles";

import type { IntelConfig } from "../config";
import { passesFilters } from "./filters";

const FINGERPRINT_KEY = "intel.profileFingerprint";

/** A short hash of what the profile contributes to scoring, so an edit to it makes the old scores stale. */
async function profileFingerprint(profileId: string): Promise<string> {
  const [profile, skills] = await Promise.all([
    prisma.profile.findUnique({ where: { id: profileId }, select: { levelFrom: true, levelTo: true } }),
    prisma.skill.findMany({ where: { profileId }, select: { name: true } }),
  ]);
  const names = skills.map((skill) => skill.name.toLowerCase()).toSorted();
  return createHash("sha256").update(JSON.stringify([profileId, profile?.levelFrom ?? null, profile?.levelTo ?? null, names])).digest("hex").slice(0, 24);
}

/**
 * The open jobs that need matching, whatever event did or didn't name them:
 * never matched (a run's score allowance ran out, a one-off failure, levels
 * not chosen yet), scored on text that has since changed, scored for a profile
 * that has since changed, or whose filters now say something else. Matches
 * that only need listing or unlisting by a changed threshold are fixed here,
 * at no cost. Newest jobs first; the matcher takes as many as the run's
 * allowance of scores lets it, and the rest wait for the next run.
 */
export async function pendingMatchIds(config: IntelConfig, now = new Date()): Promise<string[]> {
  const profileId = await profileIdOr(config.profileId);

  // An edit to the profile's skills or levels makes every score stale; they stay listed until rescored.
  const fingerprint = await profileFingerprint(profileId);
  const saved = await prisma.setting.findUnique({ where: { key: FINGERPRINT_KEY } });
  if (saved?.value !== fingerprint) {
    await prisma.intelMatch.updateMany({ where: { profileId }, data: { scoredHash: "" } });
    await prisma.setting.upsert({ where: { key: FINGERPRINT_KEY }, create: { key: FINGERPRINT_KEY, value: fingerprint }, update: { value: fingerprint } });
  }

  const jobs = await prisma.intelJob.findMany({
    where: { status: "open" },
    orderBy: { firstSeenAt: "desc" },
    select: { id: true, remote: true, place: true, employmentType: true, contentHash: true, matches: { where: { profileId } } },
  });
  const pending: string[] = [];
  const stale: string[] = [];
  const list: string[] = [];
  const unlist: string[] = [];
  for (const job of jobs) {
    const match = job.matches[0];
    const filter = passesFilters(job, config.filters);
    if (!match) {
      pending.push(job.id);
      continue;
    }
    // The filters changed their mind about it: its row is replaced by the matcher.
    if ((match.filteredOut !== null) === filter.ok || match.scoredHash !== job.contentHash) {
      if ((match.filteredOut !== null) === filter.ok) stale.push(match.id);
      pending.push(job.id);
      continue;
    }
    const listed = match.filteredOut === null && match.score >= config.threshold;
    if (listed && match.listedAt === null) list.push(match.id);
    if (!listed && match.listedAt !== null) unlist.push(match.id);
  }
  if (stale.length > 0) await prisma.intelMatch.deleteMany({ where: { id: { in: stale } } });
  if (list.length > 0) await prisma.intelMatch.updateMany({ where: { id: { in: list } }, data: { listedAt: now } });
  if (unlist.length > 0) await prisma.intelMatch.updateMany({ where: { id: { in: unlist } }, data: { listedAt: null } });
  return pending;
}
