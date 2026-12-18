import { Buffer } from "node:buffer";
import { CoreError } from "./core-error.js";
import type { Clock } from "./clock.js";
import { systemClock } from "./clock.js";

export interface JiraOptions {
  query?: Record<string, string | number | boolean | readonly string[] | undefined>;
  body?: unknown;
  headers?: HeadersInit;
}

/** Jira REST client bound to one Forge or Basic-auth identity. */
export interface JiraClient {
  get<T>(path: string, opts?: JiraOptions): Promise<T>;
  post<T>(path: string, opts?: JiraOptions): Promise<T>;
  put<T>(path: string, opts?: JiraOptions): Promise<T>;
  delete<T>(path: string, opts?: JiraOptions): Promise<T>;
  raw(path: string, init: RequestInit): Promise<Response>;
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
const redirectCodes = new Set([301, 302, 307, 308]);

function appendQuery(url: URL, query?: JiraOptions["query"]): URL {
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, item);
    else url.searchParams.set(key, String(value));
  }
  return url;
}

function retryDelay(response: Response, attempt: number, clock: Clock): number {
  const header = response.headers.get("retry-after");
  if (header !== null) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const retryAt = globalThis.Date.parse(header);
    if (Number.isFinite(retryAt)) return Math.max(0, retryAt - clock.now().getTime());
  }
  return 250 * 2 ** attempt;
}

async function pause(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function coreError(response: Response, path: string): CoreError {
  const hint = response.status === 403 ? `${path}: check scopes / asApp permission` : undefined;
  return new CoreError({
    code: `JIRA_${response.status}`,
    message: `Jira request failed with HTTP ${response.status}`,
    retriable: response.status === 429 || response.status >= 500,
    ...(hint === undefined ? {} : { hint }),
    status: response.status,
  });
}

function makeClient(baseUrl: string, fetcher: Fetcher, clock: Clock = systemClock): JiraClient {
  const origin = new URL(baseUrl).origin;
  const request = async (path: string, init: RequestInit): Promise<Response> => {
    let url = new URL(path, `${origin}/`);
    if (url.origin !== origin) throw new CoreError({ code: "JIRA_FOREIGN_REDIRECT", message: "Jira request cannot leave its configured host" });
    let redirected = false;
    let attempt = 0;
    while (true) {
      let response: Response;
      try {
        response = await fetcher(url.toString(), { ...init, redirect: "manual" });
      } catch (error) {
        if (attempt >= 3) throw new CoreError({ code: "JIRA_NETWORK", message: error instanceof Error ? error.message : "Jira network error", retriable: true });
        await pause(250 * 2 ** attempt);
        attempt += 1;
        continue;
      }
      if (redirectCodes.has(response.status)) {
        if (redirected) throw new CoreError({ code: "JIRA_REDIRECT_LIMIT", message: "Jira returned a second redirect" });
        const location = response.headers.get("location");
        if (location === null) throw new CoreError({ code: "JIRA_REDIRECT_INVALID", message: "Jira redirect omitted Location" });
        const destination = new URL(location, url);
        if (destination.origin !== origin) throw new CoreError({ code: "JIRA_FOREIGN_REDIRECT", message: "Jira redirect points to another host" });
        url = destination;
        redirected = true;
        continue;
      }
      if (response.status === 429 || response.status >= 500) {
        if (attempt >= 3) return response;
        const delay = retryDelay(response, attempt, clock);
        await pause(delay);
        attempt += 1;
        continue;
      }
      return response;
    }
  };
  const raw = (path: string, init: RequestInit): Promise<Response> => request(path, init);
  const send = async <T>(method: string, path: string, opts?: JiraOptions): Promise<T> => {
    const url = appendQuery(new URL(path, `${origin}/`), opts?.query);
    const headers = new Headers(opts?.headers);
    let body: BodyInit | undefined;
    if (opts?.body !== undefined) {
      if (typeof opts.body === "string" || opts.body instanceof ArrayBuffer || ArrayBuffer.isView(opts.body)) body = opts.body as BodyInit;
      else {
        body = JSON.stringify(opts.body);
        if (!headers.has("content-type")) headers.set("content-type", "application/json");
      }
    }
    const response = await request(url.toString(), { method, headers, ...(body === undefined ? {} : { body }) });
    if (!response.ok) throw coreError(response, url.pathname);
    if (response.status === 204) return undefined as T;
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("json")) return await response.json() as T;
    const text = await response.text();
    if (text.length === 0) return undefined as T;
    try { return JSON.parse(text) as T; } catch { return text as T; }
  };
  return {
    get: <T>(path: string, opts?: JiraOptions) => send<T>("GET", path, opts),
    post: <T>(path: string, opts?: JiraOptions) => send<T>("POST", path, opts),
    put: <T>(path: string, opts?: JiraOptions) => send<T>("PUT", path, opts),
    delete: <T>(path: string, opts?: JiraOptions) => send<T>("DELETE", path, opts),
    raw,
  };
}

/** Create a Jira client using Atlassian Forge's app or current-user identity. */
export async function forgeJira(identity: "app" | "user"): Promise<JiraClient> {
  const api = await import("@forge/api");
  const client = identity === "app" ? api.asApp() : api.asUser();
  const base = "https://api.atlassian.com";
  const fetcher: Fetcher = async (url, init) => {
    const parsed = new URL(url);
    const forgeInit: import("@forge/api").RequestInit = {
      ...(init.method === undefined ? {} : { method: init.method }),
      ...(init.headers === undefined ? {} : { headers: Object.fromEntries(new Headers(init.headers)) }),
      redirect: "manual",
    };
    if (typeof init.body === "string" || init.body instanceof URLSearchParams || init.body instanceof ArrayBuffer) forgeInit.body = init.body;
    else if (init.body !== undefined && init.body !== null) throw new CoreError({ code: "JIRA_BODY_UNSUPPORTED", message: "Forge Jira requests support string, URLSearchParams, or ArrayBuffer bodies" });
    const forgeResponse = await client.requestJira(api.assumeTrustedRoute(`${parsed.pathname}${parsed.search}`), {
      ...forgeInit,
    });
    const body = forgeResponse.status === 204 || forgeResponse.status === 304 ? null : await forgeResponse.text();
    return new Response(body, { status: forgeResponse.status, statusText: forgeResponse.statusText, headers: Object.fromEntries((() => {
      const headers: [string, string][] = [];
      forgeResponse.headers.forEach((value, key) => headers.push([key, value]));
      return headers;
    })()) });
  };
  return makeClient(base, fetcher);
}

/** Create a Jira client for scripts using an Atlassian API token. */
export function nodeJira(o: { site: string; email: string; token: string }): JiraClient {
  const base = new URL(o.site).origin;
  const authorization = `Basic ${Buffer.from(`${o.email}:${o.token}`).toString("base64")}`;
  const fetcher: Fetcher = (url, init) => fetch(url, {
    ...init,
    headers: { ...Object.fromEntries(new Headers(init.headers)), authorization },
  });
  return makeClient(base, fetcher);
}

/** Read all pages using Jira's isLast or nextPageToken pagination fields. */
export async function paginate<T>(client: JiraClient, path: string, o: { query?: JiraOptions["query"]; maxPages?: number } = {}): Promise<T[]> {
  const output: T[] = [];
  const maxPages = o.maxPages ?? 100;
  let token: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const query = { ...o.query, ...(token === undefined ? {} : { nextPageToken: token }) };
    const result = await client.get<{ values?: T[]; issues?: T[]; isLast?: boolean; nextPageToken?: string }>(path, { query });
    output.push(...(result.values ?? result.issues ?? []));
    if (result.isLast === true || result.nextPageToken === undefined) return output;
    token = result.nextPageToken;
  }
  throw new CoreError({ code: "PAGINATION_LIMIT", message: `Jira pagination exceeded ${maxPages} pages` });
}
