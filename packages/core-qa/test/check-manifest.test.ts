import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkManifest } from "../src/check-manifest.js";

const roots: string[] = [];

function fixture(base: string, files: Record<string, string> = {}, generated = "modules: {}\n"): string {
  const root = mkdtempSync(join(tmpdir(), "forge-manifest-"));
  roots.push(root);
  writeFileSync(join(root, "manifest.base.yml"), base);
  writeFileSync(join(root, "manifest.generated.yml"), generated);
  for (const [path, contents] of Object.entries(files)) {
    const fullPath = join(root, path);
    mkdirSync(join(fullPath, ".."), { recursive: true });
    writeFileSync(fullPath, contents);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("checkManifest ZC01-ZC11", () => {
  it("ZC01 rejects llm and accepts an empty module set", () => {
    const fail = checkManifest(fixture("modules:\n  llm: []\n"));
    expect(fail.findings.some((finding) => finding.rule === "ZC01")).toBe(true);
    expect(checkManifest(fixture("modules: {}\n")).ok).toBe(true);
  });

  it("ZC02 rejects @forge/llm imports and allows package entry imports", () => {
    const fail = checkManifest(fixture("modules: {}\n", { "src/agent.ts": "import { chat } from '@forge/llm';\n" }));
    expect(fail.findings.some((finding) => finding.rule === "ZC02")).toBe(true);
    expect(checkManifest(fixture("modules: {}\n", { "src/agent.ts": "import { read } from '@forge-core/core-agentkit';\n" })).ok).toBe(true);
  });

  it("ZC03 rejects containers and permits functions", () => {
    const fail = checkManifest(fixture("modules:\n  container: []\n"));
    expect(fail.findings.some((finding) => finding.rule === "ZC03")).toBe(true);
    expect(checkManifest(fixture("modules:\n  function: []\n")).ok).toBe(true);
  });

  it("ZC04 rejects external permissions and non-Atlassian endpoints", () => {
    const permissions = checkManifest(fixture("permissions:\n  external:\n    fetch:\n      backend:\n        - '*': '*'\nmodules: {}\n"));
    expect(permissions.findings.some((finding) => finding.rule === "ZC04")).toBe(true);
    const egress = checkManifest(fixture("modules: {}\n", { "src/net.ts": "fetch('https://example.org/api');\n" }));
    expect(egress.findings.some((finding) => finding.rule === "ZC04")).toBe(true);
    expect(checkManifest(fixture("modules: {}\n", { "src/net.ts": "fetch('https://api.atlassian.com/ex/jira');\n" })).ok).toBe(true);
  });

  it("ZC05 rejects remote modules and allows no remotes", () => {
    expect(checkManifest(fixture("modules:\n  remotes: []\n")).findings.some((finding) => finding.rule === "ZC05")).toBe(true);
    expect(checkManifest(fixture("modules: {}\n")).ok).toBe(true);
  });

  it("ZC06 rejects object store and permits KVS modules", () => {
    expect(checkManifest(fixture("modules:\n  objectStore: []\n")).findings.some((finding) => finding.rule === "ZC06")).toBe(true);
    expect(checkManifest(fixture("modules:\n  function: []\n")).ok).toBe(true);
  });

  it("ZC07 rejects ordinary web triggers and allows only the smoke hook overlay", () => {
    const base = fixture("modules:\n  webtrigger:\n    - key: arbitrary\n      function: hook\n");
    expect(checkManifest(base).findings.some((finding) => finding.rule === "ZC07")).toBe(true);
    const dev = fixture("modules: {}\n");
    const overlay = join(dev, "dev-overlay.yml");
    writeFileSync(overlay, "modules:\n  webtrigger:\n    - key: smoke-hook\n      function: smokeHook\n");
    expect(checkManifest(dev, { overlay }).ok).toBe(true);
  });

  it("ZC08 rejects multiple fiveMinute triggers, allows daily and warns over 256 MB", () => {
    const fail = checkManifest(fixture("modules:\n  trigger:\n    - key: a\n      interval: fiveMinute\n    - key: b\n      interval: fiveMinute\n"));
    expect(fail.findings.some((finding) => finding.rule === "ZC08" && finding.severity === "error")).toBe(true);
    const acceptable = checkManifest(fixture("modules:\n  trigger:\n    - key: daily\n      interval: daily\n      memoryMB: 512\n"));
    expect(acceptable.ok).toBe(true);
    expect(acceptable.findings).toEqual([expect.objectContaining({ rule: "ZC08", severity: "warn" })]);
  });

  it("ZC09 enforces names, tool counts, MCP uniqueness and action key length", () => {
    const longName = "abcdefghijklmnopqrstuvwxyz12345";
    const agent = checkManifest(fixture(`modules:\n  'rovo:agent':\n    - key: agent\n      name: ${longName}\n`));
    expect(agent.findings.some((finding) => finding.rule === "ZC09")).toBe(true);
    const tools = Array.from({ length: 51 }, (_value, index) => `      - tool${index}`).join("\n");
    const tooMany = checkManifest(fixture(`modules:\n  'rovo:mcp':\n    - key: mcp\n      tools:\n${tools}\n`));
    expect(tooMany.findings.some((finding) => finding.rule === "ZC09")).toBe(true);
    const longKey = "a".repeat(64);
    const action = checkManifest(fixture(`modules:\n  action:\n    - key: ${longKey}\n  function:\n    - key: ${longKey}\n      handler: build/index.${longKey}\n`, { "build/index.js": "export {};\n" }));
    expect(action.findings.some((finding) => finding.rule === "ZC09")).toBe(true);
    expect(checkManifest(fixture("modules: {}\n")).ok).toBe(true);
  });

  it("ZC10 catches duplicate modules and maps hyphenated keys to camelCase exports", () => {
    const duplicate = checkManifest(fixture("modules:\n  action: []\n", {}, "modules:\n  action: []\n"));
    expect(duplicate.findings.some((finding) => finding.rule === "ZC10")).toBe(true);
    const key = "list-my-pending-approvals";
    const valid = checkManifest(fixture(`modules:\n  action:\n    - key: ${key}\n      function: ${key}-function\n  function:\n    - key: ${key}-function\n      handler: build/actions.listMyPendingApprovals\n`, { "build/actions.js": "export const listMyPendingApprovals = () => undefined;\n" }));
    expect(valid.ok).toBe(true);
    const wrong = checkManifest(fixture(`modules:\n  action:\n    - key: ${key}\n      function: ${key}-function\n  function:\n    - key: ${key}-function\n      handler: build/actions.${key}\n`, { "build/actions.js": "export {};\n" }));
    expect(wrong.findings.some((finding) => finding.rule === "ZC10")).toBe(true);
  });

  it("counts fiveMinute scheduled triggers", () => {
    const trigger = checkManifest(fixture("modules:\n  scheduledTrigger:\n    - key: one\n      function: tick\n      interval: fiveMinute\n    - key: two\n      function: tick\n      interval: fiveMinute\n"));
    expect(trigger.findings.some((finding) => finding.rule === "ZC08")).toBe(true);
  });

  it("ZC11 rejects missing handlers and accepts an existing handler file", () => {
    const missing = checkManifest(fixture("modules:\n  function:\n    - key: hello\n      handler: build/main.hello\n"));
    expect(missing.findings.some((finding) => finding.rule === "ZC11")).toBe(true);
    const present = checkManifest(fixture("modules:\n  function:\n    - key: hello\n      handler: build/main.hello\n", { "build/main.js": "export const hello = () => undefined;\n" }));
    expect(present.ok).toBe(true);
  });
});
