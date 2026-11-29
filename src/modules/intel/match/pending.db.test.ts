import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
// What scoring reads of a profile includes its skills, and a photo.
const reading = vi.hoisted(() => ({ photo: "a.png" }));
vi.mock("@/lib/scoring", () => ({
  loadScoringProfile: async (profileId: string) => ({ data: { skills: (await db.client!.skill.findMany({ where: { profileId } })).map((skill) => skill.name), photo: reading.photo }, levels: {}, workplace: {} }),
}));

const { pendingMatchIds } = await import("./pending");
const { intelConfigSchema } = await import("../config");
const { placeJob } = await import("../pool/group");

const prisma = () => db.client!;
const NOW = new Date("2026-12-01T09:00:00Z");
const text = Array.from({ length: 60 }, (_, i) => `w${i}`).join(" ");
const config = (over: object = {}) => intelConfigSchema.parse({ enabled: true, threshold: 70, ...over });

/** A job scored for `profileId` on its current text. */
async function scoredJob(profileId: string, id = "1") {
  const { jobId } = await placeJob({ source: "JSEARCH", externalId: id, url: `https://e.example/${id}`, via: "x", title: "Designer", company: "Acme", place: "Lahore", remote: false, salary: "", postedAt: null, description: text }, { now: NOW });
  const job = await prisma().intelJob.findUniqueOrThrow({ where: { id: jobId } });
  await prisma().intelMatch.create({ data: { jobId, profileId, score: 80, matched: [], gaps: [], scoredHash: job.contentHash, listedAt: NOW } });
  return jobId;
}

beforeEach(async () => {
  await resetDatabase(prisma());
  await prisma().profile.create({ data: { id: "second", name: "Second", levelFrom: "mid", levelTo: "senior" } });
});
afterAll(() => prisma().$disconnect());

describe("what needs matching", () => {
  it("is a job with no match, and nothing once it's matched", async () => {
    const { jobId } = await placeJob({ source: "JSEARCH", externalId: "1", url: "https://e.example/1", via: "x", title: "Designer", company: "Acme", place: "Lahore", remote: false, salary: "", postedAt: null, description: text }, { now: NOW });
    expect(await pendingMatchIds(config(), NOW)).toEqual([jobId]);
    const job = await prisma().intelJob.findUniqueOrThrow({ where: { id: jobId } });
    await prisma().intelMatch.create({ data: { jobId, profileId: TEST_PROFILE_ID, score: 80, matched: [], gaps: [], scoredHash: job.contentHash, listedAt: NOW } });
    expect(await pendingMatchIds(config(), NOW)).toEqual([]);
  });

  it("makes a profile's scores stale only when what scoring reads of that profile changes, not when the active profile does", async () => {
    await scoredJob(TEST_PROFILE_ID);
    expect(await pendingMatchIds(config(), NOW)).toEqual([]);
    // Another profile becomes the active one, then the first again: nothing about the first changed.
    await pendingMatchIds(config({ profileId: "second" }), NOW);
    expect(await pendingMatchIds(config(), NOW)).toEqual([]);
    // Its skills change: its scores are stale, and stay listed until redone.
    await prisma().skill.create({ data: { profileId: TEST_PROFILE_ID, name: "Rust" } });
    expect(await pendingMatchIds(config(), NOW)).toHaveLength(1);
    expect((await prisma().intelMatch.findFirstOrThrow()).listedAt).not.toBeNull();
  });

  it("doesn't take a new photo for an edit of the profile", async () => {
    await scoredJob(TEST_PROFILE_ID);
    expect(await pendingMatchIds(config(), NOW)).toEqual([]);
    reading.photo = "b.png";
    expect(await pendingMatchIds(config(), NOW)).toEqual([]);
  });

  it("lets a job that keeps failing rest instead of coming back every run", async () => {
    const jobId = await scoredJob(TEST_PROFILE_ID);
    const job = await prisma().intelJob.findUniqueOrThrow({ where: { id: jobId } });
    await prisma().intelMatch.updateMany({ data: { scoredHash: "", failures: 1, failedAt: NOW, failedHash: job.contentHash } });
    expect(await pendingMatchIds(config(), new Date(NOW.getTime() + 10 * 60_000))).toEqual([]);
    expect(await pendingMatchIds(config(), new Date(NOW.getTime() + 40 * 60_000))).toEqual([jobId]);
  });
});
