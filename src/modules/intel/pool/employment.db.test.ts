import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});

const { classifyUnknownEmployment } = await import("./employment");
const { placeJob } = await import("./group");

const prisma = () => db.client!;
const NOW = new Date("2026-12-01T09:00:00Z");
const raw = (id: string, over: object = {}) => ({ source: "JSEARCH", externalId: id, url: `https://e.example/${id}`, via: "x", title: `Designer ${id}`, company: `Co ${id}`, place: "Lahore", remote: false, salary: "", postedAt: null, description: "We make things.", ...over });
const llmOf = (jobs: object[]) => ({ backend: "dossier", canSearchWeb: false, run: vi.fn(async () => ({ jobs })) }) as never;

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("the employment type the rules couldn't read", () => {
  it("asks once for the jobs whose type is unknown, and keeps only a clear answer", async () => {
    const a = (await placeJob(raw("1"), { now: NOW })).jobId;
    const b = (await placeJob(raw("2"), { now: NOW })).jobId;
    const known = (await placeJob(raw("3", { title: "Full-time Designer" }), { now: NOW })).jobId;
    const before = (await prisma().intelJob.findUniqueOrThrow({ where: { id: a } })).contentHash;
    const llm = llmOf([{ id: a, type: "part-time" }, { id: b, type: "unknown" }, { id: "not-a-job", type: "contract" }, { id: known, type: "contract" }]);
    expect(await classifyUnknownEmployment([a, b, known], { llm })).toBe(1);
    expect((llm as { run: ReturnType<typeof vi.fn> }).run).toHaveBeenCalledOnce();
    expect((await prisma().intelJob.findUniqueOrThrow({ where: { id: a } })).employmentType).toBe("part-time");
    expect((await prisma().intelJobPosting.findFirstOrThrow({ where: { jobId: a } })).employmentType).toBe("part-time");
    expect((await prisma().intelJob.findUniqueOrThrow({ where: { id: a } })).contentHash).not.toBe(before);
    expect((await prisma().intelJob.findUniqueOrThrow({ where: { id: b } })).employmentType).toBe("unknown");
    // A job the rules already settled is left as it was, whatever the model says.
    expect((await prisma().intelJob.findUniqueOrThrow({ where: { id: known } })).employmentType).toBe("full-time");
  });

  it("asks no one when nothing is unknown", async () => {
    const id = (await placeJob(raw("1", { title: "Part-time Designer" }), { now: NOW })).jobId;
    const llm = llmOf([]);
    expect(await classifyUnknownEmployment([id], { llm })).toBe(0);
    expect((llm as { run: ReturnType<typeof vi.fn> }).run).not.toHaveBeenCalled();
  });
});
