# Evaluation on FDA's own examples (blind)

## Two runs, side by side

| | Original run | Rerun after a design change |
|---|---|---|
| What changed | Nothing. Text reader as first built (tag `ltf-matcher-frozen`). | Fail safe: when the change text gives the reader nothing recorded to say NO from, it answers "unclear" and the outcome is "Needs your answers". It can no longer end in a letter to file by silence. |
| True 510(k) changes (8) waved through as a note | **7 of 8** (the 8th was undecided) | **0 of 8** |
| True 510(k) changes it said "needs 510(k)" on | 0 of 8 | 0 of 8 |
| Asks a person ("Needs your answers") | 1 of 19 | **19 of 19** |
| Gave a final answer, and it was right | 11 of 19 | 0 of 19 |

Plain reading: before, the text screen waved 7 of 8 true 510(k) changes through as a note. After, it waves 0 of 8 through and asks a person on 19 of 19. The price is that the text screen alone now decides nothing on these examples, because FDA's examples arrive as text with no linked risks or stories. That is the honest result of a text-only screen, and it is the point: a person answers the questions. Changes that do carry linked stories and risks in Jira (the seeded sample release) are still screened as before, and the six seeded outcomes are unchanged (`test/golden.test.ts`).

The rerun was not tuned on this set. The rule was written from the failure ("silence is not a NO"), applied to every question the same way, and run once. The rerun is the harness `test/blind/score.test.ts` on the same 19 examples; the original table below is kept as measured.

## Flowchart paths tested

`test/flowchart-paths.test.ts` walks FDA's Figure 1 as table tests:
- **7** end-to-end paths (cybersecurity only, restores the cleared specification, Q3a yes, Q3b yes, Q4 yes, Section VI attested, Section VI factor applies).
- **31** paths when Q3a is expanded into its three sub-questions (8 answer combinations: only all-YES is YES). That is 2 early exits, 1 all-YES, and 7 sub-answer combinations times 4 onward routes (28).
- **15** paths with the agreed change plan (PCCP) in front: P1 no (7), within the plan (1), a bound broken then the 7 paths (7).
- **49,152** answer combinations (each question answered yes, no, unclear or missing; Section VI yes, no or pending) checked for one safety rule: a letter to file is reached only through recorded NO answers on the way, and cybersecurity-only only through a YES on question 1.
These test the routing, not the reading of change text (see the flowchart section below).

---

# Original run (before the fail-safe change)

**Result: 11 of 19 (58%).** That equals the "always document" baseline (11/19) and is above "always 510(k)" (8/19). Reported as measured; nothing was changed after seeing it.

- Set: the 19 examples of Appendix A of FDA's 2017 software-change guidance (8 need a new 510(k), 11 are document-only), in `test/blind/fda-appendix-a.json`.
- Harness: `test/blind/score.test.ts`. Each example enters as a Jira change: summary = example title, description = example "change" text verbatim, no stories, risks or answers, no per-example tweaks. Default seeded device profile, unchanged.
- Mapping: needs-510(k) outcome = new_510k; letter to file, cybersecurity-only and within-the-agreed-plan = document; incomplete = undecided, counted wrong.
- Commits: matcher frozen at tag `ltf-matcher-frozen` (61abcab); blind set added at dc32607 (after the freeze); harness at 78127ad.
- Undecided: 1 (A-4.1).

| Id | FDA | Ours | Right |
|---|---|---|---|
| A-1.1 | document | document | yes |
| A-1.2 | document | document | yes |
| A-2.1 | document | document | yes |
| A-2.2 | document | document | yes |
| A-2.3 | document | document | yes |
| A-2.4 | document | document | yes |
| A-3.1 | new_510k | document | no |
| A-3.4 | new_510k | document | no |
| A-3.5 | new_510k | document | no |
| A-4.1 | new_510k | undecided | no |
| A-4.3 | new_510k | document | no |
| A-4.5 | new_510k | document | no |
| A-5.1 | new_510k | document | no |
| A-5.2 | document | document | yes |
| A-5.3 | document | document | yes |
| A-5.4 | document | document | yes |
| A-5.5 | document | document | yes |
| A-5.6 | new_510k | document | no |
| A-5.7 | document | document | yes |

## Why it is weak
- The keyword baseline only has rules for a few change types (the seeded sample device's plan), so most unfamiliar changes fall through to "letter to file".
- FDA's questions often turn on facts the change text does not state (impact on risk, intended use, whether a control is a risk control), which a text screen cannot see.
- It never said "needs 510(k)" on any of the 8 true cases. In the product, a person (or their assistant, checked) answers the questions; this score measures the text-only screen, not the full flow.

# Flowchart fidelity (blind)

Test: `test/blind/flowchart.test.ts`, against `test/blind/fda-flowchart-paths.json` (FDA's Figure 1 and each example's stated answer, transcribed without access to our code). Nothing was changed after seeing the result.

## (a) Graph vs Figure 1, node by node
| FDA step | Engine node | Result |
|---|---|---|
| 1 | Q1 | match (text, yes, no) |
| 2 | Q2 | match |
| 3a | Q3A | match (our node asks three sub-questions; all three YES means YES) |
| 3b | Q3B | match |
| 4 | Q4 | match |
| Section VI | SV | same routing; our step is worded as a sign-off by the lead (finding below) |

**Finding:** five of FDA's six steps match word for word. The sixth, FDA's extra checks, has the same routing but is a sign-off by the lead: our step asks "after checking FDA's additional software factors, is a letter to file still right?", so YES means none of them calls for a new 510(k), which is FDA's "no". The tool output labels it "attested: no extra factor applies" or "not attested: likely needs 510(k)". Wording only; the routing is unchanged.

## (b) FDA's stated path per example
Earlier questions answered "no", the stated question answered as FDA says: **19 of 19** reach FDA's conclusion. This checks the routing, not the reading of change text: each example supplies only FDA's deciding answer, with earlier steps forced to "no". The 5 conditional examples (A-5.2 to A-5.5 and A-5.7, "document unless the Section VI factors apply") end as letter to file with the Section VI sign-off pending, counted correct. The 8 new-510(k) examples end at needs 510(k) on questions 3a, 3b or 4.

## Reading the two results together
The routing is faithful; the text-only screen that fills in the answers is weak (11 of 19). The product's value is the walk, the checked quotes and the person's sign-off, not the keyword screen.
