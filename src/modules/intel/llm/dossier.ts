import "server-only";

import { getAiProvider } from "@/lib/ai";
import { AiError } from "@/lib/ai/errors";

import { LlmError, type LLMProvider, type LlmRequest, type LlmUsage } from "./types";

/**
 * Dossier's own AI provider, the model chosen in Settings → AI provider, as a
 * backend. Its answers are validated and asked again once by the provider
 * itself; its tokens go to the Usage screen under "Reading postings", the one
 * task label a module can't add to.
 */
export class DossierProvider implements LLMProvider {
  readonly backend = "dossier" as const;
  /** Dossier's providers can't search the web. */
  readonly canSearchWeb = false;

  async run<T>(request: LlmRequest<T>): Promise<{ data: T; usage: LlmUsage }> {
    if (request.web) throw new LlmError("This backend can't search the web. Choose the Claude Code CLI for this task.", "unsupported");
    try {
      const provider = await getAiProvider();
      const data = await provider.complete({
        task: "extract-posting",
        system: request.system ?? "Answer with JSON only.",
        messages: [{ role: "user", content: request.prompt }],
        schema: request.schema,
        schemaName: request.task.replace(/-/g, "_"),
        effort: "low",
        signal: request.signal,
        maxTokens: request.maxTokens,
      });
      // The provider keeps the exact counts for the Usage screen and doesn't hand them back, so the run's token limit is kept
      // on an estimate, about four characters a token, which is close enough for a limit.
      const tokens = (text: string) => Math.ceil(text.length / 4);
      return { data, usage: { inputTokens: tokens(`${request.system ?? ""}${request.prompt}`), outputTokens: tokens(JSON.stringify(data)), model: provider.model ?? "" } };
    } catch (error) {
      if (error instanceof AiError) throw new LlmError(error.message, error.kind === "cancelled" ? "cancelled" : error.kind === "invalid-output" ? "invalid-output" : "unavailable");
      throw error;
    }
  }
}
