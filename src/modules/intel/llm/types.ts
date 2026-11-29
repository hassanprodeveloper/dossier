import type { z } from "zod";

import type { Backend, IntelTask } from "../config";

/** What one call asks for. */
export type LlmRequest<T> = {
  task: IntelTask;
  /** The instructions; the prompt is the material to work on. */
  system?: string;
  prompt: string;
  /** The shape the answer must have. Every answer is validated against it. */
  schema: z.ZodType<T>;
  /** Lets the backend search and read the web (company research, learning a site). Backends that can't say so. */
  web?: boolean;
  signal?: AbortSignal;
  maxTokens?: number;
};

/** What a backend reports about a call it answered. */
export type LlmUsage = { inputTokens: number | null; outputTokens: number | null; model: string };

/** A language-model backend: a prompt and a schema in, validated JSON out. */
export interface LLMProvider {
  readonly backend: Backend;
  run<T>(request: LlmRequest<T>): Promise<{ data: T; usage: LlmUsage }>;
  /** Whether the backend can search the web when a request asks for it. */
  readonly canSearchWeb: boolean;
}

/** Why a call failed, in words for the user. */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly kind: "unavailable" | "invalid-output" | "timeout" | "cancelled" | "budget" | "unsupported" = "unavailable",
  ) {
    super(message);
    this.name = "LlmError";
  }
}
