import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase, TEST_PROFILE_ID } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

const { researchCompanies } = await import("./company");
const { intelConfigSchema, DEFAULT_CONFIG } = await import("../config");
const { LlmError } = await import("../llm");
const { placeJob } = await import("../pool/group");

const prisma = () => db.client!;
const text = Array.from({ length: 60 }, (_, i) => `w${i}`).join(" ");
const NOW = new Date("2026-12-01T09:00:00Z");
const answer = { website: "https://acme.example", overview: { value: "Acme makes anvils.", sourceUrls: ["https://acme.example/about"] }, industry: null, products: null, size: null, funding: null, techStack: null, culture: null, redFlags: null, recentNews: [] };
const fetcher = async (url: string) => ({ ok: true as const, page: { url, html: null, text: "Acme and Globex" } });

async function listedJob(company: string, id: string, listed = true, title = "Designer") {
  const { jobId } = await placeJob({ source: "JSEARCH", externalId: id, url: `https://e.example/${id}`, via: "x", title, company, place: "Lahore", remote: false, salary: "", postedAt: null, description: text }, { now: NOW });
  if (listed) await prisma().intelMatch.create({ data: { jobId, profileId: TEST_PROFILE_ID, score: 90, matched: [], gaps: [], listedAt: NOW } });
  return jobId;
}
const config = (over: object = {}) => intelConfigSchema.parse({ enabled: true, ...over });
const llmOf = (run: ReturnType<typeof vi.fn>) => ({ backend: "claude-cli", canSearchWeb: true, run }) as never;

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("researching the companies of matched jobs", () => {
  it("does nothing, and marks no company failed, on a backend that can't search the web", async () => {
    const ids = [await listedJob("Acme", "1")];
    const run = vi.fn(async () => answer);
    const summary = await researchCompanies(ids, { config: config(), now: NOW, llm: { backend: "dossier", canSearchWeb: false, run } as never, fetcher });
    expect(summary.problem).toMatch(/search the web/);
    expect(run).not.toHaveBeenCalled();
    expect(await prisma().intelCompany.count()).toBe(0);
  });

  it("researches each company once, however many of its jobs match, and caches the profile", async () => {
    const ids = [await listedJob("Acme", "1"), await listedJob("Acme Inc", "2", true, "Backend Developer"), await listedJob("Globex", "3")];
    const run = vi.fn(async () => answer);
    const summary = await researchCompanies(ids, { config: config(), now: NOW, llm: llmOf(run), fetcher });
    expect(summary.researched.toSorted()).toEqual(["acme", "globex"]);
    expect(run).toHaveBeenCalledTimes(2);
    const acme = await prisma().intelCompany.findUniqueOrThrow({ where: { key: "acme" } });
    expect(acme).toMatchObject({ status: "done", domain: "acme.example" });
    expect(acme.researchedAt).toEqual(NOW);
    // The next run, a day later, finds both fresh and asks nobody.
    run.mockClear();
    await researchCompanies(ids, { config: config(), now: new Date(NOW.getTime() + 86_400_000), llm: llmOf(run), fetcher });
    expect(run).not.toHaveBeenCalled();
  });

  it("refreshes a profile older than 30 days", async () => {
    const ids = [await listedJob("Acme", "1")];
    const run = vi.fn(async () => answer);
    await researchCompanies(ids, { config: config(), now: NOW, llm: llmOf(run), fetcher });
    await researchCompanies(ids, { config: config(), now: new Date(NOW.getTime() + 31 * 86_400_000), llm: llmOf(run), fetcher });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("leaves out companies of jobs that aren't listed matches", async () => {
    const run = vi.fn(async () => answer);
    const summary = await researchCompanies([await listedJob("Acme", "1", false)], { config: config(), now: NOW, llm: llmOf(run), fetcher });
    expect(summary.researched).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps to the run's allowance of companies", async () => {
    const ids = [await listedJob("Acme", "1"), await listedJob("Globex", "2"), await listedJob("Initech", "3")];
    const run = vi.fn(async () => answer);
    const summary = await researchCompanies(ids, { config: config({ limits: { ...DEFAULT_CONFIG.limits, maxResearchPerRun: 2 } }), now: NOW, llm: llmOf(run), fetcher });
    expect(run).toHaveBeenCalledTimes(2);
    expect(summary.skipped).toBe(1);
  });

  it("marks a company failed, and stops asking at once, when the backend can't search the web", async () => {
    const ids = [await listedJob("Acme", "1"), await listedJob("Globex", "2")];
    const run = vi.fn(async () => {
      throw new LlmError("This backend can't search the web. Choose the Claude Code CLI for this task.", "unsupported");
    });
    const summary = await researchCompanies(ids, { config: config(), now: NOW, llm: llmOf(run), fetcher });
    expect(run).toHaveBeenCalledOnce();
    expect(summary).toMatchObject({ failed: [expect.any(String)], problem: expect.stringContaining("can't search the web") });
    expect(await prisma().intelCompany.count({ where: { status: "failed" } })).toBe(1);
    // Not tried again within the day.
    run.mockClear();
    await researchCompanies(ids, { config: config(), now: new Date(NOW.getTime() + 3_600_000), llm: llmOf(run), fetcher });
    expect(run.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
