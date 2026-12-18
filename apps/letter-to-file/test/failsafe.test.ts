import { describe, expect, it } from "vitest";
import { screenPack } from "../src/assess/compose.js";
import { buildPack } from "../src/evidence/pack.js";
import { rawFromFixtures } from "../src/seed/raw.js";

const textOnly = (summary: string, description = "") => buildPack({ epic: { key: "T-1", summary, description, labels: [] }, stories: [], risks: [] });

describe("fail safe: no recorded evidence means a person answers", () => {
  it("a text-only change with no matching rule is never a letter to file", () => {
    const { outcome, answers } = screenPack(textOnly("Update the glucose trend chart colours."));
    expect(outcome.outcome).toBe("INCOMPLETE");
    expect(outcome.incompleteAt).toBe("Q3A");
    expect(answers["Q3A.1"]?.proposed).toBe("UNCLEAR");
    expect(answers.Q4?.proposed).toBe("UNCLEAR");
    expect(answers.Q3B?.proposed).toBe("UNCLEAR");
  });
  it("the reader still says YES with a quote when the text names clinical functionality", () => {
    const { answers } = screenPack(textOnly("Change the dose calculation for children."));
    expect(answers.Q4?.proposed).toBe("YES");
    expect(answers.Q4?.citations?.length).toBeGreaterThan(0);
  });
  it("a change with linked stories and risks recorded can still reach a letter to file (seeded sample)", () => {
    const pack = buildPack(rawFromFixtures(22, { changeDate: "2026-12-09" }));
    expect(screenPack(pack).outcome.outcome).toBe("LETTER_TO_FILE");
  });
});
