import "server-only";

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

import { toJSONSchema, z } from "zod";

import { extractJson } from "@/lib/ai/provider";

import type { IntelConfig } from "../config";
import { LlmError, type LLMProvider, type LlmRequest, type LlmUsage } from "./types";

type CliConfig = IntelConfig["claudeCli"];

/** What `claude -p --output-format json` prints, the parts read. */
const resultSchema = z.object({
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
});

/** Never more than this much of the CLI's output is kept in memory. */
const MAX_OUTPUT_BYTES = 8_000_000;

/** Runs `command` with `args`, the prompt on its standard input; gives its standard output. */
export function runCommand(command: string, args: string[], input: string, { timeoutMs, signal }: { timeoutMs: number; signal?: AbortSignal }): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new LlmError("Cancelled.", "cancelled"));
    // No shell: the arguments reach the command as they are. Run outside the project, so it reads none of its files.
    const child = spawn(command, args, { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], env: process.env });
    let out = "";
    let err = "";
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      action();
    };
    const stop = () => child.kill("SIGKILL");
    const timer = setTimeout(() => {
      stop();
      finish(() => reject(new LlmError("The Claude Code CLI took too long to answer.", "timeout")));
    }, timeoutMs);
    const onAbort = () => {
      stop();
      finish(() => reject(new LlmError("Cancelled.", "cancelled")));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
      if (out.length > MAX_OUTPUT_BYTES) {
        stop();
        finish(() => reject(new LlmError("The Claude Code CLI's answer was too large.")));
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err = (err + chunk).slice(-2000)));
    child.on("error", (error: NodeJS.ErrnoException) =>
      finish(() =>
        reject(new LlmError(error.code === "ENOENT" ? `The command “${command}” wasn't found. Install the Claude Code CLI, or change its command in the module's settings.` : "The Claude Code CLI couldn't start.")),
      ),
    );
    child.on("close", (code) =>
      finish(() => (code === 0 ? resolve(out) : reject(new LlmError(`The Claude Code CLI stopped with code ${code}.${err ? ` ${err.trim().split("\n").at(-1)}` : ""}`)))),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/**
 * The Claude Code CLI as a backend: `claude -p` with the answer's JSON schema,
 * in no session, with no settings or MCP servers of the user's, and no tools
 * unless the request asks for the web (search and fetch only).
 */
export class ClaudeCliProvider implements LLMProvider {
  readonly backend = "claude-cli" as const;
  readonly canSearchWeb = true;

  constructor(private readonly config: CliConfig) {}

  async run<T>(request: LlmRequest<T>): Promise<{ data: T; usage: LlmUsage }> {
    const jsonSchema = JSON.stringify(toJSONSchema(request.schema));
    const args = [
      "-p",
      "--output-format",
      "json",
      "--json-schema",
      jsonSchema,
      "--no-session-persistence",
      "--strict-mcp-config",
      "--setting-sources",
      "",
      ...(this.config.model ? ["--model", this.config.model] : []),
      ...(request.system ? ["--append-system-prompt", request.system] : []),
      ...(request.web ? ["--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch"] : ["--tools", ""]),
    ];
    const timeoutMs = this.config.timeoutSeconds * 1000;
    let prompt = request.prompt;
    let usage: LlmUsage = { inputTokens: null, outputTokens: null, model: this.config.model || "claude" };
    // An answer that doesn't fit gets one more try, told what was wrong, as Dossier's own providers do.
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await runCommand(this.config.command, args, prompt, { timeoutMs, signal: request.signal });
      const parsed = parseCliOutput(raw);
      usage = addUsage(usage, parsed.usage);
      const answer = request.schema.safeParse(parsed.value);
      if (answer.success) return { data: answer.data, usage };
      if (attempt === 1) throw new LlmError(`The answer didn't match the required format: ${z.prettifyError(answer.error).split("\n", 1)[0]}`, "invalid-output");
      prompt = `${request.prompt}\n\nYour previous answer didn't match the required JSON format:\n${z.prettifyError(answer.error)}\nAnswer again with only JSON that matches the schema.`;
    }
    throw new LlmError("The answer didn't match the required format.", "invalid-output");
  }
}

const addUsage = (a: LlmUsage, b: LlmUsage): LlmUsage => ({
  model: b.model || a.model,
  inputTokens: a.inputTokens === null && b.inputTokens === null ? null : (a.inputTokens ?? 0) + (b.inputTokens ?? 0),
  outputTokens: a.outputTokens === null && b.outputTokens === null ? null : (a.outputTokens ?? 0) + (b.outputTokens ?? 0),
});

/** The answer's JSON and tokens from the CLI's JSON output; throws an LlmError when it isn't one. */
export function parseCliOutput(raw: string): { value: unknown; usage: LlmUsage } {
  let outer: z.infer<typeof resultSchema>;
  try {
    outer = resultSchema.parse(JSON.parse(raw));
  } catch {
    throw new LlmError("The Claude Code CLI's output wasn't what was expected.", "invalid-output");
  }
  if (outer.is_error) throw new LlmError(`The Claude Code CLI reported an error${outer.result ? `: ${outer.result.slice(0, 200)}` : "."}`);
  const u = outer.usage;
  const input = u ? (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) : null;
  const usage: LlmUsage = { inputTokens: input, outputTokens: u?.output_tokens ?? null, model: Object.keys(outer.modelUsage ?? {}).at(-1) ?? "claude" };
  if (outer.structured_output !== undefined && outer.structured_output !== null) return { value: outer.structured_output, usage };
  if (!outer.result) throw new LlmError("The Claude Code CLI gave no answer.", "invalid-output");
  try {
    return { value: extractJson(outer.result), usage };
  } catch {
    throw new LlmError("The Claude Code CLI's answer wasn't JSON.", "invalid-output");
  }
}
