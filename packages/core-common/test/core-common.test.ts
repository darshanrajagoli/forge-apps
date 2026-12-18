import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreError } from "../src/core-error.js";
import { fixedClock } from "../src/clock.js";
import { canonicalJson } from "../src/canonical-json.js";
import { hmacHex, sha256Hex } from "../src/crypto.js";
import { log } from "../src/logger.js";
import { createQuota, forgeKv, memoryKv, withLock } from "../src/kv.js";
import { nodeJira, paginate } from "../src/jira-client.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("core-common", () => {
  it("sorts canonical JSON keys and rejects undefined and NaN", () => {
    expect(canonicalJson({ z: 2, a: { y: true, b: 1 } })).toBe('{"a":{"b":1,"y":true},"z":2}');
    expect(() => canonicalJson({ missing: undefined })).toThrow();
    expect(() => canonicalJson(Number.NaN)).toThrow();
  });

  it("implements the RFC 4231 case 2 HMAC vector and SHA-256", async () => {
    expect(hmacHex("Jefe", "what do ya want for nothing?")).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("redacts credentials, email, names and long bodies in JSON logs", () => {
    const output = vi.spyOn(console, "info").mockImplementation(() => undefined);
    log.info("issue from person@example.com", { token: "secret", displayName: "A Person", body: "private" });
    const line = String(output.mock.calls[0]?.[0]);
    expect(line).not.toContain("person@example.com");
    expect(line).not.toContain("secret");
    expect(line).not.toContain("private");
    expect(line).toContain("[REDACTED]");
  });

  it("runs a lock once, detects contention and releases its key", async () => {
    const kv = memoryKv();
    const nested = await withLock(kv, "same", 10_000, async () => withLock(kv, "same", 10_000, async () => 2));
    expect(nested.ok).toBe(true);
    if (nested.ok) expect(nested.value.ok).toBe(false);
    expect(await kv.get("same")).toBeUndefined();
  });

  it("enforces a daily quota and rolls over at UTC midnight", async () => {
    const kv = memoryKv();
    let clock = fixedClock("2026-11-18T23:59:00.000Z");
    const quota = createQuota(kv, { now: () => clock.now() });
    expect(await quota.take("write", { perDay: 1 })).toEqual({ ok: true, value: { left: 0 } });
    const denied = await quota.take("write", { perDay: 1 });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe("QUOTA_EXCEEDED");
    clock = fixedClock("2026-11-19T00:00:01.000Z");
    expect(await quota.take("write", { perDay: 1 })).toEqual({ ok: true, value: { left: 0 } });
  });

  it("retries 429 according to Retry-After and parses JSON", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response("", { status: 429, headers: { "retry-after": "0" } })
        : Response.json({ ok: true });
    }));
    const client = nodeJira({ site: "https://example.atlassian.net", email: "a@example.com", token: "token" });
    await expect(client.get<{ ok: boolean }>("/rest/api/3/myself")).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("follows one same-host redirect and rejects a second or foreign redirect", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response(null, { status: 302, headers: { location: "/rest/api/3/new?x=1" } })
        : Response.json({ ok: true });
    }));
    const client = nodeJira({ site: "https://example.atlassian.net", email: "a@example.com", token: "token" });
    await expect(client.get("/rest/api/3/old")).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);

    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302, headers: { location: "/again" } })));
    await expect(client.get("/start")).rejects.toMatchObject({ code: "JIRA_REDIRECT_LIMIT" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://evil.example/path" } })));
    await expect(client.get("/start")).rejects.toMatchObject({ code: "JIRA_FOREIGN_REDIRECT" });
  });

  it("maps 403 to a CoreError with scope guidance and basic auth", async () => {
    let authorization = "";
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      authorization = new Headers(init.headers).get("authorization") ?? "";
      return new Response("Forbidden", { status: 403 });
    }));
    const client = nodeJira({ site: "https://example.atlassian.net", email: "a@example.com", token: "secret" });
    await expect(client.get("/rest/api/3/issue/ABC-1")).rejects.toBeInstanceOf(CoreError);
    await expect(client.get("/rest/api/3/issue/ABC-1")).rejects.toMatchObject({ status: 403, hint: expect.stringContaining("check scopes") });
    expect(authorization).toMatch(/^Basic /);
  });

  it("paginates until isLast or nextPageToken completes", async () => {
    let page = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      page += 1;
      const token = new URL(url).searchParams.get("nextPageToken");
      return Response.json(page === 1 ? { values: [1], nextPageToken: "p2" } : { values: [2], isLast: true, token });
    }));
    const client = nodeJira({ site: "https://example.atlassian.net", email: "a@example.com", token: "secret" });
    await expect(paginate<number>(client, "/rest/api/3/search/jql")).resolves.toEqual([1, 2]);
    expect(page).toBe(2);
  });
});

function fakeKvs(total: number) {
  const keys = Array.from({ length: total }, (_, i) => `p:${String(i).padStart(4, "0")}`);
  const limits: number[] = [];
  const make = (start = 0, size = 10): Record<string, unknown> => ({
    where: () => make(start, size),
    limit: (n: number) => { if (n > 100) throw new Error("Limit for list query should be below 100"); limits.push(n); return make(start, n); },
    cursor: (c: string) => make(Number(c), size),
    getMany: async () => {
      const slice = keys.slice(start, start + size);
      const next = start + size;
      return { results: slice.map((key) => ({ key, value: key })), nextCursor: next < keys.length ? String(next) : undefined };
    },
  });
  return { kvs: { get: async () => undefined, set: async () => undefined, delete: async () => undefined, query: () => make() } as never, limits };
}

describe("forgeKv.list paging", () => {
  it("returns nothing for 0 entries", async () => {
    const { kvs } = fakeKvs(0);
    expect(await forgeKv(kvs).list("p:")).toEqual([]);
  });
  it("pages 250 entries in chunks of at most 100", async () => {
    const { kvs, limits } = fakeKvs(250);
    const out = await forgeKv(kvs).list("p:");
    expect(out).toHaveLength(250);
    expect(new Set(out.map((e) => e.key)).size).toBe(250);
    expect(limits).toEqual([100, 100, 100]);
  });
  it("honours a limit below the page size", async () => {
    const { kvs, limits } = fakeKvs(250);
    expect(await forgeKv(kvs).list("p:", 30)).toHaveLength(30);
    expect(limits).toEqual([30]);
  });
  it("stops at an explicit limit across pages", async () => {
    const { kvs } = fakeKvs(250);
    expect(await forgeKv(kvs).list("p:", 150)).toHaveLength(150);
  });
});
