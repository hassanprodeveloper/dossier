import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import type { ChatCall } from "../provider";
import { argsFor, ClaudeCliProvider, isClaudeCommand, parseOutput, promptOf } from "./claude-cli";

const call = (overrides: Partial<ChatCall> = {}): ChatCall => ({
  model: "sonnet",
  system: "Be brief.",
  messages: [{ role: "user", content: "Hi" }],
  maxTokens: 100,
  signal: new AbortController().signal,
  used: () => {},
  ...overrides,
});

describe("argsFor", () => {
  it("runs in no session, with none of the user's settings, MCP servers or tools, and Dossier's own system prompt", () => {
    const args = argsFor(call());
    expect(args).toEqual(expect.arrayContaining(["-p", "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands"]));
    expect(args.slice(args.indexOf("--setting-sources"), args.indexOf("--setting-sources") + 2)).toEqual(["--setting-sources", ""]);
    expect(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2)).toEqual(["--tools", ""]);
    expect(args.slice(args.indexOf("--system-prompt"), args.indexOf("--system-prompt") + 2)).toEqual(["--system-prompt", "Be brief."]);
    expect(args).not.toContain("--json-schema");
    expect(args).not.toContain("--effort");
  });

  it("asks for the schema and the effort when the call has them", () => {
    const args = argsFor(call({ effort: "low", json: { schema: z.object({ a: z.number() }), name: "result" } }));
    expect(args.slice(args.indexOf("--effort"), args.indexOf("--effort") + 2)).toEqual(["--effort", "low"]);
    const schema = JSON.parse(args[args.indexOf("--json-schema") + 1]);
    expect(schema).toMatchObject({ type: "object", required: ["a"] });
    // The CLI's validator doesn't know the draft zod names.
    expect(schema).not.toHaveProperty("$schema");
  });
});

describe("promptOf", () => {
  it("sends one message as it is", () => {
    expect(promptOf([{ role: "user", content: "Hi" }])).toBe("Hi");
  });

  it("sends an exchange as a transcript", () => {
    const prompt = promptOf([
      { role: "user", content: "Write it" },
      { role: "assistant", content: "Draft" },
      { role: "user", content: "Shorter" },
    ]);
    expect(prompt).toContain("<user>\nWrite it\n</user>\n\n<assistant>\nDraft\n</assistant>\n\n<user>\nShorter\n</user>");
    expect(prompt).toMatch(/Reply to the last user message\.$/);
  });
});

describe("parseOutput", () => {
  const usage = { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 3, output_tokens: 4 };

  it("gives the text answer and its tokens", () => {
    const { answer, tokens } = parseOutput(JSON.stringify({ is_error: false, result: "OK", stop_reason: "end_turn", usage }), "sonnet");
    expect(answer).toEqual({ text: "OK", cutOff: false });
    expect(tokens).toEqual({ input: 15, output: 4 });
  });

  it("prefers the structured answer, as JSON", () => {
    const { answer } = parseOutput(JSON.stringify({ result: "Here: {}", structured_output: { a: 1 } }), "sonnet");
    expect(answer.text).toBe('{"a":1}');
  });

  it("says when the answer was cut off", () => {
    expect(parseOutput(JSON.stringify({ result: "{", stop_reason: "max_tokens" }), "sonnet").answer.cutOff).toBe(true);
  });

  it("maps an API error by its status", () => {
    expect(() => parseOutput(JSON.stringify({ is_error: true, result: "There's an issue with the selected model", api_error_status: 404 }), "claude-nope")).toThrow(
      "The server doesn't have the model “claude-nope”",
    );
  });

  it("says when the CLI isn't signed in", () => {
    expect(() => parseOutput(JSON.stringify({ is_error: true, result: "Not logged in · Please run /login" }), "sonnet")).toThrow(/isn't signed in/);
  });

  it("refuses output that isn't the CLI's JSON", () => {
    expect(() => parseOutput("Hello", "sonnet")).toThrow(/expected shape/);
  });
});

describe("isClaudeCommand", () => {
  it.each(["claude", " claude ", "/Users/me/.local/bin/claude", "/Users/My Name/bin/claude", "C:\\Tools\\claude.exe", "claude.cmd"])("takes %j", (command) => {
    expect(isClaudeCommand(command)).toBe(true);
  });

  it.each(["", "sh", "/bin/sh", "claude-evil", "/tmp/claude/sh", "node"])("refuses %j", (command) => {
    expect(isClaudeCommand(command)).toBe(false);
  });
});

describe("ClaudeCliProvider", () => {
  let dir: string;
  let command: string;

  // A stand-in for the CLI: it answers with the structured output the schema asks for, and logs its prompt.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "dossier-claude-cli-"));
    command = join(dir, "claude");
    writeFileSync(
      command,
      `#!${process.execPath}
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const schema = args.includes("--json-schema");
  const model = args[args.indexOf("--model") + 1];
  if (model === "claude-nope") {
    console.log(JSON.stringify({ is_error: true, result: "There's an issue with the selected model", api_error_status: 404 }));
    process.exit(1);
  }
  console.log(JSON.stringify({ is_error: false, result: schema ? "" : "OK " + input, structured_output: schema ? { title: "Engineer", model } : undefined, stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 2 } }));
});
`,
    );
    chmodSync(command, 0o755);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("answers with validated JSON and records its tokens", async () => {
    const used: unknown[] = [];
    const provider = new ClaudeCliProvider(command, "sonnet", 10_000, (usage) => void used.push(usage));
    const answer = await provider.complete({
      task: "connection-check",
      system: "Read the posting.",
      messages: [{ role: "user", content: "A posting" }],
      schema: z.object({ title: z.string(), model: z.string() }),
    });
    expect(answer).toEqual({ title: "Engineer", model: "sonnet" });
    expect(used).toEqual([expect.objectContaining({ provider: "CLAUDE_CLI", model: "sonnet", input: 5, output: 2 })]);
  });

  it("answers with text", async () => {
    const provider = new ClaudeCliProvider(command, "haiku", 10_000);
    await expect(provider.complete({ task: "connection-check", system: "", messages: [{ role: "user", content: "Hi" }] })).resolves.toBe("OK Hi");
  });

  it("reads the error the CLI prints when it exits with one", async () => {
    await expect(new ClaudeCliProvider(command, "claude-nope", 10_000).test()).rejects.toMatchObject({ kind: "model" });
  });

  it("says when the command isn't there", async () => {
    const provider = new ClaudeCliProvider(join(dir, "missing", "claude"), "sonnet", 10_000);
    await expect(provider.test()).rejects.toMatchObject({ kind: "config", message: expect.stringContaining("wasn't found") });
  });

  it("offers the CLI's model names", async () => {
    await expect(new ClaudeCliProvider("claude", "sonnet", 10_000).listModels()).resolves.toEqual(expect.arrayContaining(["sonnet", "opus", "haiku"]));
  });
});
