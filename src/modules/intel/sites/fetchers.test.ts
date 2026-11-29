import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const web = vi.hoisted(() => ({ robots: true, page: vi.fn(async (url: string) => ({ ok: true as const, html: `<html><body>${"hello ".repeat(100)}</body></html>`, url })) }));
vi.mock("@/lib/startups/robots", () => ({ robotsAllowed: async () => web.robots }));
vi.mock("@/lib/startups/http", () => ({ getSitePage: web.page }));

const { httpFetcher, openCliFetcher, textFromOpenCli } = await import("./fetchers");

function fakeCli(body: string): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "fake-opencli-")), "opencli");
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
  return file;
}

beforeEach(() => {
  web.robots = true;
  web.page.mockClear();
});

describe("reading OpenCLI's output", () => {
  it("takes the text from its JSON envelope, or the plain text", () => {
    expect(textFromOpenCli(JSON.stringify({ ok: true, data: "# Jobs" }))).toBe("# Jobs");
    expect(textFromOpenCli(JSON.stringify({ ok: true, data: { markdown: "# Jobs", title: "x" } }))).toBe("# Jobs");
    expect(textFromOpenCli("Just text")).toBe("Just text");
    expect(textFromOpenCli(JSON.stringify({ ok: false, error: { message: "no" } }))).toBeNull();
    expect(textFromOpenCli("  ")).toBeNull();
  });
});

describe("the HTTP fetcher", () => {
  it("reads an allowed page through Dossier's guarded fetch", async () => {
    const result = await httpFetcher("https://careers.example.com/jobs");
    expect(result).toMatchObject({ ok: true, page: { url: "https://careers.example.com/jobs" } });
    expect(web.page).toHaveBeenCalledOnce();
  });

  it("refuses a page a redirect led to a blocked site", async () => {
    web.page.mockResolvedValueOnce({ ok: true as const, html: "<html></html>", url: "https://www.linkedin.com/jobs" });
    expect(await httpFetcher("https://short.example.com/go")).toMatchObject({ ok: false, refused: true });
  });

  it("never asks a blocked site, or one whose robots.txt says no", async () => {
    expect(await httpFetcher("https://www.linkedin.com/jobs")).toMatchObject({ ok: false, refused: true, error: expect.stringContaining("doesn't allow") });
    web.robots = false;
    // Not "refused": a robots.txt that says no, or can't be read, only means the page can't be vouched for.
    const noRobots = await httpFetcher("https://other.example.com/jobs");
    expect(noRobots).toMatchObject({ ok: false, error: expect.stringContaining("robots.txt") });
    expect((noRobots as { refused?: boolean }).refused).toBe(false);
    expect(web.page).not.toHaveBeenCalled();
  });
});

describe("the OpenCLI fetcher", () => {
  it("runs `opencli web read` and gives the page's text only", async () => {
    const cli = fakeCli(`
      const args = process.argv.slice(2).join(" ");
      console.log(JSON.stringify({ ok: true, data: { markdown: "ARGS:" + args } }));`);
    const result = await openCliFetcher(cli)("https://careers.example.com/jobs");
    expect(result).toMatchObject({ ok: true, page: { html: null, text: "ARGS:web read --url https://careers.example.com/jobs --stdout true" } });
  });

  it("says when OpenCLI isn't installed or returns nothing, and obeys robots.txt", async () => {
    expect(await openCliFetcher("/nonexistent/opencli")("https://careers.example.com/jobs")).toMatchObject({ ok: false, error: expect.stringContaining("wasn't found") });
    const empty = fakeCli(`console.log("")`);
    expect(await openCliFetcher(empty)("https://careers.example.com/jobs")).toMatchObject({ ok: false, error: expect.stringContaining("no page") });
    web.robots = false;
    expect(await openCliFetcher(empty)("https://careers.example.com/jobs")).toMatchObject({ ok: false, error: expect.stringContaining("robots.txt") });
  });
});
