import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeOutcome, decisionGraph, type AnswerRecord } from "../../src/engine/outcome.js";

interface FNode { text: string; yes: string; no: string }
interface Step { q: string; answer: "yes" | "no" }
const blind = JSON.parse(readFileSync(new URL("./fda-flowchart-paths.json", import.meta.url), "utf8")) as {
  flowchart: Record<string, FNode>;
  examples: { id: string; fda_conclusion: string; path: Step[] }[];
};

/** FDA's figure ids to the engine's node ids. */
const toEngine: Record<string, string> = { "1": "Q1", "2": "Q2", "3a": "Q3A", "3b": "Q3B", "4": "Q4", "Section VI": "SV" };
const fromEngine = Object.fromEntries(Object.entries(toEngine).map(([f, e]) => [e, f]));
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();
/** Engine target to FDA vocabulary. */
const target = (t: string): string => (t.startsWith("OUT:") ? (t === "OUT:NEEDS_510K" ? "new_510k" : "document") : (fromEngine[t] ?? t));

describe("blind flowchart fidelity: engine graph vs FDA Figure 1", () => {
  it("compares the graph node by node (report only)", () => {
    const lines: string[] = [];
    for (const [fid, f] of Object.entries(blind.flowchart)) {
      const n = decisionGraph.nodes[toEngine[fid] as string];
      if (n === undefined) { lines.push(`${fid}: MISSING in engine`); continue; }
      const diffs: string[] = [];
      if (norm(n.text) !== norm(f.text)) diffs.push(`text differs: engine "${n.text}" vs FDA "${f.text}"`);
      if (target(n.yes ?? "") !== f.yes) diffs.push(`yes: engine ${target(n.yes ?? "")} vs FDA ${f.yes}`);
      if (target(n.no ?? "") !== f.no) diffs.push(`no: engine ${target(n.no ?? "")} vs FDA ${f.no}`);
      lines.push(`${fid} (${toEngine[fid]}): ${diffs.length === 0 ? "MATCH" : "DIFF " + diffs.join("; ")}`);
    }
    console.log(`FLOWCHART_NODES\n${lines.join("\n")}`);
    expect(lines.length).toBe(Object.keys(blind.flowchart).length);
  });

  it("walks each Appendix A example along FDA's stated path (report only)", () => {
    let ok = 0;
    const rows: string[] = [];
    for (const e of blind.examples) {
      const stated = e.path[e.path.length - 1] as Step;
      const answers: Record<string, AnswerRecord> = {};
      const set = (node: string, v: "YES" | "NO"): void => { answers[node] = { proposed: v } as AnswerRecord; };
      const order = ["1", "2", "3a", "3b", "4"];
      const upto = order.indexOf(stated.q);
      for (const q of order.slice(0, upto)) {
        if (q === "3a") for (const s of ["Q3A.1", "Q3A.2", "Q3A.3"]) set(s, "NO"); else set(toEngine[q] as string, "NO");
      }
      const yn = stated.answer === "yes" ? "YES" : "NO";
      if (stated.q === "3a") for (const s of ["Q3A.1", "Q3A.2", "Q3A.3"]) set(s, yn); else set(toEngine[stated.q] as string, yn);
      const r = computeOutcome(decisionGraph, null, answers);
      const fda = /new 510\(k\)/i.test(e.fda_conclusion) ? "new_510k" : "document";
      const ours = r.outcome === "NEEDS_510K" ? "new_510k" : r.outcome === "INCOMPLETE" ? "undecided" : "document";
      const right = ours === fda;
      if (right) ok += 1;
      rows.push(`${e.id} | FDA ${fda} (${stated.q} ${stated.answer}) | engine ${r.outcome}${r.pendingAttestation ? " (Section VI step pending)" : ""} | ${right ? "right" : "WRONG"}`);
    }
    console.log(`FLOWCHART_PATHS ${ok}/${blind.examples.length}\n${rows.join("\n")}`);
    expect(rows.length).toBe(blind.examples.length);
  });
});
