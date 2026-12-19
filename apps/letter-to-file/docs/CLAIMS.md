# Claims (every number or claim in README, listing or Devpost needs a line here)

## Measured by us
| Claim | Measured value | Proof |
|---|---|---|
| Jira refuses to ship a release while any change is unsigned or changed after sign-off | Gate unit tests cover unsigned, changed-after-sign-off, waiting-for-the-lead and the all-clear case; live on the development site the Release transition returned HTTP 400 naming the waiting changes and succeeded after they moved to 4.3 | `test/engine.test.ts` (release gate), `test/validator.test.ts`; live check on our development site, steps in the README |
| The decision graph follows FDA's Figure 1 routing | Five of FDA's six flowchart steps match word for word. The sixth, FDA's extra checks, is a sign-off by the lead with the same routing. Given FDA's own answers for its 19 worked examples, the graph reaches FDA's conclusion on all 19. That checks the routing, not the reading of change text. | `test/blind/flowchart.test.ts` against `test/blind/fda-flowchart-paths.json` (transcribed without access to our code); details in `docs/EVAL.md` |
| Our six demo changes get the expected outcome | The six sample changes written for the demo, plus the edited change, match the expected table. This is a regression check on fictional data, not an accuracy claim | `test/golden.test.ts` |
| Made-up quotes are rejected | The quote checker rejects a fabricated quote, ellipsis-stitched letters and what-if text; tests cover each case (no count claimed beyond the tests) | `test/actions.test.ts` ("quote verification", "submit_assessment") |
| Blind score on FDA's own Appendix A examples | 11 of 19 correct, equal to the "always document" baseline (11/19); "always 510(k)" is 8/19; 1 undecided (counted wrong); 0 of 8 true 510(k) cases caught | `docs/EVAL.md`, `test/blind/score.test.ts`; tag `ltf-matcher-frozen` (61abcab), blind set dc32607. This is the original run. |
| Rerun after the fail-safe change | Waved 0 of 8 true 510(k) changes through (was 7 of 8); asks a person on 19 of 19; gives no final answer on text alone | `docs/EVAL.md`, `test/blind/score.test.ts`, `test/failsafe.test.ts` |
| A decided change gets a Letter to File record with six sections, built only from stored Jira data | Sections in order, quoted source sentence or "answered by the lead", overrides with reason, "None linked in Jira" when no risk or test story is linked, posted once per evidence hash, not posted for undecided or changed-after-sign-off changes | `test/letter.test.ts` |
| Flowchart paths tested | 7 Figure 1 paths, 31 with Q3a expanded, 15 with the change plan in front, 49,152 answer combinations under one safety rule | `docs/EVAL.md`, `test/flowchart-paths.test.ts` |
| A made-up quote is not accepted | A fabricated quote, a YES with no quote, an unknown question id and a stale evidence hash are all downgraded or rejected, and nothing is written | `test/actions.test.ts`, "submit_assessment" tests |
| A tool or assistant can never accept or attest | The Section VI answer submitted by a tool is stored as unclear; decisions are recorded only by the regulatory lead | `test/actions.test.ts` and `test/engine.test.ts` (Section VI cases) |
| Jira refuses to ship a release with changes still waiting | Live on the development site: the transition returned HTTP 400 with the message naming the waiting changes; after the changes moved to 4.3 it succeeded | Live check on our development site; anyone can repeat it with the README steps |

Limits: 7 sample changes is a small, fictional set; the graph encodes our reading of FDA's 2017 guidance (encoding not yet expert-reviewed).

## Sourced
- FDA guidance, "Deciding When to Submit a 510(k) for a Software Change to an Existing Device" (Oct 2017): https://www.fda.gov/media/99785/download (questions Q1-Q4, Section VI, Figure 1). Quote needed before any wording is printed on a public page.
- Any 510(k) fee, review-time figure or warning-letter reference: NOT yet verified from fda.gov. None is used. If nothing is verified by Dec 16, the hook carries no number.
