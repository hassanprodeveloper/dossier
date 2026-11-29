import "server-only";

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

import { LlmError } from "./llm/types";

/** Never more than this much of the CLI's output is kept in memory. */
const MAX_OUTPUT_BYTES = 8_000_000;

/** Runs `command` with `args`, the prompt on its standard input; gives its standard output. */
export function runCommand(command: string, args: string[], input: string, { timeoutMs, signal, label = "command" }: { timeoutMs: number; signal?: AbortSignal; label?: string }): Promise<string> {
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
      finish(() => reject(new LlmError(`The ${label} took too long to answer.`, "timeout")));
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
        finish(() => reject(new LlmError(`The ${label}'s answer was too large.`)));
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err = (err + chunk).slice(-2000)));
    child.on("error", (error: NodeJS.ErrnoException) =>
      finish(() =>
        reject(new LlmError(error.code === "ENOENT" ? `The command “${command}” wasn't found. Install it, or change its command in the module's settings.` : `The ${label} couldn't start.`)),
      ),
    );
    child.on("close", (code) =>
      finish(() => (code === 0 ? resolve(out) : reject(new LlmError(`The ${label} stopped with code ${code}.${err ? ` ${err.trim().split("\n").at(-1)}` : ""}`)))),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

