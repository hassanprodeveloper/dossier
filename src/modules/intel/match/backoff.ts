const MINUTE = 60_000;
/** The first wait after a failed scoring; each failure in a row doubles it, up to a day. */
const FIRST_WAIT_MS = 30 * MINUTE;
const LONGEST_WAIT_MS = 24 * 60 * MINUTE;

/** How long to leave a job alone after it has failed to score `failures` times in a row. */
export const waitAfter = (failures: number): number => Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.max(0, failures - 1));

/**
 * Whether a job that failed to score should be left alone for now: it failed
 * on this very text, and not long enough ago. A job whose text has changed
 * since gets a fresh chance at once.
 */
export function inBackoff(match: { failures: number; failedAt: Date | null; failedHash: string } | undefined, hash: string, now: Date): boolean {
  if (!match || match.failures === 0 || !match.failedAt || match.failedHash !== hash) return false;
  return now.getTime() - match.failedAt.getTime() < waitAfter(match.failures);
}
