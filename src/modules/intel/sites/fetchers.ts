import "server-only";

import { z } from "zod";

import { runCommand } from "../exec";
import { getSitePage } from "@/lib/startups/http";
import { robotsAllowed } from "@/lib/startups/robots";
import { htmlToText } from "@/lib/startups/text";

import { isBlockedHost } from "./policy";

/** A page as read: its HTML when there is any (the structured strategies need it), and its text always. */
export type Page = { url: string; html: string | null; text: string };
/** `refused`: the site is one that forbids automated reading (a blocked host), as opposed to the page failing to load or robots.txt saying no. */
type Fetch = { ok: true; page: Page } | { ok: false; error: string; refused?: boolean };
export type Fetcher = (url: string, signal?: AbortSignal) => Promise<Fetch>;

/** The text of a page kept for a model to read. */
const MAX_TEXT = 40_000;

/** A pause between two requests to one site, so a run never hammers it. */
const POLITE_MS = 1000;
const lastRequest = new Map<string, number>();

async function politely(host: string, signal?: AbortSignal): Promise<void> {
  const wait = (lastRequest.get(host) ?? 0) + POLITE_MS - Date.now();
  lastRequest.set(host, Math.max(Date.now(), (lastRequest.get(host) ?? 0) + POLITE_MS));
  if (wait <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, wait);
    signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });
}

/** Whether a page may be read at all: not a blocked site, and not one whose robots.txt asks Dossier to stay away. */
async function allowed(url: string): Promise<{ error: string; refused: boolean } | null> {
  const host = new URL(url).hostname.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  // `refused` is only for a site that's known to forbid automated reading. A robots.txt that says no, or that couldn't be
  // read at all (a domain that doesn't exist looks exactly like that), is a page that can't be vouched for.
  if (isBlockedHost(host)) return { error: `${host} doesn't allow its pages to be read automatically.`, refused: true };
  if (!(await robotsAllowed(url))) return { error: `${host}'s robots.txt asks Dossier not to read this page, or couldn't be read.`, refused: false };
  return null;
}

/**
 * Plain HTTP, with the guards Dossier's own page fetching has (public
 * addresses only, time and size limits, redirects checked), its identifying
 * user agent and the site's robots.txt, one request a second per site.
 */
export const httpFetcher: Fetcher = async (url, signal) => {
  const refused = await allowed(url);
  if (refused) return { ok: false, ...refused };
  await politely(new URL(url).host, signal);
  const page = await getSitePage(url);
  if (!page.ok) return { ok: false, error: page.error };
  // A redirect may have led somewhere that isn't allowed.
  const landed = new URL(page.url).hostname;
  if (isBlockedHost(landed)) return { ok: false, error: `${landed} doesn't allow its pages to be read automatically.`, refused: true };
  return { ok: true, page: { url: page.url, html: page.html, text: htmlToText(page.html).slice(0, MAX_TEXT) } };
};

const envelope = z.object({ ok: z.boolean(), data: z.unknown().optional(), error: z.object({ message: z.string().optional() }).optional() });

/** The page's text out of what `opencli web read` printed: its JSON envelope's data, a text field of it, or plain text. */
export function textFromOpenCli(output: string): string | null {
  const trimmed = output.trim();
  if (!trimmed) return null;
  try {
    const parsed = envelope.parse(JSON.parse(trimmed));
    if (!parsed.ok) return null;
    const data = parsed.data;
    if (typeof data === "string") return data;
    if (data && typeof data === "object") {
      const record = data as Record<string, unknown>;
      for (const key of ["markdown", "content", "text", "body"]) if (typeof record[key] === "string") return record[key] as string;
      return JSON.stringify(data);
    }
    return null;
  } catch {
    // Not JSON: it's the page as text.
    return trimmed;
  }
}

/**
 * Reads a page in the user's own browser through OpenCLI
 * (https://github.com/jackwener/opencli), for sites that draw their jobs with
 * JavaScript. It gives the rendered page's text only, so only the model
 * strategy can use it. The same robots.txt and blocked-site rules apply.
 */
export const openCliFetcher =
  (command: string): Fetcher =>
  async (url, signal) => {
    const refused = await allowed(url);
    if (refused) return { ok: false, ...refused };
    await politely(new URL(url).host, signal);
    try {
      const output = await runCommand(command, ["web", "read", "--url", url, "--stdout", "true"], "", { timeoutMs: 90_000, signal, label: "OpenCLI command" });
      const text = textFromOpenCli(output);
      if (!text) return { ok: false, error: "OpenCLI returned no page. Is its browser extension connected? (opencli doctor)" };
      return { ok: true, page: { url, html: null, text: text.slice(0, MAX_TEXT) } };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, error: error instanceof Error ? error.message : "OpenCLI couldn't read the page." };
    }
  };
