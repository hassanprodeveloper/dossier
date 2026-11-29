import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

const { listJobs } = await import("./views");
const { placeJob } = await import("./pool/group");

const prisma = () => db.client!;
const NOW = new Date("2026-12-01T09:00:00Z");
const raw = (id: string, title: string, company: string) => ({ source: "JSEARCH", externalId: id, url: `https://e.example/${id}`, via: "x", title, company, place: "Lahore", remote: false, salary: "", postedAt: null, description: "text" });

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("searching the pool", () => {
  it("finds a title or company whatever the case or accents, the same on either database", async () => {
    await placeJob(raw("1", "Senior Designer", "Café Ltd"), { now: NOW });
    await placeJob(raw("2", "Accountant", "Globex"), { now: NOW });
    const names = async (q: string) => (await listJobs({ status: "open", q, page: 1 })).jobs.map((job) => job.title);
    expect(await names("DESIGNER")).toEqual(["Senior Designer"]);
    expect(await names("cafe")).toEqual(["Senior Designer"]);
    expect(await names("globex")).toEqual(["Accountant"]);
    // A company by its full legal name, as it's written on a posting.
    expect(await names("Globex Inc")).toEqual(["Accountant"]);
    expect(await names("Café Ltd")).toEqual(["Senior Designer"]);
    expect(await names("")).toHaveLength(2);
    expect(await names("nothing like it")).toEqual([]);
  });

  it("shows a job that only ever failed to score as not scored, not as 0", async () => {
    const { jobId } = await placeJob(raw("1", "Designer", "Acme"), { now: NOW });
    await prisma().intelMatch.create({ data: { jobId, profileId: "first", score: 0, matched: [], gaps: [], scoredHash: "", failures: 2, failedAt: NOW, failedHash: "x" } });
    expect((await listJobs({ status: "open", q: "", page: 1 })).jobs[0]!.score).toBeNull();
    await prisma().intelMatch.update({ where: { jobId_profileId: { jobId, profileId: "first" } }, data: { score: 82, scoredHash: "y", failures: 0 } });
    expect((await listJobs({ status: "open", q: "", page: 1 })).jobs[0]!.score).toBe(82);
  });
});
