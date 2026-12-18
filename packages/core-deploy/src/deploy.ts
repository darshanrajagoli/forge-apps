import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parseDocument, stringify } from "yaml";
import { checkManifest } from "../../core-qa/src/check-manifest.js";

export type DeployTarget = "dev" | "judge" | "mkt";
export interface DeployConfig {
  judge: { appId: string };
  mkt?: { appId: string };
  sites: { dev: string; judgeSim: string };
}

const repoRoot = resolve(import.meta.dirname, "../../..");

/** Load and validate deployment ids and site URLs for one app. */
export function loadDeployConfig(slug: string, root = repoRoot): DeployConfig {
  const path = join(root, "apps", slug, "deploy.config.json");
  if (!existsSync(path)) throw new Error(`CONFIG_MISSING: ${path}`);
  const config = JSON.parse(readFileSync(path, "utf8")) as Partial<DeployConfig>;
  if (typeof config.judge?.appId !== "string" || !config.judge.appId.startsWith("ari:cloud:ecosystem::app/")) {
    throw new Error(`CONFIG_MISSING: ${slug}.judge.appId must be a Forge app id`);
  }
  if (typeof config.sites?.dev !== "string" || typeof config.sites.judgeSim !== "string") {
    throw new Error(`CONFIG_MISSING: ${slug}.sites.dev and sites.judgeSim are required`);
  }
  if (config.mkt !== undefined && (typeof config.mkt.appId !== "string" || !config.mkt.appId.startsWith("ari:cloud:ecosystem::app/"))) {
    throw new Error(`CONFIG_MISSING: ${slug}.mkt.appId must be a Forge app id`);
  }
  return config as DeployConfig;
}

function readYaml(path: string): { source: string; data: Record<string, unknown> } {
  if (!existsSync(path)) return { source: "", data: {} };
  const source = readFileSync(path, "utf8");
  const document = parseDocument(source);
  if (document.errors.length > 0) throw new Error(`${path}: ${document.errors[0]?.message ?? "invalid YAML"}`);
  const data = document.toJS();
  if (data === null || typeof data !== "object" || Array.isArray(data)) throw new Error(`${path}: expected a YAML mapping`);
  return { source, data: data as Record<string, unknown> };
}

/** Combine base, generated and optional dev overlay manifests with the selected app id. */
export function renderManifest(slug: string, target: DeployTarget, root = repoRoot): string {
  const appRoot = join(root, "apps", slug);
  const config = loadDeployConfig(slug, root);
  if (target === "mkt" && config.mkt === undefined) throw new Error("This app does not target the Marketplace");
  const basePath = join(appRoot, "manifest.base.yml");
  const generatedPath = join(appRoot, "manifest.generated.yml");
  const base = readYaml(basePath);
  const generated = readYaml(generatedPath);
  const overlay = target === "dev" ? readYaml(join(root, "scripts", "dev-overlay.yml")) : { source: "", data: {} };
  const baseModules = (base.data.modules ?? {}) as Record<string, unknown>;
  const generatedModules = (generated.data.modules ?? {}) as Record<string, unknown>;
  const overlayModules = (overlay.data.modules ?? {}) as Record<string, unknown>;
  const duplicates = Object.keys(baseModules).filter((key) => Object.hasOwn(generatedModules, key));
  if (duplicates.length > 0) throw new Error(`ZC10: module key appears in base and generated manifest: ${duplicates.join(", ")}`);
  const manifest: Record<string, unknown> = {
    app: { ...(base.data.app as Record<string, unknown> | undefined), ...(generated.data.app as Record<string, unknown> | undefined), id: target === "mkt" ? config.mkt?.appId : config.judge.appId },
    ...base.data,
    ...generated.data,
  };
  const app = { ...(base.data.app as Record<string, unknown> | undefined), ...(generated.data.app as Record<string, unknown> | undefined) };
  app.id = target === "mkt" ? config.mkt?.appId : config.judge.appId;
  app.runtime ??= { name: "nodejs24.x" };
  manifest.app = app;
  const modules: Record<string, unknown> = { ...baseModules, ...generatedModules };
  for (const [key, value] of Object.entries(overlayModules)) {
    modules[key] = Array.isArray(value) && Array.isArray(modules[key]) ? [...modules[key] as unknown[], ...value] : value;
  }
  manifest.modules = modules;
  return stringify(manifest);
}

export interface RunOptions {
  dryRun?: boolean;
  root?: string;
  dirty?: boolean;
  output?: (line: string) => void;
}

function isGitDirty(root: string): boolean {
  const result = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error("Could not inspect git working tree");
  return result.stdout.trim().length > 0;
}

/** Build, validate and deploy an app to a configured Forge environment. */
export async function runDeploy(slug: string, target: DeployTarget, options: RunOptions = {}): Promise<{ version: string; eligible?: boolean; reasons?: string[] }> {
  const root = resolve(options.root ?? repoRoot);
  const output = options.output ?? console.log;
  if (options.dirty ?? isGitDirty(root)) throw new Error("Refusing to deploy from a dirty git tree");
  const config = loadDeployConfig(slug, root);
  if (target === "mkt" && config.mkt === undefined) throw new Error("This app does not target the Marketplace");
  const appRoot = join(root, "apps", slug);
  const commands: [string, string[]][] = [
    ["pnpm", ["app", slug, "build", `--target=${target}`]],
    ["pnpm", ["check:manifest", slug, ...(target === "dev" ? ["--overlay", "scripts/dev-overlay.yml"] : [])]],
    ["forge", ["lint"]],
    ["forge", ["deploy", "-e", target === "dev" ? "development" : "production"]],
  ];
  if (target === "mkt") commands.push(["forge", ["eligibility", "-e", "production"]]);
  if (options.dryRun) {
    for (const [command, args] of commands) output(`${command} ${args.join(" ")}`);
    if (target === "judge") output("Reminder: configure Sharing in the Forge console (Distribution > Sharing > Jira).");
    return { version: "dry-run", ...(target === "mkt" ? { eligible: false, reasons: ["Not evaluated in dry-run"] } : {}) };
  }
  const buildResult = spawnSync("pnpm", commands[0]?.[1] ?? [], { cwd: root, encoding: "utf8", stdio: "inherit", shell: process.platform === "win32" });
  if (buildResult.status !== 0) throw new Error(`pnpm app ${slug} build failed (${buildResult.status ?? "signal"})`);
  const report = checkManifest(appRoot, target === "dev" ? { overlay: join(root, "scripts", "dev-overlay.yml") } : {});
  if (!report.ok) throw new Error(`check:manifest failed: ${report.findings.filter((finding) => finding.severity === "error").map((finding) => finding.message).join("; ")}`);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(appRoot, "manifest.yml"), renderManifest(slug, target, root), "utf8");
  for (const [command, args] of commands) {
    if (command === "pnpm" && args[0] === "app") continue;
    const result = spawnSync(command, args, { cwd: command === "forge" ? appRoot : root, encoding: "utf8", stdio: "inherit", shell: process.platform === "win32" });
    if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${result.status ?? "signal"})`);
  }
  if (target === "judge") output("Reminder: configure Sharing in the Forge console (Distribution > Sharing > Jira).");
  return { version: "deployed", ...(target === "mkt" ? { eligible: true } : {}) };
}

/** Validate user supplied CLI target names. */
export function parseDeployTarget(value: string | undefined): DeployTarget {
  if (value === "dev" || value === "judge" || value === "mkt") return value;
  throw new Error("Target must be dev, judge or mkt");
}
