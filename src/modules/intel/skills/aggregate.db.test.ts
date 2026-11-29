import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

const { loadGapsView, loadMarketView, recomputeAggregates } = await import("./aggregate");
const { placeJob } = await import("../pool/group");
const { weekStart, WEEK_MS } = await import("./rank");

const prisma = () => db.client!;
const NOW = new Date("2026-12-02T12:00:00Z");
const pad = Array.from({ length: 50 }, (_, i) => `filler${i}`).join(" ");

async function job(id: string, over: { description?: string; seen?: Date; score?: number; gaps?: { name: string; severity: "must" | "nice" }[]; matched?: string[]; listed?: boolean } = {}) {
  const { jobId } = await placeJob({ source: "JSEARCH", externalId: id, url: `https://e.example/${id}`, via: "x", title: `Role ${id}`, company: `Co ${id}`, place: "Lahore", remote: false, salary: "", postedAt: null, description: over.description ?? pad }, { now: over.seen ?? NOW });
  if (over.gaps || over.matched) {
    await prisma().intelMatch.create({ data: { jobId, profileId: TEST_PROFILE_ID, score: over.score ?? 90, matched: over.matched ?? [], gaps: over.gaps ?? [], listedAt: over.listed === false ? null : NOW } });
  }
  return jobId;
}

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("the weekly figures", () => {
  it("count the skills the pool asks for, found in its text with no model, and the gaps of its matches", async () => {
    await job("1", { description: `${pad} We use React and Kubernetes. ${pad}`, gaps: [{ name: "Kubernetes", severity: "must" }], matched: ["React"] });
    await job("2", { description: `${pad} React and GraphQL ${pad}` });
    await recomputeAggregates(TEST_PROFILE_ID, NOW);
    const week = weekStart(NOW);
    const rows = await prisma().intelSkillSnapshot.findMany({ where: { week } });
    const count = (scope: string, skill: string) => rows.find((row) => row.scope === scope && row.skill === skill)?.jobCount;
    expect(count("pool", "react")).toBe(2);
    expect(count("pool", "graphql")).toBe(1);
    expect(count("pool", "kubernetes")).toBe(1);
    expect(count("matched", "kubernetes")).toBe(1);
    expect(count("matched", "react")).toBeUndefined();
  });

  it("replace this week's figures when run again, dropping what's no longer asked for", async () => {
    const id = await job("1", { description: `${pad} Rust ${pad}`, gaps: [{ name: "Rust", severity: "must" }] });
    await recomputeAggregates(TEST_PROFILE_ID, NOW);
    expect(await prisma().intelSkillSnapshot.count({ where: { skill: "rust" } })).toBe(2);
    await prisma().intelJob.update({ where: { id }, data: { description: pad, status: "closed", closedAt: new Date(NOW.getTime() - 14 * 86_400_000) } });
    await prisma().intelMatch.deleteMany();
    await recomputeAggregates(TEST_PROFILE_ID, NOW);
    expect(await prisma().intelSkillSnapshot.count({ where: { week: weekStart(NOW), skill: "rust" } })).toBe(0);
  });

  it("keep what was recorded for a past week, and fill in a week that has no figures", async () => {
    await job("1", { description: `${pad} Python ${pad}`, seen: new Date(NOW.getTime() - 3 * WEEK_MS) });
    await recomputeAggregates(TEST_PROFILE_ID, NOW);
    const lastWeek = new Date(weekStart(NOW).getTime() - WEEK_MS);
    const before = await prisma().intelSkillSnapshot.findFirstOrThrow({ where: { week: lastWeek, skill: "python", scope: "pool" } });
    expect(before.jobCount).toBe(1);
    // The job's text changes later; last week's figure is history and stays.
    await prisma().intelJob.updateMany({ data: { description: pad } });
    await recomputeAggregates(TEST_PROFILE_ID, NOW);
    expect((await prisma().intelSkillSnapshot.findFirstOrThrow({ where: { week: lastWeek, skill: "python", scope: "pool" } })).jobCount).toBe(1);
    expect(await prisma().intelSkillSnapshot.count({ where: { week: weekStart(NOW), skill: "python" } })).toBe(0);
  });
});

describe("the views", () => {
  it("rank the gaps of listed, open matches with their weekly series", async () => {
    await job("1", { gaps: [{ name: "Kubernetes", severity: "must" }, { name: "Terraform", severity: "nice" }] });
    await job("2", { gaps: [{ name: "Kubernetes", severity: "must" }] });
    await job("3", { gaps: [{ name: "Rust", severity: "must" }], listed: false });
    await recomputeAggregates(TEST_PROFILE_ID, NOW);
    const view = await loadGapsView(TEST_PROFILE_ID, NOW);
    expect(view.gaps.map((gap) => [gap.name, gap.jobCount])).toEqual([["Kubernetes", 2], ["Terraform", 1]]);
    expect(view.gaps[0]!.series.at(-1)).toBe(2);
    expect(view.listedJobs).toBe(2);
  });

  it("say there isn't enough history to call a trend on a new pool", async () => {
    await job("1", { description: `${pad} React ${pad}` });
    await recomputeAggregates(TEST_PROFILE_ID, NOW);
    const market = await loadMarketView(TEST_PROFILE_ID, NOW);
    expect(market.enoughHistory).toBe(false);
    expect(market.rising).toEqual([]);
    expect(market.weeksWithData).toBeGreaterThan(0);
  });

  it("start the gap figures again for another profile, and keep the pool's", async () => {
    await job("1", { description: `${pad} React ${pad}`, gaps: [{ name: "Kubernetes", severity: "must" }] });
    await recomputeAggregates(TEST_PROFILE_ID, NOW);
    expect(await prisma().intelSkillSnapshot.count({ where: { scope: "matched" } })).toBeGreaterThan(0);
    await prisma().profile.create({ data: { id: "second", name: "Other", levelFrom: "mid", levelTo: "senior" } });
    await recomputeAggregates("second", NOW);
    expect(await prisma().intelSkillSnapshot.count({ where: { scope: "matched" } })).toBe(0);
    expect(await prisma().intelSkillSnapshot.count({ where: { scope: "pool", skill: "react" } })).toBeGreaterThan(0);
  });
});
