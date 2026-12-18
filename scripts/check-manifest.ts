import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { checkManifest } from "../packages/core-qa/src/check-manifest.js";

const args = process.argv.slice(2);
const all = args.includes("--all");
const target = args.find((arg) => !arg.startsWith("--"));
const overlayIndex = args.indexOf("--overlay");
const overlay = overlayIndex >= 0 ? args[overlayIndex + 1] : undefined;
const appRoot = resolve("apps");
const targets = all
  ? ["squawk-to-dispatch", "letter-to-file", "signed-as-seen"].map((slug) => resolve(appRoot, slug))
  : [target === undefined ? resolve(appRoot, "squawk-to-dispatch") : resolve(appRoot, target)];
let failed = false;
for (const path of targets) {
  const result = checkManifest(path, overlay === undefined ? {} : { overlay: resolve(overlay) });
  const slug = path.slice(appRoot.length + 1);
  for (const finding of result.findings) {
    console.log(`${finding.rule} ${finding.severity.toUpperCase()} ${slug}:${finding.line} ${finding.message}`);
  }
  if (!existsSync(path)) {
    console.log(`${slug}: no scaffold yet; manifest check deferred`);
    continue;
  }
  if (!result.ok) failed = true;
  if (result.ok && result.findings.length === 0) console.log(`${slug}: manifest is clean`);
}
if (failed) process.exitCode = 1;
