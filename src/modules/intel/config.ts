import { z } from "zod";

// The job intelligence module's settings: one JSON value in Dossier's Setting
// table (key "intel.config"), so the module adds no columns anywhere. Client
// safe: the screens share these shapes.

/** Every language-model task the module runs, each of which can have its own backend. */
export const INTEL_TASKS = [
  { task: "smoke-test", label: "Test prompt", hint: "The settings page's check that a backend answers in the right shape" },
  { task: "site-learn", label: "Learning a site", hint: "Working out how to find jobs on a site you added" },
  { task: "site-extract", label: "Reading a site's jobs", hint: "Jobs read from a page a recipe can't parse" },
  { task: "employment-type", label: "Employment type", hint: "Full-time, part-time… when a posting doesn't say it plainly" },
  { task: "dedupe-tiebreak", label: "Same job?", hint: "Deciding two near-identical postings, only when the rules can't" },
  { task: "company-research", label: "Company research", hint: "A cited profile of each matched job's company" },
  { task: "learning-path", label: "Learning path", hint: "The order to learn skills in, from the pool's real demand" },
] as const;
export type IntelTask = (typeof INTEL_TASKS)[number]["task"];
export const INTEL_TASK_IDS = INTEL_TASKS.map((entry) => entry.task) as [IntelTask, ...IntelTask[]];

/** The language-model backends: Dossier's own AI provider, or the Claude Code CLI. */
export const BACKENDS = [
  { id: "dossier", label: "Dossier's AI provider", hint: "The model chosen in Settings → AI provider" },
  { id: "claude-cli", label: "Claude Code CLI", hint: "The `claude` command on this computer, with its own web search" },
] as const;
export const backendSchema = z.enum(["dossier", "claude-cli"]);
export type Backend = z.infer<typeof backendSchema>;

export const EMPLOYMENT_TYPES = ["full-time", "part-time", "contract", "internship", "unknown"] as const;
export const employmentTypeSchema = z.enum(EMPLOYMENT_TYPES);
export type EmploymentType = z.infer<typeof employmentTypeSchema>;

const searchSchema = z.object({
  keywords: z.string().trim().max(200),
  /** A city or region; empty for the whole country. */
  place: z.string().trim().max(200).default(""),
  country: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^([a-z]{2})?$/)
    .default(""),
  remoteOnly: z.boolean().default(false),
});

export const intelConfigSchema = z.object({
  /** The master switch: off, the module starts nothing and shows nothing. */
  enabled: z.boolean().default(false),
  /** Jobs scoring at least this are listed as matched. */
  threshold: z.number().int().min(0).max(100).default(100),
  /** The hours of the day (0–23) a fetch starts, in `timeZone`. */
  hours: z
    .array(z.number().int().min(0).max(23))
    .min(1)
    .max(6)
    .default([9, 21]),
  timeZone: z.string().min(1).default("Asia/Karachi"),
  /** The profile whose skills jobs are matched against; null for the first. */
  profileId: z.string().nullable().default(null),
  /** Days after which a job nobody lists any more is closed. */
  staleDays: z.number().int().min(1).max(365).default(30),
  /** What to search the portals for, on every fetch. */
  searches: z.array(searchSchema).max(10).default([]),
  /** Portals to leave out of the fetch (their Dossier ids), though they're switched on in Settings → Job search. */
  skipPortals: z.array(z.string()).default([]),
  filters: z
    .object({
      /** Remote jobs, from anywhere. */
      remote: z.boolean().default(true),
      /** On-site jobs only in these places (matched by name); none means no on-site job passes. */
      onsitePlaces: z.array(z.string().trim().min(1)).default(["Lahore"]),
      employmentTypes: z.array(employmentTypeSchema).default(["full-time", "part-time"]),
      /** Whether a job that doesn't say its employment type passes. */
      allowUnknownEmployment: z.boolean().default(true),
    })
    .default({ remote: true, onsitePlaces: ["Lahore"], employmentTypes: ["full-time", "part-time"], allowUnknownEmployment: true }),
  dedupe: z
    .object({
      /** Ask the language model about near-identical postings the rules can't decide. Off by default: a wrong merge hides a job. */
      llmTiebreak: z.boolean().default(false),
    })
    .default({ llmTiebreak: false }),
  backend: z
    .object({
      default: backendSchema.default("dossier"),
      /** A task's own backend, over the default. */
      perTask: z.record(z.string(), backendSchema).default({}),
    })
    .default({ default: "dossier", perTask: {} }),
  claudeCli: z
    .object({
      command: z.string().min(1).default("claude"),
      model: z.string().default(""),
      timeoutSeconds: z.number().int().min(10).max(1800).default(300),
    })
    .default({ command: "claude", model: "", timeoutSeconds: 300 }),
  browser: z
    .object({
      /** The OpenCLI command, used to read pages that need a real browser. */
      command: z.string().min(1).default("opencli"),
    })
    .default({ command: "opencli" }),
  limits: z
    .object({
      /** Requests to one source in a rolling 24 hours. */
      sourceRequestsPerDay: z.number().int().min(1).max(100).default(6),
      /** Language-model calls in one run, after which the run stops asking. */
      maxLlmCallsPerRun: z.number().int().min(0).max(1000).default(60),
      /** Tokens in one run, where the backend reports them. */
      maxTokensPerRun: z.number().int().min(0).max(5_000_000).default(400_000),
      /** Companies researched in one run. */
      maxResearchPerRun: z.number().int().min(0).max(50).default(5),
      /** Jobs scored in one run. */
      maxScoresPerRun: z.number().int().min(0).max(500).default(40),
    })
    .default({ sourceRequestsPerDay: 6, maxLlmCallsPerRun: 60, maxTokensPerRun: 400_000, maxResearchPerRun: 5, maxScoresPerRun: 40 }),
});
export type IntelConfig = z.output<typeof intelConfigSchema>;

/** The settings of a fresh install: everything off, the defaults the spec asked for. */
export const DEFAULT_CONFIG: IntelConfig = intelConfigSchema.parse({});

export const SETTING_KEY = "intel.config";

/** The backend a task uses: its own, or the default. */
export const backendFor = (config: Pick<IntelConfig, "backend">, task: IntelTask): Backend => config.backend.perTask[task] ?? config.backend.default;
