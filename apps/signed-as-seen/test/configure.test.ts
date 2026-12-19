import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv } from "@forge-core/core-common";
import type { Deps, Http } from "../src/app/platform.js";
import { addVendorAsAdmin, configOptionsAsAdmin, configureAsAdmin } from "../src/app/configure.js";
import { loadConfig, readLocalVendors, setLocalBank } from "../src/app/live.js";
import type { SaaConfig } from "../src/app/live.js";
import { seedReset } from "../src/app/seed.js";

const FIELDS = [
  { id: "customfield_10100", name: "Amount", custom: true, schema: { type: "number" } },
  { id: "customfield_10101", name: "Vendor", custom: true, schema: { type: "string" } },
  { id: "customfield_10102", name: "Cost", custom: true, schema: { type: "string" } },
  { id: "customfield_10103", name: "Approvers", custom: true, schema: { type: "array", items: "user" } },
];
const good = { projectKey: "OPS", fields: { amount: "customfield_10100", vendor: "customfield_10101", cost: "customfield_10102", approver: "customfield_10103" } };

function make(admin = true, statuses = ["Waiting for approval", "Ready to pay", "Paid"]): { deps: Deps; calls: string[] } {
  const calls: string[] = [];
  const http: Http = async (_who, method, path) => {
    calls.push(`${method} ${path}`);
    if (path.includes("mypermissions")) return { status: 200, ok: true, data: { permissions: { ADMINISTER: { havePermission: admin } } } };
    if (path.startsWith("/rest/api/3/project/search")) return { status: 200, ok: true, data: { isLast: true, values: [{ key: "OPS", name: "Ops", id: "10" }] } };
    if (path === "/rest/api/3/project/OPS") return { status: 200, ok: true, data: { id: "10", projectTypeKey: "service_desk" } };
    if (path === "/rest/api/3/project/DEV") return { status: 200, ok: true, data: { id: "11", projectTypeKey: "software" } };
    if (path === "/rest/api/3/project/OPS/statuses") return { status: 200, ok: true, data: [{ statuses: statuses.map((name) => ({ name })) }] };
    if (path === "/rest/api/3/field") return { status: 200, ok: true, data: FIELDS };
    return { status: method === "DELETE" ? 204 : 404, ok: method === "DELETE", data: null };
  };
  const secrets = new Map<string, string>();
  return { calls, deps: { http, kv: memoryKv(), clock: fixedClock("2026-12-19T00:00:00Z"), secrets: { get: async (k) => secrets.get(k), set: async (k, v) => { secrets.set(k, v); } } } };
}

describe("configure", () => {
  it("saves a local-mode config for an existing project", async () => {
    const { deps } = make();
    expect(await configureAsAdmin(deps, good)).toMatchObject({ ok: true });
    const cfg = await loadConfig(deps);
    expect(cfg).toMatchObject({ projectKey: "OPS", projectId: "10", vendorMode: "local", custom: true, fields: good.fields });
  });
  it("is admin only and writes nothing otherwise", async () => {
    const { deps } = make(false);
    expect((await configureAsAdmin(deps, good)).ok).toBe(false);
    expect(await loadConfig(deps)).toBeUndefined();
    expect(await configOptionsAsAdmin(deps)).toMatchObject({ ok: false, forbidden: true, projects: [] });
  });
  it("rejects bad input", async () => {
    const { deps } = make();
    expect((await configureAsAdmin(deps, { ...good, projectKey: "" })).ok).toBe(false);
    expect((await configureAsAdmin(deps, { ...good, projectKey: "ops;x" })).ok).toBe(false);
    expect((await configureAsAdmin(deps, { ...good, projectKey: "DEV" })).message).toBe("Choose a service project.");
    expect((await configureAsAdmin(deps, { ...good, fields: { ...good.fields, cost: "customfield_10101" } })).ok).toBe(false);
    expect((await configureAsAdmin(deps, { ...good, fields: { ...good.fields, amount: "summary" } })).ok).toBe(false);
    expect((await configureAsAdmin(deps, { ...good, fields: { ...good.fields, amount: "customfield_10101", vendor: "customfield_10100" } })).ok).toBe(false);
    expect((await configureAsAdmin(deps, { ...good, fields: { ...good.fields, approver: "customfield_99999" } })).ok).toBe(false);
    expect(await loadConfig(deps)).toBeUndefined();
  });
  it("returns projects, fields and the current project", async () => {
    const { deps } = make();
    await configureAsAdmin(deps, good);
    const o = await configOptionsAsAdmin(deps);
    expect(o.projects).toEqual([{ key: "OPS", name: "Ops", id: "10" }]);
    expect(o.fields.map((f) => f.kind)).toEqual(["number", "text", "text", "user"]);
    expect(o.current).toEqual({ projectKey: "OPS", custom: true, fields: good.fields });
  });
});

describe("workflow and vendors", () => {
  it("refuses a project whose workflow lacks the statuses the guard needs", async () => {
    const { deps } = make(true, ["Open", "Ready to pay"]);
    const r = await configureAsAdmin(deps, good);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('"Waiting for approval"');
    expect(await loadConfig(deps)).toBeUndefined();
  });
  it("adds a vendor with only a hash and the last four digits of the bank number", async () => {
    const { deps } = make();
    await configureAsAdmin(deps, good);
    expect(await addVendorAsAdmin(deps, { key: "ACME", name: "Acme Ltd", bank: "GB29 NWBK 6016 1331 9268 19" })).toMatchObject({ ok: true });
    const v = (await readLocalVendors(deps)).ACME;
    expect(v).toMatchObject({ name: "Acme Ltd", vendorId: "ACME", terms: "Net 30", bankLast4: "6819" });
    expect(JSON.stringify(await deps.kv.get("saa:vendors"))).not.toContain("NWBK");
    expect((await addVendorAsAdmin(deps, { key: "ACME", name: "Again", bank: "12345678" })).ok).toBe(false);
  });
  it("is admin only and validates input", async () => {
    const { deps } = make();
    await configureAsAdmin(deps, good);
    expect((await addVendorAsAdmin(deps, { key: "bad key", name: "X", bank: "12345678" })).ok).toBe(false);
    expect((await addVendorAsAdmin(deps, { key: "X", name: "", bank: "12345678" })).ok).toBe(false);
    expect((await addVendorAsAdmin(deps, { key: "X", name: "X", bank: "12" })).ok).toBe(false);
    const other = make(false);
    expect((await addVendorAsAdmin(other.deps, { key: "X", name: "X", bank: "12345678" })).ok).toBe(false);
    expect(await readLocalVendors(deps)).toEqual({});
  });
});

describe("seed reset safety", () => {
  it("deletes only the seed project and keeps a custom project's config", async () => {
    const { deps, calls } = make();
    await deps.kv.set("saa:seed", { done: [], projectKey: "FIN", issues: [] });
    await configureAsAdmin(deps, good);
    await seedReset(deps);
    expect(calls).toContain("DELETE /rest/api/3/project/FIN?enableUndo=false");
    expect(calls.filter((c) => c.startsWith("DELETE")).some((c) => c.includes("OPS"))).toBe(false);
    expect((await loadConfig(deps))?.projectKey).toBe("OPS");
    expect(await deps.kv.get("saa:seed")).toBeUndefined();
  });
  it("still clears the config when it belongs to the seed", async () => {
    const { deps } = make();
    await deps.kv.set("saa:seed", { done: [], projectKey: "FIN", issues: [] });
    await deps.kv.set("saa:cfg", { projectKey: "FIN" } as SaaConfig);
    await seedReset(deps);
    expect(await loadConfig(deps)).toBeUndefined();
  });
  it("forgets who changed a bank account, so a re-run starts clean", async () => {
    const { deps } = make();
    await deps.kv.set("saa:seed", { done: [], projectKey: "FIN", issues: [] });
    await deps.kv.set("saa:cfg", { projectKey: "FIN", vendorMode: "local" } as SaaConfig);
    await addVendorAsAdmin(deps, { key: "VEN-1", name: "Northwind Traders", bank: "00114417" });
    expect(await setLocalBank(deps, "VEN-1", "00119902", "acct-judge")).toBe(true);
    expect(await deps.kv.get("saa:bankby:VEN-1")).toBeDefined();
    await seedReset(deps);
    expect(await deps.kv.get("saa:bankby:VEN-1")).toBeUndefined();
  });
});
