import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "../../../packages/core-qa/node_modules/yaml/dist/index.js"; // test-only: reuses the yaml package of core-qa, no new dependency

interface Input { title?: string; description?: string; type?: string }
interface Manifest { modules: { action: { key: string; name: string; description: string; inputs?: Record<string, Input> }[]; "rovo:agent": { name: string; description: string; prompt: string; conversationStarters: string[] }[]; "jira:workflowValidator": { description: string }[] } }
const m = parse(readFileSync(new URL("../manifest.base.yml", import.meta.url), "utf8")) as Manifest;

describe("manifest wording", () => {
  it("keeps every input description intact (flow-style YAML must not split at commas)", () => {
    for (const a of m.modules.action) for (const [name, i] of Object.entries(a.inputs ?? {})) {
      expect(typeof i.title, `${a.key}.${name} title`).toBe("string");
      expect(typeof i.description, `${a.key}.${name} description`).toBe("string");
      expect((i.description ?? "").length, `${a.key}.${name} description`).toBeGreaterThan(20);
      expect(i.description, `${a.key}.${name}`).toMatch(/\.$/);
      expect(["string", "boolean"]).toContain(i.type);
    }
    expect(m.modules.action.find((a) => a.key === "check_change")?.inputs?.issueKey?.description).toBe("Key of a change, a story in it, or a risk linked to it.");
  });
  it("uses plain words in everything a judge can read", () => {
    const texts: string[] = [];
    for (const a of m.modules.action) { texts.push(a.name, a.description); for (const i of Object.values(a.inputs ?? {})) texts.push(i.title ?? "", i.description ?? ""); }
    for (const g of m.modules["rovo:agent"]) texts.push(g.name, g.description, g.prompt, ...g.conversationStarters);
    for (const v of m.modules["jira:workflowValidator"]) texts.push(v.description);
    for (const t of texts) expect(t, t).not.toMatch(/\b(RA|epics?|PCCP|Regulatory Affairs)\b/i);
  });
});
