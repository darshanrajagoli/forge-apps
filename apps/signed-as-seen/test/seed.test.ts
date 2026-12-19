import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv } from "@forge-core/core-common";
import type { Deps, Http } from "../src/app/platform.js";
import { seedStep } from "../src/app/seed.js";

/** Assets reads work, but creating a vendor object is refused, like a free site with no Assets objects left. */
function deps(): { deps: Deps; calls: string[] } {
  const calls: string[] = [];
  const http: Http = async (_who, method, path) => {
    calls.push(`${method} ${path}`);
    if (path.endsWith("/objectschema/list")) return { status: 200, ok: true, data: { values: [{ id: "7", objectSchemaKey: "SAAVND", name: "Signed As Seen Vendors" }] } };
    if (path.endsWith("/objecttypes")) return { status: 200, ok: true, data: [{ id: "9", name: "Vendor" }] };
    if (path.endsWith("/attributes")) return { status: 200, ok: true, data: [{ id: "1", name: "Name" }, { id: "2", name: "Vendor ID" }, { id: "3", name: "Bank account" }, { id: "4", name: "Payment terms" }, { id: "5", name: "Phone" }] };
    if (path.endsWith("/object/create")) return { status: 400, ok: false, data: { errors: { objectsLimit: "You've run out of available Assets objects." } } };
    return { status: 404, ok: false, data: null };
  };
  const secrets = new Map<string, string>();
  return { calls, deps: { http, kv: memoryKv(), clock: fixedClock("2026-12-09T00:00:00Z"), secrets: { get: async (k) => secrets.get(k), set: async (k, v) => { secrets.set(k, v); } } } };
}

describe("seed assets step", () => {
  it("falls back to the local vendor list when Assets refuses a write", async () => {
    const { deps: d, calls } = deps();
    await d.kv.set("saa:seed", { done: ["preflight", "project", "fields", "screens", "workflow"], workspaceId: "ws", vendorMode: "assets" });
    const status = await seedStep(d, "acc");
    expect(status.step).toBe("assets");
    expect(status.error).toBeUndefined();
    expect(calls).toContain("POST /jsm/assets/workspace/ws/v1/object/create");
    const state = await d.kv.get<{ vendorMode: string; vendors: Record<string, string>; done: string[] }>("saa:seed");
    expect(state?.vendorMode).toBe("local");
    expect(state?.done).toContain("assets");
    expect(state?.vendors["Northwind Traders"]).toBe("VEN-1");
    const list = await d.kv.get<Record<string, { name: string }>>("saa:vendors");
    expect(Object.keys(list ?? {})).toHaveLength(5);
  });
});

describe("seed phone numbers", () => {
  it("creates the Phone attribute when missing and fills it for an existing vendor only when empty", async () => {
    const calls: string[] = [];
    const http: Http = async (_who, method, path, body) => {
      calls.push(`${method} ${path}`);
      const ok = (data: unknown) => ({ status: 200, ok: true, data });
      if (path.endsWith("/objectschema/list")) return ok({ values: [{ id: "7", objectSchemaKey: "SAAVND", name: "Signed As Seen Vendors" }] });
      if (path.endsWith("/objecttypes")) return ok([{ id: "9", name: "Vendor" }]);
      if (path.endsWith("/attributes")) return ok([{ id: "1", name: "Name" }, { id: "2", name: "Vendor ID" }, { id: "3", name: "Bank account" }, { id: "4", name: "Payment terms" }]);
      if (path.includes("/objecttypeattribute/")) { expect((body as { name: string }).name).toBe("Phone"); return ok({ id: "5" }); }
      if (path.includes("/object/aql")) return ok({ values: [{ id: "100", attributes: [] }] });
      if (path.includes("/object/") && method === "PUT") return ok({});
      if (path.endsWith("/object/create")) return ok({ objectKey: "SAAVND-9" });
      return { status: 404, ok: false, data: null };
    };
    const secrets = new Map<string, string>();
    const d: Deps = { http, kv: memoryKv(), clock: fixedClock("2026-12-09T00:00:00Z"), secrets: { get: async (k) => secrets.get(k), set: async (k, v) => { secrets.set(k, v); } } };
    await d.kv.set("saa:seed", { done: ["preflight", "project", "fields", "screens", "workflow"], workspaceId: "ws", vendorMode: "assets", vendors: { "Northwind Traders": "SAAVND-1" } });
    await seedStep(d, "acc");
    const state = await d.kv.get<{ attrs: { phone: string } }>("saa:seed");
    expect(state?.attrs.phone).toBe("5");
    expect(calls.filter((c) => c.startsWith("PUT")).length).toBe(1);
  });
});
