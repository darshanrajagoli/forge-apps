import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { parseDocument } from "yaml";

export interface ManifestFinding {
  rule: string;
  severity: "error" | "warn";
  message: string;
  line: number;
}

export interface ManifestReport {
  ok: boolean;
  findings: ManifestFinding[];
}

interface CheckOptions {
  overlay?: string;
  sourceRoot?: string;
}

type Plain = Record<string, unknown>;
const asRecord = (value: unknown): Plain => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Plain : {};
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function lineAt(source: string, pattern: RegExp): number {
  const lines = source.split(/\r?\n/u);
  const index = lines.findIndex((line) => pattern.test(line));
  return index < 0 ? 1 : index + 1;
}

function entriesByKey(value: unknown): Map<string, unknown> {
  const output = new Map<string, unknown>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      const key = asRecord(entry).key;
      if (typeof key === "string") output.set(key, entry);
    }
  }
  return output;
}

function containsKey(value: unknown, pattern: RegExp): boolean {
  if (Array.isArray(value)) return value.some((entry) => containsKey(entry, pattern));
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => pattern.test(key) || containsKey(child, pattern));
}

function filesUnder(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

function camelCase(key: string): string {
  return key.replace(/-([a-z0-9])/gu, (_match, character: string) => character.toUpperCase());
}

function isAtlassianUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "atlassian.com" || host.endsWith(".atlassian.com") || host.endsWith(".atlassian.net");
  } catch {
    return false;
  }
}

/** Check an app directory or manifest file against the zero-cost manifest rules. */
export function checkManifest(path: string, options: CheckOptions = {}): ManifestReport {
  const appRoot = existsSync(path) && extname(path) === ".yml" ? resolve(path, "..") : resolve(path);
  const basePath = extname(path) === ".yml" ? resolve(path) : join(appRoot, "manifest.base.yml");
  const generatedPath = join(appRoot, "manifest.generated.yml");
  const baseSource = existsSync(basePath) ? readFileSync(basePath, "utf8") : "modules: {}\n";
  const generatedSource = existsSync(generatedPath) ? readFileSync(generatedPath, "utf8") : "modules: {}\n";
  const overlayPath = options.overlay === undefined ? undefined : resolve(options.overlay);
  const overlaySource = overlayPath !== undefined && existsSync(overlayPath) ? readFileSync(overlayPath, "utf8") : "modules: {}\n";
  const baseDoc = parseDocument(baseSource);
  const generatedDoc = parseDocument(generatedSource);
  const overlayDoc = parseDocument(overlaySource);
  const base = asRecord(baseDoc.toJS());
  const generated = asRecord(generatedDoc.toJS());
  const overlay = asRecord(overlayDoc.toJS());
  const baseModules = asRecord(base.modules);
  const generatedModules = asRecord(generated.modules);
  const overlayModules = asRecord(overlay.modules);
  const mergedModules: Plain = { ...baseModules, ...generatedModules };
  for (const [key, value] of Object.entries(overlayModules)) {
    mergedModules[key] = Array.isArray(value) && Array.isArray(mergedModules[key]) ? [...mergedModules[key] as unknown[], ...value] : value;
  }
  const findings: ManifestFinding[] = [];
  const add = (rule: string, message: string, source: string, pattern: RegExp, severity: "error" | "warn" = "error"): void => {
    findings.push({ rule, severity, message, line: lineAt(source, pattern) });
  };
  const fullSource = `${baseSource}\n${generatedSource}`;

  if (containsKey(mergedModules, /^llm$/iu)) add("ZC01", "Forge LLM module is forbidden by the zero-cost policy", fullSource, /^\s*llm\s*:/imu);
  const sourceRoot = resolve(options.sourceRoot ?? appRoot);
  const sourceFiles = filesUnder(sourceRoot).filter((file) =>
    [".ts", ".tsx", ".js", ".jsx", ".mjs"].includes(extname(file)) &&
    !file.split(/[\\/]/u).some((segment) => segment === "node_modules" || segment === "build" || segment === "dist"),
  );
  for (const file of sourceFiles) {
    const content = readFileSync(file, "utf8");
    if (/from\s+["']@forge\/llm["']|import\s*\(["']@forge\/llm["']\)/u.test(content)) {
      findings.push({ rule: "ZC02", severity: "error", message: "@forge/llm import is forbidden", line: lineAt(content, /@forge\/llm/u) });
      break;
    }
  }
  if (containsKey(mergedModules, /container/iu)) add("ZC03", "Container modules are forbidden by the zero-cost policy", fullSource, /container/iu);
  if (containsKey(mergedModules, /^external$/iu) || containsKey(base.permissions, /^external$/iu) || containsKey(generated.permissions, /^external$/iu)) {
    add("ZC04", "External permissions or egress are forbidden", fullSource, /external/iu);
  }
  for (const file of sourceFiles) {
    const content = readFileSync(file, "utf8");
    const urls = [...content.matchAll(/https?:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s"']*)?/gu)].map((match) => match[0]);
    if (urls.some((url) => !isAtlassianUrl(url))) {
      findings.push({ rule: "ZC04", severity: "error", message: `Non-Atlassian egress URL in ${file}`, line: lineAt(content, /https?:\/\//u) });
      break;
    }
  }
  if (Object.hasOwn(mergedModules, "remotes")) add("ZC05", "Remote modules are forbidden", fullSource, /^\s*remotes\s*:/imu);
  if (containsKey(mergedModules, /object.?store/iu)) add("ZC06", "Object Store modules are forbidden", fullSource, /object.?store/iu);
  const overlayTriggers = asArray(overlayModules.webtrigger ?? overlayModules.webTrigger);
  const sourceTriggers = [...asArray(baseModules.webtrigger ?? baseModules.webTrigger), ...asArray(generatedModules.webtrigger ?? generatedModules.webTrigger)];
  if (sourceTriggers.length > 0 || overlayTriggers.some((entry) => asRecord(entry).key !== "smoke-hook")) {
    add("ZC07", "Only the static smoke-hook web trigger is allowed in a development overlay", fullSource, /web.?trigger/iu);
  }
  const triggerEntries = [...asArray(mergedModules.trigger), ...asArray(mergedModules.scheduledTrigger)];
  const fiveMinute = triggerEntries.filter((entry) => JSON.stringify(entry).includes("fiveMinute"));
  if (fiveMinute.length > 1) add("ZC08", "At most one fiveMinute trigger is allowed", fullSource, /fiveMinute/u);
  const overMemory = triggerEntries.find((entry) => Number(asRecord(entry).memoryMB ?? 0) > 256);
  if (overMemory !== undefined) add("ZC08", "Function memoryMB exceeds the 256 MB free-tier target", fullSource, /memoryMB/iu, "warn");
  const agent = asRecord(asArray(mergedModules["rovo:agent"])[0] ?? mergedModules["rovo:agent"]);
  const agentName = agent.name;
  if (typeof agentName === "string" && agentName.length > 30) add("ZC09", "Rovo agent names must be 30 characters or fewer", fullSource, /^\s*name\s*:/imu);
  const mcpEntries = asArray(mergedModules["rovo:mcp"]);
  if (mcpEntries.length > 1) add("ZC09", "Only one rovo:mcp module is allowed", fullSource, /^\s*rovo:mcp\s*:/imu);
  for (const mcp of mcpEntries) {
    if (asArray(asRecord(mcp).tools).length > 50) add("ZC09", "Rovo MCP tools must not exceed 50", fullSource, /^\s*tools\s*:/imu);
  }
  const actions = entriesByKey(mergedModules.action);
  for (const key of actions.keys()) {
    if (key.length >= 64) add("ZC09", `Action key '${key}' must be shorter than 64 characters`, fullSource, new RegExp(`key\\s*:\\s*["']?${key}`, "u"));
  }
  const duplicateModuleKeys = Object.keys(baseModules).filter((key) => Object.hasOwn(generatedModules, key));
  if (duplicateModuleKeys.length > 0) add("ZC10", `Module keys appear in both base and generated manifests: ${duplicateModuleKeys.join(", ")}`, generatedSource, /^\s*modules\s*:/imu);
  const functions = entriesByKey(mergedModules.function);
  const packagePathValue = asRecord(asRecord(base.app).package).path ?? asRecord(asRecord(generated.app).package).path;
  const packageRoot = typeof packagePathValue === "string" ? packagePathValue : "";
  for (const [key, value] of actions) {
    const actionFunction = asRecord(value).function;
    const functionKey = typeof actionFunction === "string" ? actionFunction : "";
    const func = asRecord(functions.get(functionKey));
    const handler = typeof func.handler === "string" ? func.handler : "";
    const exportName = handler.split(".").at(-1) ?? "";
    if (functions.has(functionKey) && exportName !== camelCase(key)) add("ZC10", `Action '${key}' must map to function export '${camelCase(key)}'`, fullSource, new RegExp(`key\\s*:\\s*["']?${key}`, "u"));
    if (!functions.has(functionKey)) add("ZC10", `Action '${key}' references missing function '${functionKey}'`, fullSource, new RegExp(`key\\s*:\\s*["']?${key}`, "u"));
  }
  for (const [key, value] of functions) {
    const handler = asRecord(value).handler;
    const pathPart = typeof handler === "string" ? handler.slice(0, handler.lastIndexOf(".")) : "";
    const handlerPath = join(appRoot, packageRoot, `${pathPart}.js`);
    if (typeof handler !== "string" || pathPart.length === 0 || !existsSync(handlerPath)) {
      add("ZC11", `Function '${key}' handler file is missing`, fullSource, new RegExp(`handler\\s*:` + ".*", "u"));
    }
  }
  return { ok: findings.every((finding) => finding.severity !== "error"), findings };
}
