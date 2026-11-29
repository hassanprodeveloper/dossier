import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { ClaudeCliProvider, parseCliOutput } from "./claude-cli";
import { LlmError } from "./types";

/** A stand-in for `claude`: answers as the script says, and records the arguments it got. */
function fakeCli(body: string): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "fake-claude-")), "claude");
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
  return file;
}
const config = (command: string, timeoutSeconds = 30) => ({ command, model: "", timeoutSeconds });
const schema = z.object({ ok: z.boolean(), n: z.number() });
const request = { task: "smoke-test" as const, prompt: "go", schema };

const reply = (value: unknown) => `process.stdin.resume();process.stdin.on("end",()=>console.log(${JSON.stringify(JSON.stringify(value))}));`;

describe("parseCliOutput", () => {
  it("reads the structured answer and adds up the tokens, cache included", () => {
    const { value, usage } = parseCliOutput(
      JSON.stringify({ structured_output: { ok: true, n: 1 }, usage: { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 }, modelUsage: { "claude-x": {} } }),
    );
    expect(value).toEqual({ ok: true, n: 1 });
    expect(usage).toEqual({ inputTokens: 17, outputTokens: 7, model: "claude-x" });
  });

  it("falls back to the JSON in the text result", () => {
    expect(parseCliOutput(JSON.stringify({ result: 'Sure: {"ok":true,"n":2}' })).value).toEqual({ ok: true, n: 2 });
  });

  it("says when the CLI reported an error, or sent something else", () => {
    expect(() => parseCliOutput(JSON.stringify({ is_error: true, result: "Not logged in" }))).toThrow(/Not logged in/);
    expect(() => parseCliOutput("not json")).toThrow(LlmError);
    expect(() => parseCliOutput(JSON.stringify({ result: "no json here" }))).toThrow(/wasn't JSON/);
  });
});

describe("the Claude Code CLI backend", () => {
  it("returns the validated answer and its usage", async () => {
    const cli = fakeCli(reply({ structured_output: { ok: true, n: 3 }, usage: { input_tokens: 4, output_tokens: 6 } }));
    const { data, usage } = await new ClaudeCliProvider(config(cli)).run(request);
    expect(data).toEqual({ ok: true, n: 3 });
    expect(usage).toMatchObject({ inputTokens: 4, outputTokens: 6 });
  });

  it("asks again once, told what was wrong, when the answer doesn't fit", async () => {
    const cli = fakeCli(`
      let input = "";
      process.stdin.on("data", (d) => (input += d)).on("end", () => {
        const fixed = input.includes("didn't match");
        console.log(JSON.stringify({ structured_output: fixed ? { ok: true, n: 9 } : { ok: "yes" } }));
      });`);
    expect((await new ClaudeCliProvider(config(cli)).run(request)).data).toEqual({ ok: true, n: 9 });
  });

  it("gives up with invalid-output after the second wrong answer", async () => {
    const cli = fakeCli(reply({ structured_output: { nope: 1 } }));
    await expect(new ClaudeCliProvider(config(cli)).run(request)).rejects.toMatchObject({ kind: "invalid-output" });
  });

  it("sends only the web tools when a request asks for the web, and none otherwise", async () => {
    const cli = fakeCli(`
      const args = process.argv.slice(2);
      process.stdin.resume();
      process.stdin.on("end", () => console.log(JSON.stringify({ structured_output: { ok: true, n: args.includes("WebSearch,WebFetch") ? 1 : 0 } })));`);
    const provider = new ClaudeCliProvider(config(cli));
    expect((await provider.run({ ...request, web: true })).data.n).toBe(1);
    expect((await provider.run(request)).data.n).toBe(0);
  });

  it("names a missing command, and stops one that takes too long or is cancelled", async () => {
    await expect(new ClaudeCliProvider(config("/nonexistent/claude")).run(request)).rejects.toThrow(/wasn't found/);
    const slow = fakeCli("setTimeout(() => {}, 60000);");
    await expect(new ClaudeCliProvider({ command: slow, model: "", timeoutSeconds: 1 } as never).run(request)).rejects.toMatchObject({ kind: "timeout" });
    const controller = new AbortController();
    const cancelled = new ClaudeCliProvider(config(slow)).run({ ...request, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expect(cancelled).rejects.toMatchObject({ kind: "cancelled" });
  });

  it("fails with the command's last error line when it exits non-zero", async () => {
    const cli = fakeCli(`console.error("boom: not logged in"); process.exit(2);`);
    await expect(new ClaudeCliProvider(config(cli)).run(request)).rejects.toThrow(/code 2.*not logged in/);
  });
});
