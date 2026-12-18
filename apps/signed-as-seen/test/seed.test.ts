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
    if (path.endsWith("/attributes")) return { status: 200, ok: true, data: [{ id: "1", name: "Name" }, { id: "2", name: "Vendor ID" }, { id: "3", name: "Bank account" }, { id: "4", name: "Payment terms" }] };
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
