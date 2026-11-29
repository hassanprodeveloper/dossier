import "server-only";

import { CommandError, runCommand as run } from "@/lib/command";

import { LlmError } from "./llm/types";

/** Runs `command` with `args`, the prompt on its standard input; gives its standard output, or throws an LlmError. */
export async function runCommand(command: string, args: string[], input: string, options: { timeoutMs: number; signal?: AbortSignal; label?: string }): Promise<string> {
  try {
    return await run(command, args, input, { ...options, notFoundHint: "Install it, or change its command in the module's settings." });
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    throw new LlmError(error.message, error.kind === "timeout" || error.kind === "cancelled" ? error.kind : "unavailable");
  }
}
