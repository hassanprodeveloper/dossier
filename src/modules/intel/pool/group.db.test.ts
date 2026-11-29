import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

const { closeStale, fuzzyMatch, placeJob } = await import("./group");

const prisma = () => db.client!;
const sentence = (n: number) => Array.from({ length: 60 }, (_, i) => `word${n}x${i}`).join(" ");
const base = {
  source: "JSEARCH",
  externalId: "1",
  url: "https://example.com/jobs/1",
  via: "LinkedIn",
  title: "Senior Frontend Engineer",
  company: "Acme Inc",
  place: "Lahore, Pakistan",
  remote: false,
  salary: "",
  postedAt: null,
  description: sentence(1),
};
const NOW = new Date("2026-12-01T09:00:00Z");

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("placing a listing in the pool", () => {
  it("makes one job, and the same fetch again changes nothing but the time it was seen", async () => {
    const first = await placeJob(base, { now: NOW });
    expect(first.placement).toBe("created");
    const later = new Date(NOW.getTime() + 3600_000);
    const again = await placeJob(base, { now: later });
    expect(again).toEqual({ placement: "seen", jobId: first.jobId, changed: false });
    expect(await prisma().intelJob.count()).toBe(1);
    expect(await prisma().intelJobPosting.count()).toBe(1);
    expect((await prisma().intelJob.findUniqueOrThrow({ where: { id: first.jobId } })).lastSeenAt).toEqual(later);
  });

  it("joins the same job from another source as one more listing", async () => {
    const first = await placeJob(base, { now: NOW });
    const other = await placeJob({ ...base, source: "ADZUNA", externalId: "z9", url: "https://adzuna.example/9", via: "Adzuna", title: "Senior Frontend Engineer (m/w/d)" }, { now: NOW });
    expect(other).toMatchObject({ placement: "merged", jobId: first.jobId });
    expect(await prisma().intelJob.count()).toBe(1);
    expect((await prisma().intelJobPosting.findMany({ where: { jobId: first.jobId } })).map((p) => p.source).toSorted()).toEqual(["ADZUNA", "JSEARCH"]);
  });

  it("merges a reordered title with the same text, which Dossier's four layers don't", async () => {
    const first = await placeJob({ ...base, title: "Senior Frontend Engineer" }, { now: NOW });
    const same = await placeJob({ ...base, source: "FREEHIRE", externalId: "b", url: "https://y.example/b", title: "Frontend Engineer Senior" }, { now: NOW });
    expect(same).toMatchObject({ placement: "merged", jobId: first.jobId });
  });

  it("never merges across cities, companies or levels", async () => {
    const first = await placeJob(base, { now: NOW });
    const elsewhere = await placeJob({ ...base, source: "A", externalId: "c", url: "https://c.example", place: "Karachi, Pakistan" }, { now: NOW });
    const other = await placeJob({ ...base, source: "B", externalId: "d", url: "https://d.example", company: "Globex" }, { now: NOW });
    const junior = await placeJob({ ...base, source: "C", externalId: "e", url: "https://e.example", title: "Junior Frontend Engineer" }, { now: NOW });
    expect(new Set([first.jobId, elsewhere.jobId, other.jobId, junior.jobId]).size).toBe(4);
  });

  it("asks the tie-breaker only for the ambiguous band, and only merges on a yes", async () => {
    const first = await placeJob({ ...base, title: "Frontend Engineer React Vue" }, { now: NOW });
    const ask = vi.fn(async () => true);
    // 0.8 title likeness, the same text: ambiguous.
    const maybe = await placeJob({ ...base, source: "A", externalId: "m", url: "https://m.example", title: "Frontend Engineer React Svelte" }, { now: NOW, tiebreak: ask });
    expect(ask).toHaveBeenCalledOnce();
    expect(maybe).toMatchObject({ placement: "merged", jobId: first.jobId });
    const no = vi.fn(async () => false);
    const other = await placeJob({ ...base, source: "B", externalId: "n", url: "https://n.example", title: "Frontend Engineer React Angular" }, { now: NOW, tiebreak: no });
    expect(other.jobId).not.toBe(first.jobId);
  });

  it("keeps the fullest description, and gives the job one employment type", async () => {
    const first = await placeJob({ ...base, description: "short" }, { now: NOW });
    await placeJob({ ...base, source: "ADZUNA", externalId: "f", url: "https://f.example", description: `${sentence(1)} This is a full-time role.` }, { now: NOW });
    const job = await prisma().intelJob.findUniqueOrThrow({ where: { id: first.jobId } });
    expect(job.description.length).toBeGreaterThan(100);
    expect(job.employmentType).toBe("full-time");
  });
});

describe("closing stale jobs", () => {
  it("closes a job unseen for the days given, and a listing seen again reopens it", async () => {
    const old = new Date("2026-10-01T00:00:00Z");
    const { jobId } = await placeJob(base, { now: old });
    expect(await closeStale(30, NOW)).toHaveLength(1);
    expect((await prisma().intelJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("closed");
    await placeJob(base, { now: NOW });
    expect((await prisma().intelJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("open");
    expect(await closeStale(30, NOW)).toHaveLength(0);
  });

  it("closes a job whose every listing was posted longer ago than that, though it was seen today", async () => {
    await placeJob({ ...base, postedAt: new Date("2026-09-01T00:00:00Z") }, { now: NOW });
    expect(await closeStale(30, NOW)).toHaveLength(1);
  });
});

describe("the fuzzy layer", () => {
  const side = (over: object = {}) => ({ url: "", company: "Acme", title: "Senior Frontend Engineer", place: "Lahore", remote: false, description: sentence(1), ...over });
  it("says yes only to alike titles and texts in one company, city and level", () => {
    expect(fuzzyMatch(side(), side())).toBe("yes");
    expect(fuzzyMatch(side(), side({ description: sentence(2) }))).toBe("maybe");
    expect(fuzzyMatch(side(), side({ place: "Karachi" }))).toBeNull();
    expect(fuzzyMatch(side(), side({ company: "Globex" }))).toBeNull();
    expect(fuzzyMatch(side(), side({ title: "Junior Frontend Engineer" }))).toBeNull();
  });

  it("treats two remote jobs with no city as one place, and nothing else", () => {
    expect(fuzzyMatch(side({ place: "", remote: true }), side({ place: "", remote: true }))).toBe("yes");
    expect(fuzzyMatch(side({ place: "", remote: false }), side({ place: "", remote: false }))).toBeNull();
  });
});

describe("an old listing the sources keep returning", () => {
  it("stays closed instead of reopening and closing again on every run", async () => {
    const old = { ...base, postedAt: new Date("2026-09-01T00:00:00Z") };
    const { jobId } = await placeJob(old, { now: NOW, staleDays: 30 });
    expect(await closeStale(30, NOW)).toEqual([jobId]);
    const closedAt = (await prisma().intelJob.findUniqueOrThrow({ where: { id: jobId } })).closedAt;
    const later = new Date(NOW.getTime() + 3_600_000);
    const again = await placeJob(old, { now: later, staleDays: 30 });
    expect(again.changed).toBe(false);
    expect(await closeStale(30, later)).toEqual([]);
    const job = await prisma().intelJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job).toMatchObject({ status: "closed", closedAt });
  });

  it("still reopens when a listing that isn't old shows up", async () => {
    const { jobId } = await placeJob({ ...base, postedAt: new Date("2026-09-01T00:00:00Z") }, { now: NOW, staleDays: 30 });
    await closeStale(30, NOW);
    const fresh = await placeJob({ ...base, source: "ADZUNA", externalId: "n", url: "https://n.example", postedAt: new Date("2026-11-30T00:00:00Z") }, { now: NOW, staleDays: 30 });
    expect(fresh).toMatchObject({ placement: "merged", jobId, changed: true });
    expect((await prisma().intelJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("open");
  });
});
