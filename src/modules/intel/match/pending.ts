import "server-only";

import { createHash } from "node:crypto";

import { prisma } from "@/lib/prisma";
import { profileIdOr } from "@/lib/profiles";
import { loadScoringProfile } from "@/lib/scoring";

import type { IntelConfig } from "../config";
import { inBackoff } from "./backoff";
import { passesFilters } from "./filters";

/** JSON with keys in order and without the profile's photo, so a re-ordered read or a new picture isn't an edit of the profile. */
function stable(value: unknown): string {
  return JSON.stringify(value, (key, entry: unknown) => {
    if (key === "photo") return undefined;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) return Object.fromEntries(Object.entries(entry).toSorted(([a], [b]) => a.localeCompare(b)));
    return entry;
  });
}

/** A short hash of everything scoring reads about the profile (its sections, levels and workplace), so an edit to any of it makes the old scores stale. */
async function profileFingerprint(profileId: string): Promise<string> {
  let reading: unknown;
  try {
    reading = await loadScoringProfile(profileId);
  } catch {
    // Levels not chosen yet: nothing can be scored, and the fingerprint says so.
    reading = "unscorable";
  }
  return createHash("sha256").update(stable(reading)).digest("hex").slice(0, 24);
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
  // One mark per profile, so switching between two doesn't make either's scores stale.
  const key = `intel.profileFingerprint:${profileId}`;
  const fingerprint = await profileFingerprint(profileId);
  const saved = await prisma.setting.findUnique({ where: { key } });
  if (saved?.value !== fingerprint) {
    // The first time a profile is seen there's nothing to invalidate: its matches are the ones just made.
    if (saved) await prisma.intelMatch.updateMany({ where: { profileId }, data: { scoredHash: "" } });
    await prisma.setting.upsert({ where: { key }, create: { key, value: fingerprint }, update: { value: fingerprint } });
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
    // Not a job that keeps failing to score on this text, until its wait is over.
    if (inBackoff(match, job.contentHash, now)) continue;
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
