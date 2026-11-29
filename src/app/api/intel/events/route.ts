import { route } from "@/lib/route";
import { intelEnabled } from "@/modules/intel/settings";
import { on } from "@/modules/intel/pipeline/events";

const HEARTBEAT_MS = 15_000;

/**
 * The pipeline's events as Server-Sent Events, for the module's screens to
 * refresh themselves: a job created, a match changed, a run finished. Only
 * the kind and ids go out, never a job's text.
 */
export const GET = route(async (request) => {
  if (!(await intelEnabled())) return new Response(null, { status: 404 });
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const heartbeat = setInterval(() => controller.enqueue(encoder.encode(": still here\n\n")), HEARTBEAT_MS);
      const unsubscribe = on("*", (event) => {
        if (closed) return;
        const { type, runId } = event;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, runId })}\n\n`));
      });
      stop = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        controller.close();
      };
      request.signal.addEventListener("abort", () => stop(), { once: true });
      controller.enqueue(encoder.encode(": ready\n\n"));
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
});
