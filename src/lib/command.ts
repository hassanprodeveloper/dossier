import "server-only";

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

/** Never more than this much of a command's output is kept in memory. */
const MAX_OUTPUT_BYTES = 8_000_000;

export type CommandFailure = "not-found" | "timeout" | "cancelled" | "failed";

/** Why a command didn't give its output, in words for the user. */
export class CommandError extends Error {
  override name = "CommandError";

  constructor(
    message: string,
    readonly kind: CommandFailure,
    /** What the command printed before it failed, for one that reports its errors there. */
    readonly output = "",
  ) {
    super(message);
  }
}

/**
 * Runs `command` with `args`, `input` on its standard input, and gives its
 * standard output. No shell: the arguments reach the command as they are.
 * It runs outside the project, so it reads none of its files.
 */
export function runCommand(
  command: string,
  args: string[],
  input: string,
  { timeoutMs, signal, label = "command", notFoundHint = "Install it, or change the command in Settings." }: { timeoutMs: number; signal?: AbortSignal; label?: string; notFoundHint?: string },
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CommandError("Cancelled.", "cancelled"));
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
      finish(() => reject(new CommandError(`The ${label} took too long to answer.`, "timeout")));
    }, timeoutMs);
    const onAbort = () => {
      stop();
      finish(() => reject(new CommandError("Cancelled.", "cancelled")));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
      if (out.length > MAX_OUTPUT_BYTES) {
        stop();
        finish(() => reject(new CommandError(`The ${label}'s answer was too large.`, "failed")));
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err = (err + chunk).slice(-2000)));
    child.on("error", (error: NodeJS.ErrnoException) =>
      finish(() =>
        reject(
          error.code === "ENOENT"
            ? new CommandError(`The command “${command}” wasn't found. ${notFoundHint}`, "not-found")
            : new CommandError(`The ${label} couldn't start.`, "failed"),
        ),
      ),
    );
    child.on("close", (code) =>
      finish(() =>
        code === 0 ? resolve(out) : reject(new CommandError(`The ${label} stopped with code ${code}.${err ? ` ${err.trim().split("\n").at(-1)}` : ""}`, "failed", out)),
      ),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
