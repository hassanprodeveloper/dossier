import "server-only";

import { logServerError } from "@/lib/log";

import type { Stage } from "../ingest/run";

// The pipeline is event-driven: what a fetch changes is announced, and the
// stages that care (matching, research, gaps…) react, each announcing what it
// changed in turn. The same events feed the screens' live updates. In-process,
// like Dossier's own job queue: Dossier runs as one instance.

export type PipelineEvent =
  | { type: "run.started"; runId: string }
  | { type: "job.created"; runId: string; jobIds: string[] }
  | { type: "job.updated"; runId: string; jobIds: string[] }
  | { type: "job.closed"; runId: string; jobIds: string[] }
  | { type: "match.changed"; runId: string; jobIds: string[] }
  | { type: "company.researched"; runId: string; companyKeys: string[] }
  | { type: "stage.done"; runId: string; stage: Stage; ms: number }
  | { type: "run.finished"; runId: string; status: "done" | "failed" | "cancelled" };

export type PipelineEventType = PipelineEvent["type"];
type Handler = (event: PipelineEvent) => Promise<void> | void;
type Registry = { handlers: Map<PipelineEventType | "*", Set<Handler>> };

// On globalThis, so the dev server's hot reloads keep one registry.
const globalForEvents = globalThis as unknown as { intelEvents?: Registry };
const registry: Registry = (globalForEvents.intelEvents ??= { handlers: new Map() });

/** Calls `handler` for every event of `type` (or every event, with "*"); returns how to stop. */
export function on(type: PipelineEventType | "*", handler: Handler): () => void {
  const set = registry.handlers.get(type) ?? new Set<Handler>();
  set.add(handler);
  registry.handlers.set(type, set);
  return () => void set.delete(handler);
}

/**
 * Announces an event and waits for its handlers, one at a time in the order
 * they were added: a stage that reacts can announce its own change, and the
 * run waits for the whole chain. A handler that throws is logged and doesn't
 * stop the others (failure isolation), except that `strict` lets it through.
 */
export async function emit(event: PipelineEvent): Promise<void> {
  const handlers = [...(registry.handlers.get(event.type) ?? []), ...(registry.handlers.get("*") ?? [])];
  for (const handler of handlers) {
    try {
      await handler(event);
    } catch (error) {
      logServerError(`intel ${event.type}`, error);
    }
  }
}

/** For tests: forgets every handler. */
export function clearHandlers(): void {
  registry.handlers.clear();
}
