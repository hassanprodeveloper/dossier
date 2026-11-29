import "server-only";

import type { PortalOutcome } from "../ingest/portals";
import type { IntelConfig } from "../config";
import type { RawJob } from "../pool/group";

/** The sites the user added, as a source of listings; filled in by the site learner's slice. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function loadSiteSources(_config: IntelConfig, _signal?: AbortSignal): Promise<{ jobs: RawJob[]; outcomes: PortalOutcome[] }> {
  return { jobs: [], outcomes: [] };
}
