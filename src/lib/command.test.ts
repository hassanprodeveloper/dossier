import { describe, expect, it } from "vitest";

import { CommandError, runCommand } from "./command";

const node = process.execPath;

describe("runCommand", () => {
  it("passes the input on standard input and gives the output", async () => {
    const out = await runCommand(node, ["-e", "process.stdin.pipe(process.stdout)"], "hello", { timeoutMs: 10_000 });
    expect(out).toBe("hello");
  });

  it("says when the command isn't there", async () => {
    const error = await runCommand("dossier-no-such-command", [], "", { timeoutMs: 10_000, notFoundHint: "Install it." }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ kind: "not-found", message: "The command “dossier-no-such-command” wasn't found. Install it." });
  });

  it("reports a failing exit with the last line of its errors", async () => {
    const error = await runCommand(node, ["-e", "console.error('first\\nlast'); process.exit(3)"], "", { timeoutMs: 10_000, label: "tool" }).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "failed", message: "The tool stopped with code 3. last" });
  });

  it("keeps what a failing command printed", async () => {
    const error = await runCommand(node, ["-e", "console.log('{\"is_error\":true}'); process.exit(1)"], "", { timeoutMs: 10_000 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "failed", output: '{"is_error":true}\n' });
  });

  it("stops a command that takes too long", async () => {
    const error = await runCommand(node, ["-e", "setTimeout(() => {}, 10_000)"], "", { timeoutMs: 200, label: "tool" }).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "timeout", message: "The tool took too long to answer." });
  });

  it("stops when cancelled", async () => {
    const controller = new AbortController();
    const pending = runCommand(node, ["-e", "setTimeout(() => {}, 10_000)"], "", { timeoutMs: 10_000, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: "cancelled" });
  });
});
