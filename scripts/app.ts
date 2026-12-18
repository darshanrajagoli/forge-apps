import { existsSync, readFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { build as viteBuild } from "vite";
import { renderManifest, type DeployTarget } from "../packages/core-deploy/src/deploy.js";

interface BuildConfig {
  functions?: { entry: string; out: string; devOnly?: boolean }[];
  ui?: string;
  genManifest?: string;
}

/** Bundle Forge functions, optionally build Vite UI and write a target manifest. */
export async function buildApp(slug: string, target: DeployTarget = "judge", root = resolve(import.meta.dirname, "..")): Promise<void> {
  const appRoot = join(root, "apps", slug);
  const configPath = join(appRoot, "build.config.json");
  if (!existsSync(configPath)) throw new Error(`CONFIG_MISSING: ${configPath}`);
  const config = JSON.parse(readFileSync(configPath, "utf8")) as BuildConfig;
  const outDirs = new Set<string>();
  for (const fn of config.functions ?? []) {
    const entry = resolve(appRoot, fn.entry);
    const outfile = resolve(appRoot, fn.out);
    if (!entry.startsWith(`${appRoot}${process.platform === "win32" ? "\\" : "/"}`) || !outfile.startsWith(`${appRoot}${process.platform === "win32" ? "\\" : "/"}`)) {
      throw new Error("Build entry and output must stay inside the app folder");
    }
    if (fn.devOnly === true && target !== "dev") {
      // dev-only helpers never ship in a judge or Marketplace package, not even as stale files
      rmSync(outfile, { force: true });
      rmSync(`${outfile}.map`, { force: true });
      continue;
    }
    const outDir = dirname(outfile);
    mkdirSync(outDir, { recursive: true });
    outDirs.add(outDir);
    await esbuild({
      entryPoints: [entry], outfile, bundle: true, platform: "node", target: "node22", format: "cjs",
      packages: "bundle",
      sourcemap: true,
    });
  }
  for (const dir of outDirs) {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "commonjs" }, null, 2), "utf8");
  }
  if (config.ui !== undefined) {
    const uiRoot = resolve(appRoot, config.ui);
    if (!uiRoot.startsWith(`${appRoot}${process.platform === "win32" ? "\\" : "/"}`)) throw new Error("UI root must stay inside the app folder");
    if (existsSync(uiRoot)) {
      const viteConfig = join(uiRoot, "vite.config.ts");
      await viteBuild({ root: uiRoot, ...(existsSync(viteConfig) ? { configFile: viteConfig } : {}) });
    }
  }
  if (config.genManifest !== undefined) {
    const hookPath = resolve(appRoot, config.genManifest);
    const imported = await import(pathToFileURL(hookPath).href) as { genManifest?: () => string | Promise<string> };
    if (typeof imported.genManifest !== "function") throw new Error("genManifest hook must export genManifest()");
    const generated = await imported.genManifest();
    writeFileSync(join(appRoot, "manifest.generated.yml"), generated, "utf8");
  }
  const manifest = renderManifest(slug, target, root);
  writeFileSync(join(appRoot, "manifest.yml"), manifest, "utf8");
}

const args = process.argv.slice(2);
const slug = args[0];
const buildWord = args[1];
const targetValue = args.find((arg) => arg.startsWith("--target="))?.slice("--target=".length);
if (slug === undefined || buildWord !== "build") throw new Error("Usage: pnpm app <slug> build [--target=dev|judge|mkt]");
const target: DeployTarget = targetValue === "dev" || targetValue === "mkt" ? targetValue : "judge";
await buildApp(slug, target);
