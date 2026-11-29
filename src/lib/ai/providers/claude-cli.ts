import "server-only";

import { toJSONSchema, z } from "zod";

import { CommandError, runCommand } from "@/lib/command";
import type { TokenCount, UsageSink } from "@/lib/usage";

import { AiError, toAiError } from "../errors";
import { BaseProvider, type ChatAnswer, type ChatCall } from "../provider";

// The Claude Code CLI as Dossier's AI (`claude -p`): Claude through the
// account the CLI is signed in to, such as a Claude subscription, with no
// API key in Dossier. It runs on the computer Dossier's server runs on.

/** The CLI's own names for the latest models, then full model names it also takes. */
export const CLAUDE_CLI_MODELS = ["sonnet", "opus", "haiku", "fable", "claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-2"];

export const DEFAULT_CLAUDE_COMMAND = "claude";

/** What `claude -p --output-format json` prints, the parts read. */
const outputSchema = z.object({
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  stop_reason: z.string().nullish(),
  api_error_status: z.number().nullish(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

type CliOutput = z.infer<typeof outputSchema>;

/** Says the CLI isn't signed in to an account. */
const SIGNED_OUT = /not logged in|\/login|log ?in|authenticat|credentials|api key/i;

/** The answer's tokens; with prompt caching, the input is counted in three parts. */
function tokensOf(usage: CliOutput["usage"]): TokenCount {
  if (!usage) return { input: null, output: null };
  return {
    input: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    output: usage.output_tokens ?? null,
  };
}

/**
 * The CLI takes one prompt, so an earlier exchange, such as a refine chat or
 * a retry after an answer that didn't fit, goes in it as a transcript.
 */
export function promptOf(messages: ChatCall["messages"]): string {
  if (messages.length === 1) return messages[0].content;
  const turns = messages.map((message) => `<${message.role}>\n${message.content}\n</${message.role}>`).join("\n\n");
  return `The conversation so far, oldest first:\n\n${turns}\n\nReply to the last user message.`;
}

/** The answer's JSON schema, without the draft it's written in, which the CLI's validator doesn't know. */
function cliSchema(schema: z.ZodType): Record<string, unknown> {
  const json = { ...(toJSONSchema(schema) as Record<string, unknown>) };
  delete json.$schema;
  return json;
}

/** The CLI's arguments for `call`: no session, none of the user's settings, MCP servers or tools. */
export function argsFor(call: ChatCall): string[] {
  return [
    "-p",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--tools",
    "",
    "--disable-slash-commands",
    "--model",
    call.model,
    // Replaces Claude Code's own instructions, which are for writing code.
    "--system-prompt",
    call.system,
    ...(call.effort ? ["--effort", call.effort] : []),
    ...(call.json ? ["--json-schema", JSON.stringify(cliSchema(call.json.schema))] : []),
  ];
}

/** The answer in the CLI's output, or the AiError it reports. */
export function parseOutput(raw: string, model: string): { answer: ChatAnswer; tokens: TokenCount } {
  let output: CliOutput;
  try {
    output = outputSchema.parse(JSON.parse(raw));
  } catch {
    throw AiError.of("invalid-output", "claude-cli output not JSON");
  }
  if (output.is_error) {
    const message = output.result ?? "";
    if (output.api_error_status) throw toAiError({ name: "ClaudeCliError", status: output.api_error_status, message }, { model });
    if (SIGNED_OUT.test(message)) throw AiError.config("The Claude Code CLI isn't signed in. Run `claude` in a terminal on this computer and log in, then test the connection again.");
    throw new AiError("provider", `The Claude Code CLI reported a problem${message ? `: ${message.slice(0, 200)}` : "."}`, "claude-cli is_error");
  }
  const text = output.structured_output != null ? JSON.stringify(output.structured_output) : (output.result ?? "");
  return { answer: { text, cutOff: output.stop_reason === "max_tokens" }, tokens: tokensOf(output.usage) };
}

/** Claude through the Claude Code CLI on this computer, signed in to the user's own account. */
export class ClaudeCliProvider extends BaseProvider {
  readonly kind = "CLAUDE_CLI" as const;

  constructor(
    private readonly command: string,
    model: string | null,
    timeoutMs: number,
    onUsage?: UsageSink,
  ) {
    super(model, timeoutMs, onUsage);
  }

  /** Current Claude models reject a temperature; creativity is in the prompt's wording instead. */
  protected override acceptsTemperature(): boolean {
    return false;
  }

  protected async chat(call: ChatCall): Promise<ChatAnswer> {
    let raw: string;
    try {
      raw = await runCommand(this.command, argsFor(call), promptOf(call.messages), {
        timeoutMs: this.timeoutMs,
        signal: call.signal,
        label: "Claude Code CLI",
        notFoundHint: "Install Claude Code on the computer Dossier runs on, or put the command's full path in Settings → AI provider.",
      });
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      // An API error, such as an unknown model, exits with an error code and its JSON result.
      if (error.kind === "failed" && error.output.trim().startsWith("{")) {
        const { answer, tokens } = parseOutput(error.output, call.model);
        call.used(tokens);
        return answer;
      }
      if (error.kind === "timeout") throw AiError.of("timeout", "claude-cli timeout");
      if (error.kind === "cancelled") throw AiError.of("cancelled");
      if (error.kind === "not-found") throw AiError.config(error.message);
      throw new AiError("provider", error.message, "claude-cli exit");
    }
    const { answer, tokens } = parseOutput(raw, call.model);
    call.used(tokens);
    return answer;
  }

  protected async fetchModels(): Promise<string[]> {
    return CLAUDE_CLI_MODELS;
  }
}

/**
 * Whether `command` is Claude Code's: `claude`, or a path to it. Settings
 * can name the command, so it can't be made to start any other program.
 */
export function isClaudeCommand(command: string): boolean {
  const name = command.trim().split(/[\\/]/).at(-1) ?? "";
  return /^claude(\.exe|\.cmd)?$/i.test(name);
}
