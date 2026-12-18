import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDeployConfig, renderManifest, runDeploy } from "../src/deploy.js";

const roots: string[] = [];
const slug = "sample-app";

function rootFixture(mkt = true): string {
  const root = mkdtempSync(join(tmpdir(), "forge-deploy-"));
  roots.push(root);
  const app = join(root, "apps", slug);
  const scripts = join(root, "scripts");
  mkdirSync(app, { recursive: true });
  mkdirSync(scripts, { recursive: true });
  const config = {
    judge: { appId: "ari:cloud:ecosystem::app/judge-id" },
    ...(mkt ? { mkt: { appId: "ari:cloud:ecosystem::app/mkt-id" } } : {}),
    sites: { dev: "https://dev.atlassian.net", judgeSim: "https://judge.atlassian.net" },
  };
  writeFileSync(join(app, "deploy.config.json"), JSON.stringify(config));
  writeFileSync(join(app, "manifest.base.yml"), "modules:\n  function:\n    - key: hello\n      handler: build/main.hello\nresources:\n  - key: ui\n    path: static/ui\npermissions:\n  scopes:\n    - read:jira-work\n");
  writeFileSync(join(app, "manifest.generated.yml"), "modules:\n  action:\n    - key: hello\n");
  writeFileSync(join(scripts, "dev-overlay.yml"), "modules:\n  function:\n    - key: smokeHook\n      handler: build/smoke-hook.run\n  webtrigger:\n    - key: smoke-hook\n      function: smokeHook\n");
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("core-deploy", () => {
  it("loads a valid config with and without a marketplace id", () => {
    expect(loadDeployConfig(slug, rootFixture()).mkt?.appId).toContain("mkt-id");
    expect(loadDeployConfig(slug, rootFixture(false)).mkt).toBeUndefined();
  });

  it("renders golden manifests for dev, judge and marketplace targets", () => {
    const root = rootFixture();
    for (const target of ["dev", "judge", "mkt"] as const) {
      const actual = renderManifest(slug, target, root);
      const expected = readFileSync(new URL(`./golden/${target}.yml`, import.meta.url), "utf8");
      expect(actual).toBe(expected);
    }
  });

  it("rejects apps without a marketplace target", () => {
    const root = rootFixture(false);
    expect(() => renderManifest(slug, "mkt", root)).toThrow("This app does not target the Marketplace");
  });

  it("rejects dirty trees and duplicate module keys", async () => {
    const root = rootFixture();
    await expect(runDeploy(slug, "judge", { root, dirty: true, dryRun: true })).rejects.toThrow("dirty git tree");
    writeFileSync(join(root, "apps", slug, "manifest.generated.yml"), "modules:\n  function: []\n");
    expect(() => renderManifest(slug, "judge", root)).toThrow("ZC10");
  });

  it("prints the exact Forge commands for dry runs and does not call external tools", async () => {
    const root = rootFixture();
    const lines: string[] = [];
    await runDeploy(slug, "dev", { root, dirty: false, dryRun: true, output: (line) => lines.push(line) });
    expect(lines).toEqual([
      "pnpm app sample-app build --target=dev",
      "pnpm check:manifest sample-app --overlay scripts/dev-overlay.yml",
      "forge lint",
      "forge deploy -e development",
    ]);
    const judge: string[] = [];
    await runDeploy(slug, "judge", { root, dirty: false, dryRun: true, output: (line) => judge.push(line) });
    expect(judge.slice(0, 4)).toEqual([
      "pnpm app sample-app build --target=judge",
      "pnpm check:manifest sample-app",
      "forge lint",
      "forge deploy -e production",
    ]);
    expect(judge[4]).toContain("Sharing in the Forge console");
    const marketplace: string[] = [];
    await runDeploy(slug, "mkt", { root, dirty: false, dryRun: true, output: (line) => marketplace.push(line) });
    expect(marketplace.slice(-2)).toEqual(["forge deploy -e production", "forge eligibility -e production"]);
  });
});
