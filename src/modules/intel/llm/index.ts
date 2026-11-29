import "server-only";

import { logServerWarning } from "@/lib/log";
import { prisma } from "@/lib/prisma";

import { backendFor, type Backend, type IntelConfig, type IntelTask } from "../config";
import { loadIntelConfig } from "../settings";
import { ClaudeCliProvider } from "./claude-cli";
import { DossierProvider } from "./dossier";
import { LlmError, type LLMProvider, type LlmRequest } from "./types";

export { LlmError } from "./types";
export type { LLMProvider, LlmRequest } from "./types";

/** The backend `backend` names, set up from the settings. */
export function createBackend(backend: Backend, config: Pick<IntelConfig, "claudeCli">): LLMProvider {
  return backend === "claude-cli" ? new ClaudeCliProvider(config.claudeCli) : new DossierProvider();
}

/** Calls and tokens a run has used so far, from the call log. */
export async function runUsage(runId: string): Promise<{ calls: number; tokens: number }> {
  const sum = await prisma.intelLlmCall.aggregate({ where: { runId }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true } });
  return { calls: sum._count._all, tokens: (sum._sum.inputTokens ?? 0) + (sum._sum.outputTokens ?? 0) };
}

export type TaskLlm = {
  backend: Backend;
  /** Whether this backend can search the web, which company research needs. */
  canSearchWeb: boolean;
  /** Runs one call: the answer's data, validated; every call is logged, and a run's limits are kept. */
  run<T>(request: Omit<LlmRequest<T>, "task">): Promise<T>;
};

/**
 * The language model for one task: the backend the settings chose for it,
 * every call logged for the run's counts and timings (observability), and the
 * run's call and token limits kept: a run that used them up gets a `budget`
 * error, which its stages treat as "stop asking" and not as a failure.
 */
export async function llmFor(task: IntelTask, { runId = null, config }: { runId?: string | null; config?: IntelConfig } = {}): Promise<TaskLlm> {
  const settings = config ?? (await loadIntelConfig());
  const backend = backendFor(settings, task);
  const provider = createBackend(backend, settings);
  return {
    backend,
    canSearchWeb: provider.canSearchWeb,
    async run<T>(request: Omit<LlmRequest<T>, "task">): Promise<T> {
      if (runId) {
        const used = await runUsage(runId);
        const { maxLlmCallsPerRun, maxTokensPerRun } = settings.limits;
        if (used.calls >= maxLlmCallsPerRun) throw new LlmError(`The run reached its limit of ${maxLlmCallsPerRun} language-model calls.`, "budget");
        if (used.tokens >= maxTokensPerRun) throw new LlmError(`The run reached its limit of ${maxTokensPerRun} tokens.`, "budget");
      }
      const started = performance.now();
      try {
        const { data, usage } = await provider.run({ ...request, task });
        await record({ runId, task, backend, model: usage.model, started, ok: true, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
        return data;
      } catch (error) {
        const message = error instanceof LlmError ? error.message : "The call failed.";
        await record({ runId, task, backend, model: "", started, ok: false, error: message });
        throw error;
      }
    },
  };
}

async function record(call: {
  runId: string | null;
  task: IntelTask;
  backend: Backend;
  model: string;
  started: number;
  ok: boolean;
  error?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
}): Promise<void> {
  try {
    await prisma.intelLlmCall.create({
      data: {
        runId: call.runId,
        task: call.task,
        backend: call.backend,
        model: call.model,
        durationMs: Math.round(performance.now() - call.started),
        inputTokens: call.inputTokens ?? null,
        outputTokens: call.outputTokens ?? null,
        ok: call.ok,
        error: call.error ?? null,
      },
    });
  } catch (error) {
    // Logging a call never fails it.
    logServerWarning("intel", `couldn't log a ${call.task} call: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}
