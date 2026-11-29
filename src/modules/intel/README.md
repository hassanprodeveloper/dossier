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

### What the module writes in Dossier's own tables, while it's on

- **Nothing in the library, searches or Positions.** Portals are asked through Dossier's source engine (`askSource`), read-only; the module keeps its own copy of every listing (`IntelJobPosting`). So the job agent's and Positions' screens, counts and "found by" labels are as they were. A job reaches Positions only when you press **Save to Positions**, which calls Dossier's own save.
- Settings and bookkeeping in the `Setting` table: `intel.config`, `intel.profileFingerprint:<profile id>`, `intel.snapshotProfile`.
- Calls through the Dossier backend are counted on the Usage screen under "Reading postings" (a module can't add a task label there).
- Its own run logs and call logs are removed after 90 days.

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

Each stage handles only the ids an event names. Besides the jobs a fetch changed, each run also matches the open jobs that are still unmatched (a run's allowance of scores ran out, a one-off failure; a job that keeps failing waits 30 minutes, then longer each time up to a day, and a run stops after three failures in a row), stale (their text, the profile's skills or levels, or your filters changed) and re-lists by the threshold, so nothing waits for its text to change. Companies of listed matches whose profile is missing or 30 days old are researched on every run, within the run's allowance. Events are in-process (`pipeline/events.ts`) and also stream to the screens (`/api/intel/events`) so they refresh themselves.

## Language-model backends

`LLMProvider.run({ prompt, schema })` returns validated JSON (one retry on a wrong shape). Backends: Dossier's own provider, and the Claude Code CLI (`claude -p`, which can also search the web for company research). Each task can use its own backend. Every call is logged (`IntelLlmCall`) and a run keeps to its call and token limits (tokens are the backend's own count for the Claude CLI, and an estimate of four characters a token for Dossier's provider, which doesn't report them).

Matching uses Dossier's scoring model (Settings → Scoring), not these backends.

## Sites you add

Add a page that lists jobs (Intelligence → Sites). The learner reads it, uses its schema.org `JobPosting` data when it has any, otherwise asks the model for CSS selectors, **runs them on the page to prove they find jobs** (feeding failures back, up to three tries), and as a last resort has the model read the page's text. The result is a *recipe*: data (URLs, selectors, a link pattern), never code.

- A recipe holds data only: its link pattern is literal text with `*` wildcards (never a regular expression), and the addresses it lists must be the page's own site or links shown in it.
- Pages are fetched with Dossier's guarded fetcher (public addresses only), its identifying user agent, the site's robots.txt, and one request a second.
- LinkedIn, Indeed, Glassdoor and a few others are refused: their terms forbid automated reading. Use a portal with a licensed API for those.
- OpenCLI (https://github.com/jackwener/opencli) is used, if installed, to read pages that JavaScript draws; it yields the page's text, so only the model strategy can use it. The same robots.txt and blocked-site rules apply. (Not tested against a real OpenCLI install.)
- A site that finds no jobs twice in a row is marked "needs attention"; learn it again from its card.

## Not covered

- The module's tables are not part of Dossier's export/import or "Delete everything". Rows for a deleted profile are removed on the next run.
- Company research needs a backend that can search the web (the Claude Code CLI). Every fact must carry a source: each cited page is opened (under robots.txt) and must contain the company's whole name; a source that fails to load (a 404 is what an invented link looks like) or doesn't name the company is dropped, and a fact left with no source is shown as unknown. Only a page Dossier itself refused to open (a blocked site, robots.txt) stays, marked "not checked".
- Learning-path resource links are kept only if the page can be opened; what a step unlocks is counted from the pool, never taken from the model.
