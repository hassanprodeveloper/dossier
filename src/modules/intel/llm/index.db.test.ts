import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const dossier = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("@/lib/ai", () => ({ getAiProvider: async () => ({ kind: "MOCK", model: "fake-model", complete: dossier.complete }) }));

const { z } = await import("zod");
const { intelConfigSchema } = await import("../config");
const { llmFor, runUsage, LlmError } = await import("./index");

const prisma = () => db.client!;
const schema = z.object({ ok: z.boolean() });
const withLimits = (limits: object) => intelConfigSchema.parse({ limits });

beforeEach(async () => {
  await resetDatabase(prisma());
  dossier.complete.mockReset();
});
afterAll(() => prisma().$disconnect());

describe("a task's language model", () => {
  it("answers through Dossier's provider and logs the call under the task", async () => {
    dossier.complete.mockResolvedValue({ ok: true });
    const llm = await llmFor("smoke-test", { config: intelConfigSchema.parse({}) });
    expect(await llm.run({ prompt: "hi", schema })).toEqual({ ok: true });
    const calls = await prisma().intelLlmCall.findMany();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ task: "smoke-test", backend: "dossier", model: "fake-model", ok: true, error: null });
  });

  it("logs a failed call with its message, and rethrows", async () => {
    dossier.complete.mockRejectedValue(new Error("down"));
    const llm = await llmFor("smoke-test", { config: intelConfigSchema.parse({}) });
    await expect(llm.run({ prompt: "hi", schema })).rejects.toThrow("down");
    expect(await prisma().intelLlmCall.findFirst()).toMatchObject({ ok: false, error: "The call failed." });
  });

  it("refuses to search the web on a backend that can't, naming the fix", async () => {
    const llm = await llmFor("company-research", { config: intelConfigSchema.parse({}) });
    await expect(llm.run({ prompt: "x", schema, web: true })).rejects.toMatchObject({ kind: "unsupported" });
  });

  it("stops a run at its call limit with a budget error, counting only that run's calls", async () => {
    dossier.complete.mockResolvedValue({ ok: true });
    const run = await prisma().intelRun.create({ data: { trigger: "manual", timings: {} } });
    const other = await prisma().intelRun.create({ data: { trigger: "manual", timings: {} } });
    const config = withLimits({ maxLlmCallsPerRun: 2 });
    const llm = await llmFor("smoke-test", { runId: run.id, config });
    await llm.run({ prompt: "1", schema });
    await llm.run({ prompt: "2", schema });
    await expect(llm.run({ prompt: "3", schema })).rejects.toBeInstanceOf(LlmError);
    await expect(llm.run({ prompt: "3", schema })).rejects.toMatchObject({ kind: "budget" });
    expect((await runUsage(run.id)).calls).toBe(2);
    // Another run starts fresh.
    await expect((await llmFor("smoke-test", { runId: other.id, config })).run({ prompt: "1", schema })).resolves.toEqual({ ok: true });
  });

  it("stops a run at its token limit, where tokens are reported", async () => {
    const run = await prisma().intelRun.create({ data: { trigger: "manual", timings: {} } });
    await prisma().intelLlmCall.create({ data: { runId: run.id, task: "smoke-test", backend: "claude-cli", durationMs: 1, inputTokens: 900, outputTokens: 200, ok: true } });
    const llm = await llmFor("smoke-test", { runId: run.id, config: withLimits({ maxTokensPerRun: 1000 }) });
    await expect(llm.run({ prompt: "x", schema })).rejects.toMatchObject({ kind: "budget" });
  });

  it("counts an estimate of tokens on the Dossier backend, which doesn't report them, so the token limit holds there too", async () => {
    dossier.complete.mockResolvedValue({ ok: true });
    const run = await prisma().intelRun.create({ data: { trigger: "manual", timings: {} } });
    const llm = await llmFor("smoke-test", { runId: run.id, config: withLimits({ maxTokensPerRun: 100 }) });
    await llm.run({ prompt: "x".repeat(2000), schema });
    expect((await prisma().intelLlmCall.findFirstOrThrow()).inputTokens).toBeGreaterThanOrEqual(500);
    await expect(llm.run({ prompt: "y", schema })).rejects.toMatchObject({ kind: "budget" });
  });
});
