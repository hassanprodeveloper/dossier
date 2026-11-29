"use client";

import { useState, useTransition } from "react";

import { toast, toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { BACKENDS, EMPLOYMENT_TYPES, INTEL_TASKS, type Backend, type IntelConfig } from "@/modules/intel/config";

import { saveSettings, testBackend } from "../actions";

type Profile = { id: string; name: string };
type TestResult = { backend: Backend; text: string; ok: boolean };

const list = (value: string) =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

/** The module's settings: the switch, schedule, filters, backends and limits. */
export function SettingsForm({ initial, profiles }: { initial: IntelConfig; profiles: Profile[] }) {
  const [config, setConfig] = useState(initial);
  const [pending, start] = useTransition();
  const [tests, setTests] = useState<TestResult[]>([]);
  const patch = (changes: Partial<IntelConfig>) => setConfig((current) => ({ ...current, ...changes }));

  const save = () =>
    start(async () => {
      toastResult(await saveSettings(config));
    });
  const test = (backend: Backend) =>
    start(async () => {
      const result = await testBackend({ backend });
      if (!result.ok) return setTests((all) => [{ backend, text: result.error, ok: false }, ...all].slice(0, 4));
      const { data, seconds } = result.data;
      setTests((all) => [{ backend, text: `${JSON.stringify(data)} in ${seconds} s`, ok: true }, ...all].slice(0, 4));
      toast("The backend answered in the right shape.");
    });

  return (
    <div className="flex max-w-[760px] flex-col gap-6 px-10 pb-[72px]">
      <Card className="flex flex-col gap-4">
        <Toggle
          label="Switch on job intelligence"
          description="Off, nothing runs and the sidebar link is hidden. Dossier works as it did."
          checked={config.enabled}
          onCheckedChange={(enabled) => patch({ enabled })}
        />
      </Card>

      <Card className="flex flex-col gap-4">
        <h2 className="text-lead font-medium">Schedule</h2>
        <Input
          label="Fetch at these hours"
          hint="Hours of the day, 0–23, comma-separated. The default is 9 and 21."
          value={config.hours.join(", ")}
          onChange={(event) => patch({ hours: list(event.target.value).map(Number).filter((n) => Number.isInteger(n)) })}
        />
        <Input label="Time zone" hint="An IANA name, e.g. Asia/Karachi." value={config.timeZone} onChange={(event) => patch({ timeZone: event.target.value })} />
        <Input
          label="Close a job unseen for (days)"
          type="number"
          min={1}
          value={config.staleDays}
          onChange={(event) => patch({ staleDays: Number(event.target.value) })}
        />
      </Card>

      <Card className="flex flex-col gap-4">
        <h2 className="text-lead font-medium">Matching</h2>
        <Select label="Match against the skills of" value={config.profileId ?? ""} onChange={(event) => patch({ profileId: event.target.value || null })}>
          <option value="">The first profile</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </Select>
        <Input
          label="List jobs scoring at least"
          type="number"
          min={0}
          max={100}
          hint="Dossier's score is strict: one missing must-have caps a job at 69, so 100 lists only perfect fits. Lower it to see more."
          value={config.threshold}
          onChange={(event) => patch({ threshold: Number(event.target.value) })}
        />
        <Toggle label="Remote jobs, from anywhere" checked={config.filters.remote} onCheckedChange={(remote) => patch({ filters: { ...config.filters, remote } })} />
        <Input
          label="On-site jobs only in"
          hint="Places, comma-separated. Leave empty to drop on-site jobs."
          value={config.filters.onsitePlaces.join(", ")}
          onChange={(event) => patch({ filters: { ...config.filters, onsitePlaces: list(event.target.value) } })}
        />
        <fieldset className="flex flex-wrap gap-4">
          <legend className="mb-1 text-field">Employment</legend>
          {EMPLOYMENT_TYPES.filter((type) => type !== "unknown").map((type) => (
            <label key={type} className="flex items-center gap-2 text-field">
              <input
                type="checkbox"
                checked={config.filters.employmentTypes.includes(type)}
                onChange={(event) =>
                  patch({ filters: { ...config.filters, employmentTypes: event.target.checked ? [...config.filters.employmentTypes, type] : config.filters.employmentTypes.filter((t) => t !== type) } })
                }
              />
              {type}
            </label>
          ))}
        </fieldset>
        <Toggle
          label="Keep jobs that don't say their employment type"
          checked={config.filters.allowUnknownEmployment}
          onCheckedChange={(allowUnknownEmployment) => patch({ filters: { ...config.filters, allowUnknownEmployment } })}
        />
      </Card>

      <Card className="flex flex-col gap-4">
        <h2 className="text-lead font-medium">What to search for</h2>
        <p className="text-meta text-muted">Each search runs on every fetch, on the portals switched on in Settings → Job search.</p>
        {config.searches.map((search, index) => (
          <div key={index} className="grid grid-cols-[1fr_1fr_80px_auto_auto] items-end gap-2">
            <Input aria-label="Keywords" placeholder="Keywords" value={search.keywords} onChange={(event) => patch({ searches: config.searches.map((s, i) => (i === index ? { ...s, keywords: event.target.value } : s)) })} />
            <Input aria-label="Place" placeholder="Place (optional)" value={search.place} onChange={(event) => patch({ searches: config.searches.map((s, i) => (i === index ? { ...s, place: event.target.value } : s)) })} />
            <Input aria-label="Country" placeholder="pk" maxLength={2} value={search.country} onChange={(event) => patch({ searches: config.searches.map((s, i) => (i === index ? { ...s, country: event.target.value.toLowerCase() } : s)) })} />
            <label className="flex h-10 items-center gap-1.5 text-meta">
              <input type="checkbox" checked={search.remoteOnly} onChange={(event) => patch({ searches: config.searches.map((s, i) => (i === index ? { ...s, remoteOnly: event.target.checked } : s)) })} />
              Remote
            </label>
            <Button variant="text" onClick={() => patch({ searches: config.searches.filter((_, i) => i !== index) })}>
              Remove
            </Button>
          </div>
        ))}
        {config.searches.length < 10 && (
          <Button variant="secondary" size="sm" className="self-start" onClick={() => patch({ searches: [...config.searches, { keywords: "", place: "", country: "", remoteOnly: false }] })}>
            Add a search
          </Button>
        )}
      </Card>

      <Card className="flex flex-col gap-4">
        <h2 className="text-lead font-medium">Language-model backends</h2>
        <Select
          label="Default backend"
          value={config.backend.default}
          onChange={(event) => patch({ backend: { ...config.backend, default: event.target.value as Backend } })}
        >
          {BACKENDS.map((backend) => (
            <option key={backend.id} value={backend.id}>
              {backend.label}
            </option>
          ))}
        </Select>
        {INTEL_TASKS.filter((task) => task.task !== "smoke-test").map((task) => (
          <Select
            key={task.task}
            label={task.label}
            hint={task.hint}
            value={config.backend.perTask[task.task] ?? ""}
            onChange={(event) => {
              const perTask = { ...config.backend.perTask };
              if (event.target.value) perTask[task.task] = event.target.value as Backend;
              else delete perTask[task.task];
              patch({ backend: { ...config.backend, perTask } });
            }}
          >
            <option value="">Use the default</option>
            {BACKENDS.map((backend) => (
              <option key={backend.id} value={backend.id}>
                {backend.label}
              </option>
            ))}
          </Select>
        ))}
        <Input label="Claude Code command" hint="Needs `claude` installed and signed in on this computer. It can search the web, which company research uses." value={config.claudeCli.command} onChange={(event) => patch({ claudeCli: { ...config.claudeCli, command: event.target.value } })} />
        <Input label="Claude model (optional)" value={config.claudeCli.model} onChange={(event) => patch({ claudeCli: { ...config.claudeCli, model: event.target.value } })} />
        <Input label="OpenCLI command" hint="Reads pages that need a real browser when you add a site. Needs OpenCLI and its Chrome extension." value={config.browser.command} onChange={(event) => patch({ browser: { command: event.target.value } })} />
        <div className="flex flex-wrap items-center gap-2">
          {BACKENDS.map((backend) => (
            <Button key={backend.id} variant="secondary" size="sm" disabled={pending} onClick={() => test(backend.id)}>
              Test {backend.label}
            </Button>
          ))}
        </div>
        {tests.length > 0 && (
          <ul className="flex flex-col gap-1 text-meta" aria-live="polite">
            {tests.map((result, index) => (
              <li key={index} className={result.ok ? "text-muted" : "text-error-strong"}>
                <strong>{BACKENDS.find((b) => b.id === result.backend)?.label}:</strong> {result.text}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex flex-col gap-4">
        <h2 className="text-lead font-medium">Limits</h2>
        <Input label="Requests to one source per 24 hours" type="number" min={1} value={config.limits.sourceRequestsPerDay} onChange={(event) => patch({ limits: { ...config.limits, sourceRequestsPerDay: Number(event.target.value) } })} />
        <Input label="Language-model calls per run" type="number" min={0} value={config.limits.maxLlmCallsPerRun} onChange={(event) => patch({ limits: { ...config.limits, maxLlmCallsPerRun: Number(event.target.value) } })} />
        <Input label="Tokens per run" hint="Counted where the backend reports them." type="number" min={0} value={config.limits.maxTokensPerRun} onChange={(event) => patch({ limits: { ...config.limits, maxTokensPerRun: Number(event.target.value) } })} />
        <Input label="Jobs scored per run" type="number" min={0} value={config.limits.maxScoresPerRun} onChange={(event) => patch({ limits: { ...config.limits, maxScoresPerRun: Number(event.target.value) } })} />
        <Input label="Companies researched per run" type="number" min={0} value={config.limits.maxResearchPerRun} onChange={(event) => patch({ limits: { ...config.limits, maxResearchPerRun: Number(event.target.value) } })} />
      </Card>

      <div>
        <Button variant="primary" disabled={pending} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}
