import { parseDeployTarget, runDeploy } from "../packages/core-deploy/src/deploy.js";

const args = process.argv.slice(2);
const target = parseDeployTarget(args[0]);
const slug = args.find((arg) => !arg.startsWith("--") && arg !== target);
if (slug === undefined) throw new Error("Usage: pnpm deploy:<target> <slug> [--dry-run]");
await runDeploy(slug, target, { dryRun: args.includes("--dry-run") });
