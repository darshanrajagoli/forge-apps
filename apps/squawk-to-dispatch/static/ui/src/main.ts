import { view } from "@forge/bridge";
import "./style.css";
import { renderBoard } from "./board.js";
import { renderPanel } from "./panel.js";
import { renderAdmin } from "./admin.js";

async function start(): Promise<void> {
  void view.theme.enable();
  const root = document.getElementById("app");
  if (root === null) return;
  const ctx = (await view.getContext()) as { moduleKey?: string; extension?: { issue?: { key?: string }; moduleKey?: string } };
  const key = ctx.moduleKey ?? ctx.extension?.moduleKey ?? "fleet-board";
  if (key === "squawk-panel") await renderPanel(root, ctx.extension?.issue?.key ?? "");
  else if (key === "sqd-admin") await renderAdmin(root);
  else await renderBoard(root);
}
void start();
