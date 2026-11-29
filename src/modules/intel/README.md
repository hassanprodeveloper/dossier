# Job intelligence module

An optional module that fetches jobs twice a day from the job portals Dossier already has and from sites you add, puts them in one deduplicated pool, matches them against a profile's skills, researches the matched jobs' companies, ranks the skills you lack, and writes a learning path from that real demand.

It is **off by default** (Intelligence → Settings → *Switch on job intelligence*). While it's off nothing runs and the sidebar link is hidden.

## How it stays apart from Dossier

- Code is in `src/modules/intel`, screens in `src/app/(app)/intel`, one API route in `src/app/api/intel/events`.
- Its tables are all `Intel*`; none has a relation to a Dossier table (profiles and postings are kept as plain ids), so Dossier's own models are unchanged.
- It **calls** Dossier's code and doesn't change it: the AI provider, the scoring engine (`loadPostingScorer`), the portal engine (`runPortals`), the dedupe rules (`sameJob`), the guarded page fetcher and robots.txt reader, the background-job runner, `action()` and `route()`.
- Settings are one JSON value in the `Setting` table (`intel.config`).

### The places outside the module that were touched (all additions)

| File | What was added |
|---|---|
| `prisma/schema.prisma`, `prisma/sqlite/schema.prisma`, `prisma/migrations/…_intel_module`, `prisma/sqlite/migrations/…_intel_module` | the `Intel*` models |
| `src/lib/jobs/definitions.ts` | `import "@/modules/intel/jobs"` so its background jobs are known |
| `src/instrumentation.ts` | starts the module's timer (a no-op while it's off) |
| `src/app/(app)/layout.tsx`, `sidebar.tsx`, `nav-links.tsx` | an optional `extraLinks` prop that shows the module's sidebar link |

## The pipeline

```
timer (09:00 / 21:00 Asia/Karachi) or "Fetch now"
  → ingest   portals (runPortals) + added sites → pool (deduplicated, idempotent); stale jobs closed
  → job.created | job.updated → match (filters, then Dossier's scoring) → match.changed
        → research (companies, cited and checked sources)   → company.researched
        → aggregate (weekly snapshots, gap ranking)          → aggregates.changed
              → path (only when the top five gaps change)    → path.generated
  → job.closed → aggregate
```

Each stage handles only the ids an event names. Events are in-process (`pipeline/events.ts`) and also stream to the screens (`/api/intel/events`) so they refresh themselves.

## Language-model backends

`LLMProvider.run({ prompt, schema })` returns validated JSON (one retry on a wrong shape). Backends: Dossier's own provider, and the Claude Code CLI (`claude -p`, which can also search the web for company research). Each task can use its own backend. Every call is logged (`IntelLlmCall`) and a run keeps to its call and token limits.

Matching uses Dossier's scoring model (Settings → Scoring), not these backends.

## Sites you add

Add a page that lists jobs (Intelligence → Sites). The learner reads it, uses its schema.org `JobPosting` data when it has any, otherwise asks the model for CSS selectors, **runs them on the page to prove they find jobs** (feeding failures back, up to three tries), and as a last resort has the model read the page's text. The result is a *recipe*: data (URLs, selectors, a link pattern), never code.

- Pages are fetched with Dossier's guarded fetcher (public addresses only), its identifying user agent, the site's robots.txt, and one request a second.
- LinkedIn, Indeed, Glassdoor and a few others are refused: their terms forbid automated reading. Use a portal with a licensed API for those.
- OpenCLI (https://github.com/jackwener/opencli) is used, if installed, to read pages that JavaScript draws; it yields the page's text, so only the model strategy can use it. The same robots.txt and blocked-site rules apply. (Not tested against a real OpenCLI install.)
- A site that finds no jobs twice in a row is marked "needs attention"; learn it again from its card.

## Not covered

- The module's tables are not part of Dossier's export/import or "Delete everything". Rows for a deleted profile are removed on the next run.
- Company research needs a backend that can search the web (the Claude Code CLI).
