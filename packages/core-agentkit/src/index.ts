import type { JiraClient } from "@forge-core/core-common";
import { CoreError } from "@forge-core/core-common";

export type InputType = "string" | "integer" | "number" | "boolean";
export interface InputProp { type: InputType; title: string; description: string; required?: boolean; enum?: string[]; pattern?: string; min?: number; max?: number; maxLength?: number; trim?: true }
export interface InputSchema { [key: string]: InputProp }
export interface ValidationIssue { key: string; code: "REQUIRED" | "TYPE" | "ENUM" | "RANGE" | "PATTERN" | "UNKNOWN_KEY"; message: string }
export interface InputValidator<T> { schema: InputSchema; validate(raw: unknown): { ok: true; value: T } | { ok: false; error: ValidationIssue[] } }
const forbidden = new Set(["accountId", "userId", "cloudId", "email"]);

/** Defines a Rovo-compatible input schema and rejects identity fields. */
export function defineInput<T>(schema: InputSchema): InputValidator<T> {
  for (const [key, prop] of Object.entries(schema)) {
    if (forbidden.has(key)) throw new CoreError("FORBIDDEN_INPUT", `Input ${key} is reserved for caller identity`);
    if (!prop.title?.trim() || !prop.description?.trim()) throw new CoreError("INVALID_INPUT_SCHEMA", `${key} requires title and description`);
    if (!["string", "integer", "number", "boolean"].includes(prop.type)) throw new CoreError("INVALID_INPUT_SCHEMA", `${key} has unsupported type`);
  }
  return { schema, validate: (raw) => validateInput<T>({ schema } as InputValidator<T>, raw) };
}

/** Validates and safely coerces a flat action input. */
export function validateInput<T>(validator: InputValidator<T>, raw: unknown, opts: { strict?: boolean } = {}): { ok: true; value: T } | { ok: false; error: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  if (opts.strict) for (const key of Object.keys(input)) if (!(key in validator.schema)) issues.push({ key, code: "UNKNOWN_KEY", message: `Unknown input: ${key}` });
  const output: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(validator.schema)) {
    let value = input[key];
    if (value === undefined || value === null || value === "") { if (prop.required) issues.push({ key, code: "REQUIRED", message: `${key} is required` }); continue; }
    if (prop.type === "boolean" && typeof value === "string" && ["true", "false"].includes(value.toLowerCase())) value = value.toLowerCase() === "true";
    if ((prop.type === "number" || prop.type === "integer") && typeof value === "string" && value.trim() !== "") value = Number(value);
    if (prop.type === "string" && typeof value === "string" && prop.trim) value = value.trim();
    const validType = prop.type === "string" ? typeof value === "string" : prop.type === "boolean" ? typeof value === "boolean" : typeof value === "number" && Number.isFinite(value) && (prop.type !== "integer" || Number.isInteger(value));
    if (!validType) { issues.push({ key, code: "TYPE", message: `${key} must be ${prop.type}` }); continue; }
    if (prop.enum && (typeof value !== "string" || !prop.enum.includes(value))) issues.push({ key, code: "ENUM", message: `${key} is not an allowed value` });
    if (typeof value === "string" && prop.pattern && !new RegExp(prop.pattern).test(value)) issues.push({ key, code: "PATTERN", message: `${key} has an invalid format` });
    if (typeof value === "string" && prop.maxLength !== undefined && value.length > prop.maxLength) issues.push({ key, code: "RANGE", message: `${key} is too long` });
    if (typeof value === "number" && ((prop.min !== undefined && value < prop.min) || (prop.max !== undefined && value > prop.max))) issues.push({ key, code: "RANGE", message: `${key} is out of range` });
    output[key] = value;
  }
  return issues.length ? { ok: false, error: issues } : { ok: true, value: output as T };
}

export interface Caller { accountId: string; cloudId: string; moduleKey?: string; issueKey?: string; projectKey?: string }
/** Re-derives caller identity only from trusted Forge context fields. */
export function callerFrom(fnContext: unknown, payloadContext?: unknown): Caller {
  const ctx = (fnContext && typeof fnContext === "object" ? fnContext : {}) as Record<string, unknown>;
  const extension = (ctx.extension && typeof ctx.extension === "object" ? ctx.extension : {}) as Record<string, unknown>;
  const principal = (ctx.principal && typeof ctx.principal === "object" ? ctx.principal : {}) as Record<string, unknown>;
  const payload = (payloadContext && typeof payloadContext === "object" ? payloadContext : {}) as Record<string, unknown>;
  const accountId = String(principal.accountId ?? ctx.accountId ?? "");
  const cloudId = String(ctx.cloudId ?? "");
  if (!accountId || !cloudId) throw new CoreError("CALLER_CONTEXT_MISSING", "Forge caller context is missing");
  const result: Caller = { accountId, cloudId };
  for (const [key, value] of [["moduleKey", extension.moduleKey], ["issueKey", payload.issueKey ?? extension.issueKey], ["projectKey", payload.projectKey ?? extension.projectKey]] as const) if (typeof value === "string") Object.assign(result, { [key]: value });
  return result;
}

/** Resolves a Jira issue after validating the key and applying trusted context precedence. */
export async function resolveIssue(jira: JiraClient, raw: { issueKey?: string; issueId?: string }, o: { payloadContext?: unknown; mustBeInProject?: string; contextWins?: boolean } = {}): Promise<{ ok: true; value: { id: string; key: string; projectKey: string; overridden?: boolean } } | { ok: false; error: CoreError }> {
  const payload = (o.payloadContext && typeof o.payloadContext === "object" ? o.payloadContext : {}) as Record<string, unknown>;
  const contextKey = typeof payload.issueKey === "string" ? payload.issueKey : undefined;
  const issueKey = o.contextWins !== false && contextKey ? contextKey : raw.issueKey;
  if (!issueKey || !/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) return { ok: false, error: new CoreError("NOT_FOUND_OR_FORBIDDEN", "Issue not found or access denied") };
  try {
    const issue = await jira.get<{ id: string; key: string; fields: { project: { key: string } } }>(`/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=project`);
    if (o.mustBeInProject && issue.fields.project.key !== o.mustBeInProject) throw new Error("project mismatch");
    return { ok: true, value: { id: issue.id, key: issue.key, projectKey: issue.fields.project.key, ...(contextKey && contextKey !== raw.issueKey ? { overridden: true } : {}) } };
  } catch { return { ok: false, error: new CoreError("NOT_FOUND_OR_FORBIDDEN", "Issue not found or access denied") }; }
}

/** Restricts a value to an explicit shortlist. */
export function allowedValue(allowed: Iterable<string>, label: string): (x: string) => { ok: true; value: string } | { ok: false; error: CoreError } {
  const values = new Set(allowed);
  return (x) => values.has(x) ? { ok: true, value: x } : { ok: false, error: new CoreError("NOT_ALLOWED", `${label} is not in the allowed shortlist`) };
}

export interface ReadOpts { maxChars?: number; maxBytes?: number; deadlineMs?: number; concurrency?: number; comments?: number }
export interface EvidenceItem { key: string; source: string; text: string; meta?: Record<string, string | number | boolean> }
export interface AgentPack { items: EvidenceItem[]; truncated: boolean; dropped: string[]; reason?: "chars" | "bytes" | "deadline"; bytes: number; elapsedMs: number }
function packBytes(items: EvidenceItem[]): number { return new TextEncoder().encode(JSON.stringify(items)).length; }
/** Trims evidence at item boundaries to configured character and byte caps. */
export function packItems(items: EvidenceItem[], o: ReadOpts & { priority?: (i: EvidenceItem) => number } = {}): AgentPack {
  const started = performance.now(); const sorted = [...items].sort((a,b) => (o.priority?.(b) ?? 0) - (o.priority?.(a) ?? 0));
  const kept: EvidenceItem[] = []; const dropped: string[] = []; let chars = 0; let reason: AgentPack["reason"];
  for (const item of sorted) {
    const candidate = [...kept, item]; const nextChars = chars + item.text.length; const bytes = packBytes(candidate);
    if (nextChars > (o.maxChars ?? 60000)) { dropped.push(item.key); reason ??= "chars"; continue; }
    if (bytes > (o.maxBytes ?? 1_000_000)) { dropped.push(item.key); reason ??= "bytes"; continue; }
    kept.push(item); chars = nextChars;
  }
  return { items: kept, truncated: dropped.length > 0, dropped, ...(reason ? { reason } : {}), bytes: packBytes(kept), elapsedMs: performance.now() - started };
}
/** Converts Jira ADF documents into readable plain text. */
export function adfToText(adf: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown): void => { if (!v || typeof v !== "object") return; const node = v as Record<string, unknown>; if (typeof node.text === "string") out.push(node.text); if (Array.isArray(node.content)) { for (const child of node.content) walk(child); if (["paragraph", "heading", "listItem", "tableRow"].includes(String(node.type))) out.push("\n"); } };
  walk(adf); return out.join("").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
/** Fetches and packages one Jira issue as citable evidence. */
export async function packIssue(jira: JiraClient, issueKey: string, o: ReadOpts & { fields?: string[] } = {}): Promise<AgentPack> {
  const start = performance.now(); const fields = (o.fields ?? ["summary", "description", "status", "assignee", "reporter", "created", "updated"]).join(",");
  const issue = await jira.get<{ key: string; fields: Record<string, unknown> }>(`/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${encodeURIComponent(fields)}`);
  const items: EvidenceItem[] = Object.entries(issue.fields).map(([field, value]) => ({ key: `${issue.key}#${field}`, source: "issue", text: typeof value === "string" ? value : adfToText(value) }));
  const pack = packItems(items, o); return performance.now() - start > (o.deadlineMs ?? 45000) ? { ...pack, truncated: true, reason: "deadline" } : pack;
}
/** Fetches Jira issues using the current JQL search endpoint and packages evidence. */
export async function packJql(jira: JiraClient, jql: string, o: ReadOpts & { fields?: string[]; maxIssues?: number } = {}): Promise<AgentPack> {
  const start = performance.now(); const fields = o.fields ?? ["summary", "description", "status"];
  const result = await jira.post<{ issues: { key: string; fields: Record<string, unknown> }[] }>("/rest/api/3/search/jql", { body: { jql, fields, maxResults: o.maxIssues ?? 25 } });
  const items = result.issues.flatMap(issue => Object.entries(issue.fields).map(([field, value]) => ({ key: `${issue.key}#${field}`, source: "issue", text: typeof value === "string" ? value : adfToText(value) })));
  const pack = packItems(items, o); return performance.now() - start > (o.deadlineMs ?? 45000) ? { ...pack, truncated: true, reason: "deadline" } : pack;
}

/** Produces stable lexical rankings with simple abbreviation and synonym expansion. */
export function rankLexical<T extends { id: string }>(query: string, docs: T[], o: { text: (d:T)=>string; boosts?: {field:(d:T)=>string;weight:number}[]; abbreviations?: Record<string,string>; synonyms?: Record<string,string[]>; topK?:number }): {doc:T;score:number;matched:string[]}[] {
  const stop = new Set<string>(["the","a","an","to","of","in","on","and","or","for","is","it","with","by"]);
  const terms = (s:string): string[] => [...(s.toLowerCase().match(/[a-z0-9]+/g) ?? [])];
  let queryTerms = terms(query).filter(t=>!stop.has(t)); const expanded = [...queryTerms];
  for (const term of queryTerms) { const full = o.abbreviations?.[term]; if (full) expanded.push(...terms(full)); expanded.push(...(o.synonyms?.[term] ?? []).flatMap(terms)); }
  queryTerms = [...new Set(expanded)];
  return docs.map(doc => { const body = terms(o.text(doc)); const matched = queryTerms.filter(t=>body.includes(t)); let score = matched.reduce((n,t)=>n+body.filter(x=>x===t).length,0); for(const b of o.boosts ?? []) score += queryTerms.filter(t=>terms(b.field(doc)).includes(t)).length*b.weight; return {doc, score, matched}; }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score || a.doc.id.localeCompare(b.doc.id)).slice(0,o.topK ?? 15);
}
/** Renders a safe deterministic template without evaluating code. */
export function renderTemplate(tpl: string, vars: Record<string,unknown>, o: {strict?:boolean} = {}): string {
  const escape = (s:string) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
  const lookup = (path:string):unknown => path.split(".").reduce<unknown>((v,k)=>v && typeof v === "object" ? (v as Record<string,unknown>)[k] : undefined,vars);
  const render = (s:string, scope:Record<string,unknown>):string => s.replace(/\{\{#if\s+([\w.]+)\}\}([\s\S]*?)\{\{\/if\}\}/g,(_,k:string,body:string)=>lookupScoped(k,scope) ? render(body,scope) : "").replace(/\{\{#each\s+([\w.]+)\}\}([\s\S]*?)\{\{\/each\}\}/g,(_,k:string,body:string)=>{const a=lookupScoped(k,scope);return Array.isArray(a)?a.map(item=>render(body,{...scope,this:item})).join(""):"";}).replace(/\{\{([\w.]+)\}\}/g,(_,k:string)=>{const v=lookupScoped(k,scope); if(v===undefined){if(o.strict) throw new CoreError("TEMPLATE_MISSING",`Missing template variable ${k}`);return "";}return escape(String(v));});
  const lookupScoped=(p:string,scope:Record<string,unknown>)=>p.startsWith("this.")?lookup(p.slice(5)):(p==="this"?scope.this:lookup(p));
  return render(tpl,{});
}
/** Extracts every match for each named regular expression. */
export function extractAll(text:string, patterns:Record<string,RegExp|{re:RegExp;group?:number;parse?:(s:string)=>unknown}>):Record<string,unknown[]> {
  return Object.fromEntries(Object.entries(patterns).map(([key,spec])=>{const p=spec instanceof RegExp?{re:spec}:spec;const re=new RegExp(p.re.source,p.re.flags.includes("g")?p.re.flags:p.re.flags+"g");const values:unknown[]=[];for(const m of text.matchAll(re)){const s=m[p.group ?? 0];if(s!==undefined)values.push(p.parse?p.parse(s):s);}return [key,values];}));
}
/** Evaluates deterministic rules in first-match or all-match mode. */
export function evalRules<F,D>(rules:{id:string;when:(f:F)=>boolean;then:D;explain:(f:F)=>string}[],facts:F,o:{mode:"first"|"all"}={mode:"first"}):{decision?:D;fired:{id:string;why:string}[]} {
  const fired:{id:string;why:string}[]=[];let decision:D|undefined;for(const r of rules){if(r.when(facts)){fired.push({id:r.id,why:r.explain(facts)});decision=r.then;if(o.mode==="first")break;}}return {...(decision!==undefined?{decision}:{}),fired};
}
export interface Citation { key:string; quote:string }
export type CitationCheck={ok:true}|{ok:false;reason:"unknown_key"|"quote_not_found"|"quote_too_short"};
/** Verifies a quote against the evidence item with the cited key. */
export function verifyCitation(c:Citation,evidence:EvidenceItem[],minQuoteChars=12):CitationCheck {
  if(c.quote.trim().length<minQuoteChars)return {ok:false,reason:"quote_too_short"};const item=evidence.find(e=>e.key===c.key);if(!item)return {ok:false,reason:"unknown_key"};
  const norm=(s:string)=>s.normalize("NFKC").replace(/\s+/g," ").toLowerCase();const parts=c.quote.split("…").map(norm).filter(Boolean);const text=norm(item.text);let pos=0;for(const part of parts){const found=text.indexOf(part,pos);if(found<0)return {ok:false,reason:"quote_not_found"};pos=found+part.length;}return {ok:true};
}
/** Marks claims without a verified citation as unclear, or removes them. */
export function verifyAnswer<T extends {claims:{text:string;citations:Citation[];status?:string;note?:string}[]}>(answer:T,evidence:EvidenceItem[],o:{minQuoteChars?:number;onFail?:"unclear"|"drop"}={}):{answer:T;verified:number;failed:number;details:{claim:number;citation:number;result:CitationCheck}[]} {
  let verified=0,failed=0;const details:{claim:number;citation:number;result:CitationCheck}[]=[];const claims=answer.claims.flatMap((claim,i)=>{let valid=false;claim.citations.forEach((c,j)=>{const result=verifyCitation(c,evidence,o.minQuoteChars??12);details.push({claim:i,citation:j,result});if(result.ok){verified++;valid=true;}else failed++;});if(valid)return [claim];if(o.onFail==="drop")return [];claim.status="unclear";claim.note="Needs RA";return [claim];});answer.claims=claims;return {answer,verified,failed,details};
}

