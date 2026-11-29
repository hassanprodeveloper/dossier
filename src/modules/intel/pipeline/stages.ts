import "server-only";

// The stages that react to the pipeline's events are registered here, once.
// Each later slice adds its own: matching, research, gaps, aggregates, path.

let registered = false;

/** Subscribes the stages to the events; safe to call on every run. */
export function registerStages(): void {
  if (registered) return;
  registered = true;
}
